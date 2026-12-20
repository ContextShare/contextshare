import { createHash } from 'node:crypto';
import { nativeStats } from './native-stats.mjs';

export const statsHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const maxStatsEvents = 50_000;
const scalar = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
const validTime = n => Number.isInteger(n) && n >= 946684800000 && n <= 4102444800000;
const validDuration = n => Number.isInteger(n) && n >= 0 && n <= 2678400000;

function timestamp(record) {
  const value = record.timestamp;
  const ms = typeof value === 'string' && value.length <= 40 && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value)
    ? Date.parse(value) : value;
  if (validTime(ms)) return ms;
}

function begin(event, record) {
  const start = validTime(record.payload.start_ms) ? record.payload.start_ms : timestamp(record);
  if (start !== undefined) event.start_ms = start;
}

function finish(event, record, state = 'complete') {
  const p = record.payload;
  const end = validTime(p.end_ms) ? p.end_ms : timestamp(record);
  if (event.start_ms === undefined && validTime(p.start_ms)) event.start_ms = p.start_ms;
  if (end !== undefined && (event.start_ms === undefined || validDuration(end - event.start_ms))) event.end_ms = end;
  if ((event.start_ms === undefined || event.end_ms === undefined) && validDuration(p.duration_ms)) {
    event.duration_ms = p.duration_ms;
  }
  event.state = state === 'cancelled' || ['aborted', 'cancelled'].includes(p.status) ? 'cancelled'
    : p.success === false || (Number.isInteger(p.exit_code) && p.exit_code !== 0) ||
      ['error', 'failed'].includes(p.status) ? 'failed' : state;
}

// Only copy counters from the provider's structured usage object. Cached and
// reasoning tokens are subsets, so they never get added to the total.
function usage(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const result = {};
  for (const [field, count] of [
    ['input', value.input_tokens], ['output', value.output_tokens],
    ['cached', value.cached_input_tokens ?? value.input_tokens_details?.cached_tokens],
    ['reasoning', value.reasoning_output_tokens ?? value.output_tokens_details?.reasoning_tokens],
    ['total', value.total_tokens],
  ]) {
    if (count === undefined) continue;
    if (!Number.isInteger(count) || count < 0 || count > 2147483647) return;
    result[field] = count;
  }
  const { input, output, cached, reasoning, total } = result;
  if (!Object.keys(result).length || cached > input || reasoning > output ||
      total < (input ?? cached ?? 0) + (output ?? reasoning ?? 0) ||
      (total !== undefined && input !== undefined && output !== undefined && total !== input + output)) return;
  return result;
}

function toolName(name) {
  if (!scalar(name)) return 'other';
  const tool = name.replace(/^functions\./, '');
  if (['exec_command', 'write_stdin', 'apply_patch', 'read_file', 'list_dir',
    'search', 'web', 'browser', 'agent', 'approval', 'plan', 'mcp', 'image'].includes(tool)) return copyId(tool);
  if (['shell', 'shell_command'].includes(tool)) return 'exec_command';
  if (['spawn_agent', 'send_input', 'wait_agent', 'close_agent', 'resume_agent'].includes(tool)) return 'agent';
  if (['view_image', 'image_gen'].includes(tool)) return 'image';
  if (['web_search', 'web.run'].includes(tool)) return 'web';
  if (tool === 'request_user_input') return 'approval';
  if (tool === 'update_plan') return 'plan';
  if (tool.startsWith('mcp__')) return 'mcp';
  return 'other';
}

const nativeTools = new Map([
  ['exec_command_begin', 'exec_command'], ['patch_apply_begin', 'apply_patch'],
  ['web_search_begin', 'web'], ['mcp_tool_call_begin', 'mcp'],
]);
const nativeEnds = new Set(['exec_command_end', 'patch_apply_end', 'web_search_end', 'mcp_tool_call_end']);

// Only the tool identity and the recorded boundaries are used. In particular,
// write_stdin can send input or poll. Neither its name nor its length proves a wait.
function toolAction({name, namespace}) {
  if (!scalar(name)) return;
  if (namespace != null && (!scalar(namespace) || name.includes('.'))) return;
  const qualified = namespace == null ? name : namespace + '.' + name;
  if (['wait_agent', 'functions.wait_agent', 'collaboration.wait_agent', 'multi_agent_v1.wait_agent'].includes(qualified)) {
    return {tool: 'agent', action: 'agent_wait'};
  }
  if (['request_user_input', 'functions.request_user_input', 'message_user.request_user_input'].includes(qualified)) {
    return {tool: 'approval', action: 'user_wait'};
  }
  if (qualified === 'clock.sleep') return {tool: 'other', action: 'sleep'};
}

