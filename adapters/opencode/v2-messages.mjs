import { visibleText } from '../codex/lib/transcript.mjs';

// Only in-process projections can carry nested hook details. JSON supplied
// by a legacy SDK cannot opt into the v2 token or capture interpretation.
export const projected = Symbol('opencode-v2');

// OpenCode 2.6.4 exposes a per-session context array. Its token buckets
// are disjoint and its assistant timestamps separate dispatch, first output,
// end of stream, and completion (possibly much later, after tools settle).
export function v2Messages(sessionID, context, captures = new Map()) {
  if (!Array.isArray(context)) throw Error('OPENCODE_INVALID_CONTEXT');
  const records = [];
  let parentID, unanchored;
  for (const message of context) {
    if (!message || !['user','assistant','shell','idle','compaction'].includes(message.type)) continue;
    const {id, type, time, tokens, error, finish, outcome} = message;
    if (message.sessionID !== undefined && message.sessionID !== sessionID) throw Error('OPENCODE_INVALID_SESSION');
    if (type === 'user') {
      parentID = id;
      unanchored = undefined;
    }
    if (type === 'compaction' && message.status === 'running') continue;
    const info = {id, sessionID, role:type, time, tokens, error, finish, outcome, [projected]:true,
      ...(type !== 'user' && {parentID})};
    const parts = [];
    const add = part => parts.push({id:'prt_'+parts.length, sessionID, messageID:id, ...part});
    if (type === 'user') add({type:'text',text:message.text});
    if (type === 'assistant') {
      if (!Array.isArray(message.content)) throw Error('OPENCODE_INVALID_CONTENT');
      const calls = captures.get(id);
      const direct = new Set();
      for (const item of message.content) {
        if (item.type === 'text') add({type:'text',text:item.text});
        if (item.type !== 'tool' || !item.state) continue;
        const {name:tool, state, time:clock} = item;
        direct.add(item.id);
        const sources = tool === 'websearch' && calls?.get(item.id)?.sources;
        add({type:'tool',tool,state:{status:state.status,input:state.input,
          time:{start:clock?.ran,end:clock?.completed},
          metadata:sources ? {sources} : state.metadata}});
      }
      for (const [callID, call] of calls ?? []) {
        if (call[projected] && !direct.has(callID)) add(call);
      }
    }
    if (type === 'shell') {
      const failed = message.status !== 'exited' || (message.exit !== undefined && message.exit !== 0);
      add({type:'tool',tool:'shell',state:{status:failed ? 'error' : 'completed',
        input:{command:message.command}, time:{start:time?.created,end:time?.completed}}});
    }
    // session.context() starts at the latest compaction. The original
    // prompt may be gone. Keep leading tool-only steps with the first
    // visible reply in that execution, never across idle or a new user.
    if (type === 'compaction' && !parentID) unanchored = [];
    if (unanchored) {
      if (type === 'assistant' && (Number.isInteger(time?.completed) || error) && visibleText(parts)) {
        for (const previous of unanchored) previous.anchorID = id;
        unanchored = undefined;
      } else unanchored.push(info);
    }
    records.push({info,parts});
    if (type === 'idle') {
      parentID = undefined;
      unanchored = undefined;
    }
  }
  return records;
}
