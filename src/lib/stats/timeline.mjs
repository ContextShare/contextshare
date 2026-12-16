// Input is a single, authorized session. Never retain transcript text, raw
// provider objects or tool arguments in this projection.
const counters = ['input','output','cached','reasoning','total'];
const tools = new Set(['exec_command','write_stdin','apply_patch','read_file','list_dir','search',
  'web','browser','agent','approval','plan','mcp','image','other']);
const states = new Set(['complete','running','failed','cancelled','unknown']);
const kinds = new Set(['round','message','model','tool']);
const runtime = new Set(['turn_ttft','model_wait','api_retry','streaming','queue','compaction','idle']);
const subtypes = new Map([['agent','agent_wait'],['write_stdin','command_poll'],['approval','user_wait'],['other','sleep']]);
const codeOrder = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const valid = x => Number.isSafeInteger(x) && x >= 0;
const instant = x => valid(x) && x >= 946684800000 && x <= 4102444800000 ? x : null;
const parseDate = x => typeof x === 'string' ? instant(Date.parse(x)) : null;
const emptyUsage = () => ({input:null, output:null, cached:null, reasoning:null, total:null});

function usageOf(event) {
  const data = event?.usage;
  const usage = emptyUsage();
  if (!data || !['message','model'].includes(event.kind)) return usage;
  for (const key of counters) {
    if (data[key] == null) continue;
    if (!valid(data[key]) || data[key] > 2147483647) return emptyUsage();
    usage[key] = data[key];
  }
  if ((usage.cached !== null && usage.input !== null && usage.cached > usage.input) ||
      (usage.reasoning !== null && usage.output !== null && usage.reasoning > usage.output)) return emptyUsage();
  if (usage.input !== null && usage.output !== null) {
    const sum = usage.input + usage.output;
    if (usage.total !== null && sum !== usage.total) return emptyUsage();
    usage.total = sum;
  }
  return usage;
}

function addUsage(sum, row) {
  for (const key of counters) {
    const n = row.usage[key];
    if (n !== null) sum.usage[key] = (sum.usage[key] ?? 0) + n;
  }
  sum.measured += row.measured;
}

function timing(event, fallback) {
  let startMs = instant(event?.start_ms), endMs = instant(event?.end_ms);
  let durationMs = valid(event?.duration_ms) && event.duration_ms <= 2678400000 ? event.duration_ms : null;
  if (startMs !== null && endMs !== null) {
    if (endMs < startMs) endMs = null;
    else durationMs = endMs - startMs;
  } else if (durationMs !== null) {
    if (startMs !== null) endMs = instant(startMs + durationMs);
    else if (endMs !== null) startMs = instant(endMs - durationMs);
  }
  let timeSource = 'recorded';
  if (startMs === null && endMs === null && fallback) {
    startMs = parseDate(fallback.providerTimestamp ?? fallback.provider_timestamp);
    timeSource = 'provider';
    if (startMs === null) {
      startMs = parseDate(fallback.observedAt ?? fallback.observed_at);
      timeSource = 'observed';
    }
  }
  if (startMs === null && endMs === null && durationMs === null) timeSource = 'unavailable';
  return {startMs,endMs,durationMs,timeSource};
}

function rowFor(kind, anchor, event, key) {
  const action = kind === 'model' && runtime.has(event?.action) ? event.action
    : kind === 'tool' && subtypes.get(event.tool) === event.action ? event.action : undefined;
  const usage = action ? emptyUsage() : usageOf(event);
  return {
    ...(action ? {action} : {}),
    key, kind, state: states.has(event?.state) ? event.state : kind === 'message' ? 'complete' : 'unknown',
    round:0, messageId:anchor.id, ordinal:anchor.ordinal, role:anchor.role,
    tool:kind === 'tool' ? (tools.has(event.tool) ? event.tool : 'other') : null,
    ...timing(event,kind === 'message' ? anchor : null),
    usage, measured:counters.some(field => usage[field] !== null) ? 1 : 0,
  };
}

// Parallel requests contribute once to wall time. A missing end is never
// filled from the next prompt, which could be hours later.
function covered(intervals) {
  if (!intervals.length) return null;
  intervals.sort((a,b) => a[0]-b[0]);
  let through = 0, sum = 0;
  for (const [start,end] of intervals) {
    sum += Math.max(0, end - Math.max(through,start));
    through = Math.max(through,end);
  }
  return sum;
}

const firstTime = row => row.startMs ?? row.endMs ?? Infinity;
function ordered(a,b) {
  return firstTime(a.row) - firstTime(b.row) || a.row.ordinal - b.row.ordinal ||
    a.sequence - b.sequence || codeOrder(a.row.key,b.row.key);
}

