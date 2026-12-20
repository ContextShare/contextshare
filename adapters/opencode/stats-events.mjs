import { actionDetails, validActionDetails } from '../codex/lib/action-details.mjs';
import { redactSecrets } from '../codex/lib/redact.mjs';
import { statsHash, maxStatsEvents } from '../codex/lib/session-stats.mjs';
import { visibleText } from '../codex/lib/transcript.mjs';
import { fitContent } from '../session-import/lib.mjs';
import { projected } from './v2-messages.mjs';

const count = value => Number.isInteger(value) && value >= 0 && value <= 2_147_483_647;
const time = value => Number.isInteger(value) && value >= 946684800000 && value <= 4102444800000;
const key = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value);
export const nativeSession = id => typeof id === 'string' && /^ses_[A-Za-z0-9_-]{5,100}$/.test(id);

// OpenCode can report separate cache and reasoning buckets, or input and
// output that already include them. Only fold buckets supported by the total.
export function stepUsage(tokens, separate = false) {
  if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens)) return;
  const { input, output, reasoning, total, cache } = tokens;
  const read = cache?.read, write = cache?.write;
  if ([input, output, reasoning, read, write, total].some(n => n !== undefined && !count(n))) return;
  if (input === undefined || output === undefined) return total ? {total} : undefined;
  const sum = input + output, split = sum + (read ?? 0) + (write ?? 0) + (reasoning ?? 0);
  // A missing total cannot disambiguate two valid interpretations. OpenCode
  // uses all-zero placeholders when no provider measurement was returned.
  if (!split || (!count(split) && total !== sum)) return;
  const subsets = {...(read !== undefined && {cached:read}), ...(reasoning !== undefined && {reasoning})};
  if (total === sum && (read ?? 0) + (write ?? 0) <= input && (reasoning ?? 0) <= output) {
    return {input, output, ...subsets, total};
  }
  if (total === split || total === undefined && (separate || split === sum || read > input || reasoning > output)) {
    return {input:input + (read ?? 0) + (write ?? 0), output:output + (reasoning ?? 0), ...subsets, total:split};
  }
  if (total === undefined && (read || reasoning)) return subsets;
}

const categories = new Map(Object.entries({
  bash:'exec_command', shell:'exec_command', powershell:'exec_command', cd:'exec_command',
  read:'read_file', list:'list_dir', session_read:'read_file', session_list:'list_dir',
  edit:'apply_patch', write:'apply_patch', patch:'apply_patch', apply_patch:'apply_patch', multiedit:'apply_patch',
  multi_edit:'apply_patch', file_diff:'read_file', session_interrupt:'agent',
  glob:'search', grep:'search', codesearch:'search', session_search:'search', lsp:'search',
  websearch:'web', webfetch:'web', web_search:'web', web_fetch:'web',
  task:'agent', subagent:'agent', question:'approval', todo:'plan', todowrite:'plan', todoread:'plan',
  plan_enter:'plan', plan_exit:'plan', image_generate:'image', mcp_resource:'mcp',
}));

function interval(start, end) {
  return {...(time(start) && {start_ms:start}), ...(time(end) && (!time(start) || end >= start) && {end_ms:end})};
}

function toolEvent(part) {
  const name = part.tool;
  if (typeof name !== 'string' || !['error', 'completed'].includes(part.state?.status)) return;
  const { status, time, input, metadata } = part.state;
  const detail = validActionDetails(part[projected]) ? part[projected]
    : actionDetails({type:'tool',tool:name,state:{input,metadata}});
  const category = categories.get(name) ?? (name.startsWith('mcp__') ? 'mcp' : 'other');
  return {tool:detail?.sources ? 'web' : category,
    state:status === 'completed' ? 'complete' : 'failed',
    ...interval(time?.start, time?.end), ...(name === 'question' && {action:'user_wait'}),
    ...(detail && {detail})};
}

