import { createHash } from 'node:crypto';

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
    'search', 'web', 'browser', 'agent', 'approval', 'plan', 'mcp', 'image'].includes(tool)) return tool;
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

// Visibility and stable external IDs come from the transcript parser itself.
// Record ordinals are local to the rollout and never used as message IDs.
export function sessionEvents(id, records, visible, from) {
  const events = [];
  const calls = new Map(), messages = new Map(), measuredResponses = new Set();
  let round, turn, anchor, cumulative;
  function event(kind, sequence, source, messageKey) {
    const key = statsHash(['codex-stats-v1', id, kind, source]);
    return { key, kind, state: 'running', sequence, message_key: messageKey,
      ...(kind === 'round' ? { round_key: key } : round && { round_key: round.key }) };
  }
  for (let sequence = from; sequence < records.length; sequence++) {
    if (events.length > maxStatsEvents) return;
    const record = records[sequence], p = record.payload;
    if (!p || p.channel === 'analysis') continue;
    const marker = record.type === 'event_msg';
    const item = record.type === 'response_item';
    if (marker && ['turn_started', 'task_started'].includes(p.type)) {
      if (round && turn && turn === p.turn_id) continue;
      turn = scalar(p.turn_id) ? p.turn_id : undefined;
      round = event('round', sequence, [sequence, turn]);
      begin(round, record);
      anchor = undefined;
      calls.clear();
      messages.clear();
      measuredResponses.clear();
      continue;
    }
    if (turn && p.turn_id != null && turn !== p.turn_id) continue;
    if (marker && ['task_complete', 'turn_completed', 'turn_aborted'].includes(p.type)) {
      if (round) finish(round, record, p.type === 'turn_aborted' ? 'cancelled' : 'complete');
      round = turn = anchor = undefined;
      calls.clear();
      messages.clear();
      measuredResponses.clear();
      continue;
    }
    const key = visible.get(sequence);
    if (key) {
      if (round && !round.message_key) {
        round.message_key = key;
        events.push(round);
      }
      anchor = key;
      const row = event('message', sequence, key, key);
      finish(row, record);
      const direct = usage(p.usage ?? p.token_usage);
      if (direct && !measuredResponses.has(p.response_id)) {
        row.usage = direct;
        if (scalar(p.response_id)) measuredResponses.add(p.response_id);
      }
      events.push(row);
      for (const ref of new Set([p.id, p.item_id, p.message_id])) {
        // An ambiguous identifier cannot establish per-message attribution.
        if (scalar(ref)) messages.set(ref, messages.has(ref) ? undefined : row);
      }
      continue;
    }
    if (marker && p.type === 'token_count') {
      const total = usage(p.info?.total_token_usage);
      if (total) {
        const snapshot = JSON.stringify(total);
        if (snapshot === cumulative) continue;
        cumulative = snapshot;
      }
      // A cumulative snapshot alone cannot identify the cost of one request.
      const last = usage(p.info?.last_token_usage);
      const response = p.response_id ?? p.info?.response_id;
      if (!round || !anchor || !last || measuredResponses.has(response)) continue;
      if (scalar(response)) measuredResponses.add(response);
      const ref = p.message_id ?? p.item_id ?? p.info?.message_id ?? p.info?.item_id;
      const linked = messages.get(ref);
      if (linked) {
        linked.usage ??= last;
      } else {
        const row = event('model', sequence, sequence, anchor);
        finish(row, record);
        row.usage = last;
        events.push(row);
      }
      continue;
    }
    if (!round || !anchor) continue;
    const target = messages.get(p.message_id)?.message_key ?? anchor;
    if (item && p.type === 'web_search_call') {
      const row = event('tool', sequence, sequence, target);
      row.tool = 'web';
      if (p.status === 'in_progress') begin(row, record);
      else finish(row, record);
      events.push(row);
      continue;
    }
    if (!scalar(p.call_id)) continue;
    const nativeTool = marker && nativeTools.get(p.type);
    if (nativeTool || (item && ['function_call', 'custom_tool_call'].includes(p.type))) {
      if (calls.has(p.call_id)) continue;
      const row = event('tool', sequence, [sequence, p.call_id], target);
      row.tool = nativeTool || toolName(p.name);
      begin(row, record);
      calls.set(p.call_id, row);
      events.push(row);
    } else if ((marker && nativeEnds.has(p.type)) ||
        (item && ['function_call_output', 'custom_tool_call_output'].includes(p.type))) {
      const row = calls.get(p.call_id);
      if (row?.state === 'running') finish(row, record);
    }
  }
  return events;
}
