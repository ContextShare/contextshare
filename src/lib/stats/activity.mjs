// Projection of a single authorized timeline. No text, URLs, question IDs,
// child sessions or tool arguments are needed to group and measure actions.
const order = [
  'turns','messages','turn_ttft','model_wait','streaming','model','queue','api_retry',
  'read','edit','search','command','command_io','command_poll','web','browser','mcp',
  'agent','agent_wait','user_wait','decision','approval','planning','image','compaction',
  'other','sleep','idle','unmeasured',
];
const tools = new Map(Object.entries({
  read_file:'read', list_dir:'read', apply_patch:'edit', search:'search',
  exec_command:'command', write_stdin:'command_io', web:'web', browser:'browser',
  agent:'agent', approval:'approval', plan:'planning', mcp:'mcp', image:'image',
}));
const valid = n => Number.isSafeInteger(n) && n >= 946684800000 && n <= 4102444800000;

function laneOf(row) {
  if (row.kind === 'round') return 'turns';
  if (row.kind === 'message') return 'messages';
  if (row.action) return row.action;
  if (row.kind === 'model') return 'model';
  return tools.get(row.tool) ?? 'other';
}

// Ranges are closed for standalone markers. Spans have to share actual time
// with the range, so touching an edge does not select an adjacent span.
export function inRange(event, [start,end]) {
  if (event.startMs === null || event.endMs === null || end < start) return false;
  return event.startMs === event.endMs
    ? event.startMs >= start && event.startMs <= end
    : event.startMs < end && event.endMs > start && start < end;
}

function mergedSpans(events, [from,to] = [-Infinity,Infinity]) {
  const spans = [];
  for (const e of events) {
    if (e.startMs === null || e.endMs === null || e.durationMs === null) continue;
    const a = Math.max(from,e.startMs), b = Math.min(to,e.endMs);
    if (b > a || (a === b && e.durationMs === 0)) spans.push([a,b]);
  }
  spans.sort((a,b) => a[0]-b[0]);
  const result = [];
  for (const span of spans) {
    const last = result.at(-1);
    if (last && last[1] >= span[0]) last[1] = Math.max(last[1],span[1]);
    else result.push(span);
  }
  return result;
}

export function coverageMs(events, range) {
  const spans = mergedSpans(events,range);
  return spans.length ? spans.reduce((sum,[a,b])=>sum+b-a,0) : null;
}

function segment(lane, startMs, endMs, suffix = '') {
  return {key:lane+':'+startMs+':'+endMs+suffix, lane, startMs, endMs,
    durationMs:endMs-startMs, row:null};
}

export function buildActivity(timeline, {round, decisionWaits = []} = {}) {
  const events = [], unplaced = [];
  let left = Infinity, right = -Infinity, bounds = null;
  function append(event) {
    if (event.startMs === null || event.endMs === null) {
      unplaced.push(event);
      return;
    }
    left = Math.min(left,event.startMs);
    right = Math.max(right,event.endMs);
    events.push(event);
  }
  for (const row of timeline.rows) {
    if (round != null && row.round !== round) continue;
    if (row.kind === 'round' && row.startMs !== null && row.endMs !== null) {
      bounds = [row.startMs,row.endMs];
    }
    append({key:row.key, lane:laneOf(row), row, startMs:row.startMs ?? row.endMs,
      endMs:row.endMs ?? row.startMs, durationMs:row.durationMs});
  }

  // A decision has no message anchor. Intersect its timing with a measured
  // turn only for display. Never create a link by matching timestamps.
  if ((round == null || bounds) && Array.isArray(decisionWaits)) {
    const seen = new Map();
    for (const wait of decisionWaits) {
      if (!valid(wait?.start_ms) || !valid(wait?.end_ms) || wait.end_ms < wait.start_ms) continue;
      const start = round == null ? wait.start_ms : Math.max(wait.start_ms,bounds[0]);
      const end = round == null ? wait.end_ms : Math.min(wait.end_ms,bounds[1]);
      if (start > end || (start === end && wait.start_ms !== wait.end_ms)) continue;
      const key = start+':'+end;
      seen.set(key,(seen.get(key) ?? 0)+1);
      append(segment('decision',start,end,':'+seen.get(key)));
    }
  }
  const range = left <= right ? [left,right] : null;
  // Calculate gaps before applying any display filter. Parent turns only
  // bound the clock. They do not identify which actions filled that time.
  const spans = mergedSpans(events.filter(e=>e.lane !== 'turns'));
  let timedMs = 0, cursor = left;
  for (const [start,end] of spans) {
    if (start === end) continue;
    if (start > cursor) events.push(segment('unmeasured',cursor,start));
    timedMs += end-start;
    cursor = end;
  }
  if (cursor < right) events.push(segment('unmeasured',cursor,right));
  events.sort((a,b)=>a.startMs-b.startMs || a.endMs-b.endMs);
  const byLane = new Map();
  for (const event of events) {
    if (!byLane.has(event.lane)) byLane.set(event.lane,[]);
    byLane.get(event.lane).push(event);
  }
  const lanes = order.filter(id=>byLane.has(id)).map(id=>({id,events:byLane.get(id)}));
  const elapsedMs = left < right ? right-left : spans.length ? 0 : null;
  return {events, unplaced, lanes, range, elapsedMs,
    timedMs:spans.length ? timedMs : null,
    unmeasuredMs:elapsedMs === null ? null : elapsedMs-timedMs};
}