export function buildTimeline(messages, events = []) {
  if (!Array.isArray(messages) || !Array.isArray(events)) {
    throw new TypeError('Session timeline requires arrays of visible messages and operations.');
  }
  const anchors = new Map();
  for (const m of messages) {
    if (typeof m?.id !== 'string' || !m.id || !valid(m.ordinal) || typeof m.role !== 'string' || anchors.has(m.id)) {
      throw new TypeError('Session timeline received an ambiguous message or ordinal.');
    }
    anchors.set(m.id, m);
  }
  const sorted = [...anchors.values()].sort((a,b) => a.ordinal-b.ordinal || codeOrder(a.id,b.id));
  const seen = new Set(), messageEvents = new Map(), rounds = new Map(), operations = [];
  const explicitRound = new Map();
  for (const e of events) {
    if (!anchors.has(e?.message_id) || !kinds.has(e.kind) || !valid(e.sequence) ||
        typeof e.key !== 'string' || !e.key || seen.has(e.key)) continue;
    seen.add(e.key);
    if (e.kind === 'round') {
      rounds.set(e.key,e);
      if (!explicitRound.has(e.message_id)) explicitRound.set(e.message_id,e.key);
    } else if (e.kind === 'message') {
      const old = messageEvents.get(e.message_id);
      if (!old || e.sequence < old.sequence || (e.sequence === old.sequence && e.key < old.key)) {
        messageEvents.set(e.message_id,e);
      }
    } else operations.push(e);
  }

  const groups = new Map(), forMessage = new Map();
  function ensure(key, anchor) {
    if (!groups.has(key)) groups.set(key,{key, anchor, items:[]});
    const group = groups.get(key);
    if (anchor.ordinal < group.anchor.ordinal) group.anchor = anchor;
    return group;
  }
  let previous = null;
  for (const message of sorted) {
    const e = messageEvents.get(message.id);
    const groupKey = e?.round_key ?? explicitRound.get(message.id) ??
      (message.role === 'user' || previous === null ? 'inferred:' + message.id : previous);
    const row = rowFor('message',message,e,'message:' + message.id);
    ensure(groupKey,message).items.push({row,sequence:e?.sequence ?? -1});
    forMessage.set(message.id,groupKey);
    previous = groupKey;
  }
  for (const [key,e] of rounds) ensure(key,anchors.get(e.message_id));
  for (const e of operations) {
    const anchor = anchors.get(e.message_id);
    const row = rowFor(e.kind,anchor,e,e.kind + ':' + e.key);
    ensure(e.round_key ?? forMessage.get(anchor.id),anchor).items.push({row,sequence:e.sequence});
  }

  const timeline = {
    rows:[], startMs:null, endMs:null, elapsedMs:null, activeMs:null,
    rounds:0, messages:sorted.length, tools:0, models:0, usage:emptyUsage(), measured:0,
  };
  const intervals = [];
  let points = 0;
  function include(row) {
    for (const t of [row.startMs,row.endMs]) {
      if (t === null) continue;
      timeline.startMs = Math.min(timeline.startMs ?? Infinity,t);
      timeline.endMs = Math.max(timeline.endMs ?? -Infinity,t);
      points++;
    }
  }
  const orderedGroups = [...groups.values()].sort((a,b) =>
    a.anchor.ordinal - b.anchor.ordinal ||
    (rounds.get(a.key)?.sequence ?? Infinity) - (rounds.get(b.key)?.sequence ?? Infinity) ||
    codeOrder(a.key,b.key));
  for (const group of orderedGroups) {
    const recorded = rounds.get(group.key);
    const anchor = recorded ? anchors.get(recorded.message_id) : group.anchor;
    const parent = rowFor('round',anchor,recorded,'round:' + group.key);
    parent.round = ++timeline.rounds;
    if (parent.startMs !== null && parent.endMs !== null) intervals.push([parent.startMs,parent.endMs]);
    include(parent);
    timeline.rows.push(parent);
    group.items.sort(ordered);
    for (const {row} of group.items) {
      row.round = parent.round;
      if (row.kind === 'model' && !row.action) timeline.models++;
      if (row.kind === 'tool') timeline.tools++;
      if (!recorded && parent.startMs === null && row.startMs !== null) {
        // A marker helps align the inferred group, without implying that
        // the time to the next visible message was spent generating it.
        parent.startMs = row.startMs;
        parent.timeSource = row.timeSource;
      }
      addUsage(parent,row);
      include(row);
      timeline.rows.push(row);
    }
    addUsage(timeline,parent);
  }
  if (points >= 2) timeline.elapsedMs = timeline.endMs - timeline.startMs;
  timeline.activeMs = covered(intervals);
  return timeline;
}