// Snapshot from client.session.messages(). No output, prompts, reasoning,
// parameters, file paths, or native message/part IDs enter a Stats payload.
export function openCodeSnapshot(id, records, order = new Map()) {
  if (!nativeSession(id) || !Array.isArray(records)) throw Error('OPENCODE_INVALID_SESSION');
  const messages = [], events = [], rounds = new Map(), seen = new Set();
  const messageKey = nativeID => statsHash(['opencode-message-v1', id, nativeID]) + ':0';
  let bytes = 0;
  function push(kind, source, round, message_key, data) {
    const key = statsHash(['opencode-stats-v1', id, kind, source]);
    // The server compares the latest round and the last tool against the
    // final reply. Retain sequence numbers after compaction and across
    // restarts, when live-only Code Mode events may no longer be present.
    if (!order.has(key)) {
      if (order.size >= maxStatsEvents) throw Error('OPENCODE_SESSION_TOO_LARGE');
      order.set(key,order.size);
    }
    const event = {key, kind, sequence:order.get(key),
      message_key, round_key:round?.key, state:'complete', ...data};
    if (kind === 'round') event.round_key = event.key;
    events.push(event);
    return event;
  }
  for (const record of records) {
    const {info, parts} = record ?? {};
    if (info?.sessionID !== id || !key(info.id) || !Array.isArray(parts) ||
        parts.some(p => p?.sessionID !== id || p.messageID !== info.id || !key(p.id))) {
      throw Error('OPENCODE_INVALID_MESSAGE');
    }
    if (seen.has(info.id) || info.summary === true || !['user', 'assistant','shell','idle','compaction'].includes(info.role)) continue;
    seen.add(info.id);
    const v2 = info[projected] === true;
    const user = info.role === 'user';
    const {created, completed} = info.time ?? {};
    if (info.role === 'idle') {
      const round = rounds.get(info.parentID);
      if (round) Object.assign(round, interval(round.start_ms, created), {state:info.outcome === 'interrupted'
        ? 'cancelled' : info.outcome === 'failed' ? 'failed' : 'complete'});
      continue;
    }
    const continuation = v2 && key(info.anchorID) ? messageKey(info.anchorID) : undefined;
    if (info.role === 'compaction') {
      const round = rounds.get(info.parentID);
      const usage = stepUsage(info.tokens, true);
      const anchor = round?.message_key ?? continuation;
      if (anchor && usage) push('model', info.id, round, anchor, {usage});
      continue;
    }
    if (!user && !time(completed) && !info.error) continue;
    const unique = [...new Map(parts.map(part => [part.id, part])).values()];
    const text = visibleText(unique.filter(p => p.type === 'text' && !p.synthetic && !p.ignored));
    const external = text && messageKey(info.id);
    let round = rounds.get(info.parentID);
    if (external) {
      const content = fitContent(redactSecrets(text).text);
      bytes += Buffer.byteLength(content);
      if (messages.length >= 20_000 || bytes > 64 * 1024 * 1024) throw Error('OPENCODE_SESSION_TOO_LARGE');
      messages.push({external_id:external, role:info.role, content, provider:'opencode',
        ...(time(created) && {provider_timestamp:new Date(created).toISOString()})});
      if (user) {
        round = push('round', info.id, null, external, {state:'running', ...interval(created)});
        rounds.set(info.id, round);
      }
      push('message', info.id, round, external, interval(undefined, user ? created : completed));
    }
    // Tool-only assistant steps are children of a specific user prompt. Never
    // associate them with an unrelated message just because it is nearby.
    const anchor = external || round?.message_key || continuation;
    if (user || !anchor) continue;
    const state = info.error?.name === 'MessageAbortedError' ? 'cancelled' : info.error ? 'failed' : 'complete';
    if (round && !v2 && (info.error || (info.finish && !['tool-calls','unknown'].includes(info.finish)))) {
      Object.assign(round, interval(round.start_ms, completed), {state});
    }
    const steps = unique.filter(part => part.type === 'step-finish');
    const {firstToken, streamed} = info.time ?? {};
    const end = time(streamed) && streamed >= created && streamed <= completed ? streamed : completed;
    const timing = interval(created, end);
    const measured = v2 && time(created) && time(firstToken) && firstToken >= created && firstToken <= end;
    if (measured) {
      push('model',[info.id,'wait'],round,anchor,{...interval(created,firstToken),action:'model_wait'});
      if (streamed === end) push('model',[info.id,'stream'],round,anchor,{...interval(firstToken,end),action:'streaming'});
    }
    const response = info.role === 'shell' ? undefined : push('model', info.id, round, anchor, {
      ...(measured && streamed === end ? {end_ms:end} : timing), state,
      ...(!(measured && streamed === end) && timing.start_ms && timing.end_ms && {action:'response_elapsed'})});
    // AssistantMessage.tokens repeats the step report. A multi-step message
    // has only one interval. Keep its individual counters on untimed rows.
    if (response && steps.length <= 1) {
      const usage = stepUsage(steps[0]?.tokens ?? info.tokens, v2);
      if (usage) response.usage = usage;
    }
    for (const part of unique) {
      if (part.type === 'tool') {
        const row = toolEvent(part);
        if (row) push('tool', [info.id, part.id], round, anchor, row);
      } else if (part.type === 'step-finish' && steps.length > 1) {
        const usage = stepUsage(part.tokens);
        if (usage) push('model', [info.id, part.id], round, anchor, {usage});
      }
    }
    if (events.length > maxStatsEvents) throw Error('OPENCODE_SESSION_TOO_LARGE');
  }
  const expected_ids = messages.map(m => m.external_id);
  const anchors = new Set(expected_ids);
  if (events.some(e => !anchors.has(e.message_key))) throw Error('OPENCODE_MISSING_ANCHOR');
  const expected_hash = statsHash(messages.map(m => [m.external_id, m.role, m.content]));
  const fingerprint = statsHash(['opencode-v1', id, expected_hash, events]);
  return {messages, events, expected_ids, expected_hash, fingerprint};
}