// Codex TurnCompleteEvent reports time from TURN start to the first model
// token. This includes startup work and is not per-request provider latency.
function firstTokenInterval(round, payload, startedAt) {
  const duration = payload.time_to_first_token_ms;
  if (!validDuration(duration) || (payload.duration_ms != null &&
      (!validDuration(payload.duration_ms) || duration > payload.duration_ms))) return;
  const seconds = payload.started_at ?? startedAt;
  const start = round.start_ms ?? (Number.isInteger(seconds) ? seconds * 1000 : undefined);
  if (!validTime(start) || !validTime(start + duration)) return;
  if (round.end_ms !== undefined && start + duration > round.end_ms) return;
  return {start_ms: start, end_ms: start + duration};
}

// A parser can return a small slice of a much larger source string. Copy
// only bounded identifiers retained for pairing, never the record itself.
const copyId = value => Buffer.from(value, 'utf16le').toString('utf16le');

// Visibility and stable external IDs come from the transcript parser itself.
// Record ordinals are local to the rollout and never used as message IDs.
export function sessionEventCollector(id, timing, details = false) {
  const events = [];
  const calls = new Map(), messages = new Map(), measuredResponses = new Set();
  let round, turn, anchor, cumulative, startedAt;
  function event(kind, sequence, source, messageKey) {
    const key = statsHash(['codex-stats-v1', id, kind, source]);
    return { key, kind, state: 'running', sequence, message_key: messageKey,
      ...(kind === 'round' ? { round_key: key } : round && { round_key: round.key }) };
  }
  function timingEvent(action, sequence, messageKey, times) {
    if (!timing || !messageKey || !times || timing.extra.length >= maxStatsEvents) return;
    const row = event('model', sequence, [action, sequence, round.key], messageKey);
    timing.extra.push({...row, state: 'complete', action, ...times});
    return timing.extra.at(-1);
  }
  const native = details && nativeStats({ id, event, timestamp, validTime, validDuration, scalar, usage,
    copyId, maxStatsEvents, calls, measuredResponses });
  // Multiple response IDs can target the same message without creating
  // new rows. Bound that set separately and withhold incomplete projections.
  const overLimit = () => events.length > maxStatsEvents || measuredResponses.size > maxStatsEvents;
  function add(record, sequence, visibleId) {
    if (overLimit()) return;
    const p = record.payload;
    if (!p || p.channel === 'analysis' || (p.thread_id != null && p.thread_id !== id)) return;
    const marker = record.type === 'event_msg';
    const item = record.type === 'response_item';
    if (marker && ['turn_started', 'task_started'].includes(p.type)) {
      if (round && turn && turn === p.turn_id) return;
      if (native) native.close();
      turn = scalar(p.turn_id) ? copyId(p.turn_id) : undefined;
      round = event('round', sequence, [sequence, turn]);
      startedAt = Number.isInteger(p.started_at) ? p.started_at : undefined;
      begin(round, record);
      anchor = undefined;
      calls.clear();
      messages.clear();
      measuredResponses.clear();
      return;
    }
    if (turn && p.turn_id != null && turn !== p.turn_id) return;
    if (marker && ['task_complete', 'turn_complete', 'turn_completed', 'turn_aborted'].includes(p.type)) {
      if (round) {
        if (native) native.close();
        finish(round, record, p.type === 'turn_aborted' ? 'cancelled' : 'complete');
        if (timing && turn && p.turn_id === turn && p.type !== 'turn_aborted') {
          timingEvent('turn_ttft', sequence, round.message_key, firstTokenInterval(round, p, startedAt));
        }
      }
      round = turn = anchor = undefined;
      calls.clear();
      messages.clear();
      measuredResponses.clear();
      return;
    }
    if (native && round && anchor && turn) native.observe(record, sequence, anchor, round, turn);
    if (native && round && anchor && turn && p.turn_id === turn && p.thread_id === id) {
      if (marker && p.type === 'item_completed') native.item(p, sequence, anchor, round);
      if (record.type === 'token_usage_record') native.report(record, sequence, anchor, round);
    }
    if (visibleId) {
      if (round && !round.message_key) {
        round.message_key = visibleId;
        events.push(round);
      }
      anchor = visibleId;
      const row = event('message', sequence, visibleId, visibleId);
      finish(row, record);
      const direct = usage(p.usage ?? p.token_usage);
      if (direct && !measuredResponses.has(p.response_id)) {
        row.usage = direct;
        if (scalar(p.response_id)) measuredResponses.add(copyId(p.response_id));
      }
      events.push(row);
      for (const ref of new Set([p.id, p.item_id, p.message_id])) {
        // An ambiguous identifier cannot establish per-message attribution.
        if (scalar(ref)) messages.set(copyId(ref), messages.has(ref) ? undefined : row);
      }
      return;
    }
    if (marker && p.type === 'token_count') {
      const total = usage(p.info?.total_token_usage);
      if (total) {
        const snapshot = JSON.stringify(total);
        if (snapshot === cumulative) return;
        cumulative = snapshot;
      }
      // A cumulative snapshot alone cannot identify the cost of one request.
      const last = usage(p.info?.last_token_usage);
      const response = p.response_id ?? p.info?.response_id;
      if (!round || !anchor || !last || measuredResponses.has(response)) return;
      if (scalar(response)) measuredResponses.add(copyId(response));
      const ref = p.message_id ?? p.item_id ?? p.info?.message_id ?? p.info?.item_id;
      const linked = messages.get(ref);
      if (linked) {
        linked.usage ??= last;
        if (native) native.pair(linked, response, last, total);
      } else {
        const row = event('model', sequence, sequence, anchor);
        finish(row, record);
        row.usage = last;
        events.push(row);
        if (native) native.pair(row, response, last, total);
      }
      return;
    }
    if (!round || !anchor) return;
    // RolloutItem::Compacted is the durable completion marker. The optional
    // legacy context_compacted notification can refer to the same operation.
    if (record.type === 'compacted') {
      const end = timestamp(record);
      if (end !== undefined) {
        const point = timingEvent('compaction', sequence, anchor, {end_ms: end});
        if (native) native.compaction(point);
      }
      return;
    }
    const target = messages.get(p.message_id)?.message_key ?? anchor;
    if (item && p.type === 'web_search_call') {
      const row = event('tool', sequence, sequence, target);
      row.tool = 'web';
      if (p.status === 'in_progress') begin(row, record);
      else finish(row, record);
      if (native) native.tool(row, p);
      events.push(row);
      return;
    }
    if (!scalar(p.call_id)) return;
    const nativeTool = marker && nativeTools.get(p.type);
    if (nativeTool || (item && ['function_call', 'custom_tool_call'].includes(p.type))) {
      if (calls.has(p.call_id)) return;
      const row = event('tool', sequence, [sequence, p.call_id], target);
      row.tool = nativeTool || toolName(p.name);
      begin(row, record);
      if (native) native.tool(row, p);
      if (timing && item && p.type === 'function_call') {
        const action = toolAction(p);
        if (action && (action.action !== 'sleep' || row.start_ms !== undefined)) timing.actions.set(row.key, action);
      }
      calls.set(copyId(p.call_id), row);
      events.push(row);
    } else if ((marker && nativeEnds.has(p.type)) ||
        (item && ['function_call_output', 'custom_tool_call_output'].includes(p.type))) {
      const row = calls.get(p.call_id);
      if (row?.state === 'running') {
        finish(row, record);
        if (native && item && row.end_ms !== undefined) native.result(row, sequence);
        // A requested sleep may be interrupted. Use only a paired return
        // from this call, never the requested duration or the output text.
        if (timing?.actions.get(row.key)?.action === 'sleep' &&
            (!item || p.type !== 'function_call_output' || row.state !== 'complete' || row.end_ms === undefined)) {
          timing.actions.delete(row.key);
        }
      }
    }
  }
  return { add, finish: () => overLimit() ? undefined : events, detailed: native && native.project };
}

export function sessionEvents(id, records, visible, from, timing) {
  const collector = sessionEventCollector(id, timing);
  for (let sequence = from; sequence < records.length; sequence++) {
    collector.add(records[sequence], sequence, visible.get(sequence));
  }
  return collector.finish();
}

// A v1-only server must see the original event keys and original tool labels.
// Produce upgrades after pairing so unfinished timers stay generic.
export function timedEvents(events, timing) {
  if (!events || (!timing.actions.size && !timing.extra.length)) return events;
  const result = events.map(row => {
    const action = timing.actions.get(row.key);
    if (!action || (action.action === 'sleep' && row.state !== 'complete')) return row;
    return {...row, ...action};
  });
  if (result.length < maxStatsEvents) result.push(...timing.extra.slice(0, maxStatsEvents - result.length));
  return result;
}
