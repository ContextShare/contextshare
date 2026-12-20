import { actionDetails } from './action-details.mjs';

const itemTools = new Map([
  ['CommandExecution', 'exec_command'], ['FileChange', 'apply_patch'], ['WebSearch', 'web'],
  ['McpToolCall', 'mcp'], ['ImageGeneration', 'image'], ['SubAgentActivity', 'agent'],
]);

function outcome(item) {
  if (['cancelled', 'aborted', 'declined'].includes(item.status)) return 'cancelled';
  if (['error', 'failed'].includes(item.status) ||
      (Number.isInteger(item.exit_code) && item.exit_code !== 0)) return 'failed';
  return 'complete';
}

// Keep the old key, sequence, anchor and outcome. A completed tool call and
// the command that outlives its JS wrapper can have distinct native IDs.
function toolClass(name) {
  if (name.startsWith('collaboration.') || name.startsWith('multi_agent_v1.')) return 'agent';
  if (name.startsWith('mcp__cua_repl.')) return 'browser';
  if (name.startsWith('mcp__') || name === 'mcp') return 'mcp';
  if (name === 'functions.wait') return 'write_stdin';
  if (name.endsWith('request_user_input_async') || name.endsWith('send_message_to_user_async')) return 'approval';
}

// This is an additive projection. It cannot change plain v1 or timing-only
// uploads. Maps contain bounded IDs, numeric evidence and approved labels,
// never item content, tool output, prompts, patches or raw commands.
export function nativeStats({ id, event, timestamp, validTime, validDuration, scalar, usage,
  copyId, maxStatsEvents, calls, measuredResponses }) {
  const edits = new Map(), extra = [];
  const pending = new Map(), responses = new Set(), items = new Set(), web = new Map();
  const byTotal = new Map();
  let first, through, point, modern = false, overflow = false;
  let returned, after;
  function capacity() {
    if (items.size + responses.size > maxStatsEvents * 2 ||
        edits.size > maxStatsEvents || extra.length >= maxStatsEvents) overflow = true;
    return !overflow;
  }
  function span(start, end, round) {
    if (validTime(start) && validTime(end) && validDuration(end - start) &&
        (round.start_ms === undefined || start >= round.start_ms)) return {start_ms:start, end_ms:end};
  }
  // Measure the handoff independently of first-token latency. Require a
  // paired result, its verified usage snapshot, then the next response in
  // this turn. Interruptions and unrelated activity break the chain.
  function observe(record, sequence, anchor, round, turn) {
    if (!after || !capacity()) return;
    const p = record.payload;
    if ((record.type === 'response_item' && p.type === 'message' && p.role === 'developer') ||
        record.type === 'world_state') return;
    let end;
    if (record.type === 'event_msg' && p.type === 'item_completed' && p.turn_id === turn &&
        p.thread_id === id && ['Reasoning','AgentMessage','WebSearch'].includes(p.item?.type) &&
        p.item.channel !== 'analysis' && !calls.has(p.item.id) &&
        span(p.started_at_ms, p.completed_at_ms, round)) end = p.started_at_ms;
    if (record.type === 'response_item' && ['function_call','custom_tool_call'].includes(p.type) &&
        scalar(p.call_id) && !calls.has(p.call_id)) end = timestamp(record);
    const times = span(after.end_ms, end, round);
    if (times && anchor === after.message_key) {
      extra.push({...event('model', sequence, ['tool_to_response', after.key, sequence], anchor),
        state:'complete', action:'tool_to_response', ...times});
    }
    after = undefined;
  }
  function item(p, sequence, anchor, round) {
    if (!capacity()) return;
    const value = p.item;
    if (!value || value.channel === 'analysis') return;
    const times = span(p.started_at_ms, p.completed_at_ms, round);
    if (!times) return;
    modern = true;
    const type = value.type;
    if (type === 'Reasoning' || type === 'AgentMessage') {
      // These are observable response boundaries only. Do not inspect text,
      // attribute a reasoning cost or infer first-token latency from them.
      if (!calls.has(value.id)) {
        first = Math.min(first ?? Infinity, times.start_ms);
        through = Math.max(through ?? 0, times.end_ms);
      }
      return;
    }
    if (type === 'UserMessage') {
      first = through = undefined;
      return;
    }
    if (!scalar(value.id)) return;
    const itemId = type + ':' + copyId(value.id);
    if (items.has(itemId)) return;
    items.add(itemId);
    if (type === 'ContextCompaction') {
      first = through = undefined;
      if (point && point.round_key === round.key && point.end_ms >= times.start_ms && point.end_ms <= times.end_ms) {
        // Preserve the durable marker's original timestamp for v1 replays.
        edits.set(point.key, {start_ms:times.start_ms});
      } else {
        extra.push({...event('model', sequence, ['item', itemId, sequence], anchor),
          action:'compaction', state:'complete', ...times});
      }
      point = undefined;
      return;
    }
    const tool = itemTools.get(type);
    if (!tool) return;
    const call = calls.get(value.id);
    if (call) {
      const prior = edits.get(call.key)?.detail;
      const detail = actionDetails(value);
      if (detail && (!prior || (prior.name === detail.name && !prior.commands && detail.commands))) {
        edits.set(call.key, {...edits.get(call.key), detail});
      }
      return;
    }
    const detail = type === 'SubAgentActivity' ? {name:'subagent'} : actionDetails(value);
    const row = {...event('tool', sequence, ['item', itemId, sequence], anchor),
      tool, state:outcome(value), ...times, ...(detail && {detail})};
    if (type === 'WebSearch') {
      // A durable web_search_call normally follows with the same item ID.
      // Keep a point on the old key and only emit an unmatched item on close.
      web.set(copyId(value.id), row);
    } else extra.push(row);
  }
  function tool(row, p) {
    if (!capacity()) return;
    let detail = actionDetails(p);
    const upgrade = {};
    if (p.type === 'web_search_call') {
      const found = web.get(p.id);
      if (found) {
        web.delete(p.id);
        if (row.start_ms === undefined && row.end_ms >= found.start_ms) {
          upgrade.start_ms = found.start_ms;
        }
        if (found.detail?.sources && !detail?.sources) detail = found.detail;
      }
    }
    if (detail) {
      const name = detail.name;
      // A JS wrapper is a separate invocation. Never replicate the native
      // command list on both the wrapper and its child.
      if (modern && name === 'functions.exec' && detail.commands &&
          !['write_stdin', 'view_image'].includes(detail.commands[0])) detail = {name};
      const refined = toolClass(name);
      if (refined && row.tool === 'other') upgrade.tool = refined;
      if (name === 'functions.wait') upgrade.action = 'command_poll';
      if (name === 'write_stdin' && row.tool === 'write_stdin') {
        // Only an empty write is a poll. Do not retain the input string.
        let args = p.arguments;
        if (typeof args === 'string' && args.length <= 4096) {
          try { args = JSON.parse(args); } catch { args = undefined; }
        }
        if (args?.chars === '') upgrade.action = 'command_poll';
      }
      if (!detail.sources || row.tool === 'web') upgrade.detail = detail;
    }
    if (Object.keys(upgrade).length) edits.set(row.key, upgrade);
  }
  function report(record, sequence, anchor, round) {
    const p = record.payload;
    const start = first, last = through;
    first = through = undefined;
    if (!capacity() || !scalar(p.response_id) || responses.has(p.response_id)) return;
    const key = copyId(p.response_id);
    responses.add(key);
    const cost = usage(p.usage);
    if (!cost || measuredResponses.has(key)) return;
    const total = usage(p.thread_token_usage);
    const snapshot = total && JSON.stringify(total);
    // A provider may repeat a cumulative report using another response ID.
    // The original counter snapshot remains authoritative on either path.
    if (snapshot && byTotal.has(snapshot)) return;
    if (snapshot) byTotal.set(snapshot, key);
    const end = timestamp(record);
    // Elapsed response time can include streaming and a provider web call.
    // Never start it at the last prompt, last tool return or previous report.
    const times = span(p.request_started_at_ms ?? start, end, round);
    const elapsed = times && (last === undefined || end >= last)
      ? {action:'response_elapsed', ...times} : undefined;
    const wait = span(p.request_started_at_ms, p.first_token_at_ms, round);
    if (wait && wait.end_ms <= end) {
      extra.push({...event('model', sequence, ['wait', key, sequence], anchor),
        state:'complete', action:'model_wait', ...wait});
    }
    const row = {...event('model', sequence, ['response', key, sequence], anchor),
      state:'complete', usage:cost, ...(end !== undefined && {end_ms:end}), ...elapsed};
    pending.set(key, {row, elapsed, total});
  }
  function pair(row, response, cost, total) {
    const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
    // Match by response ID, or both the step and cumulative counters in
    // this turn. Repeated prices alone cannot establish response identity.
    const explicit = scalar(response);
    if (!explicit && total) response = byTotal.get(JSON.stringify(total));
    if (total && !response && byTotal.size < maxStatsEvents) {
      byTotal.set(JSON.stringify(total), null);
    }
    const match = pending.get(response);
    if (!match) {
      // A legacy snapshot missing one of the two matching fields cannot
      // prove a second cost. Keep the durable report without inferring time.
      if (!explicit && pending.size === 1) {
        const [id, candidate] = pending.entries().next().value;
        if ((!candidate.total || !total) && same(candidate.row.usage, cost)) pending.delete(id);
      }
      return;
    }
    pending.delete(response);
    if (!same(match.row.usage, cost) || (total && match.total && !same(total,match.total))) return;
    if (returned && returned.sequence + 1 === row.sequence && returned.end_ms >= match.row.end_ms &&
        returned.row.message_key === row.message_key && row.end_ms >= returned.end_ms) after = returned.row;
    if (!match.elapsed || row.kind !== 'model' || row.start_ms !== undefined ||
        row.duration_ms !== undefined || row.end_ms < match.elapsed.end_ms) return;
    edits.set(row.key, match.elapsed);
  }
  function close() {
    // A snapshot can follow a long-running command. Do not publish the tail
    // under a different key while the turn is open. A closed native-only
    // turn can safely retain its own reports.
    for (const [id, {row}] of pending) {
      if (!measuredResponses.has(id) && capacity()) extra.push(row);
    }
    for (const value of web.values()) if (capacity()) extra.push(value);
    pending.clear();
    web.clear();
    byTotal.clear();
    items.clear();
    responses.clear();
    returned = after = undefined;
    point = first = through = undefined;
  }
  function project(events) {
    if (!events || overflow || events.length + extra.length > maxStatsEvents) return;
    if (!edits.size && !extra.length) return events;
    const projected = events.map(row => {
      const edit = edits.get(row.key);
      return edit ? {...row, ...edit} : row;
    });
    return projected.concat(extra);
  }
  return {item, tool, report, pair, observe, result(row,sequence) {
    returned = {row, sequence, end_ms:row.end_ms};
  }, compaction(row) {point = row;}, close, project};
}
