import { taskContext } from '../core/task-context.mjs';
import { actionDetails } from '../codex/lib/action-details.mjs';
import { statsHash } from '../codex/lib/session-stats.mjs';
import { recordingScope } from './stats-sync.mjs';
import { ContextShareStats } from './contextshare-stats.mjs';
import { nativeSession } from './stats-events.mjs';
import { projected, v2Messages } from './v2-messages.mjs';

const types = ['session.execution.succeeded','session.execution.failed','session.execution.interrupted',
  'session.compaction.ended','session.deleted','session.archived','session.step.ended'];

// Use the OpenCode 2 Promise plugin API. The legacy client and event hook
// below are local bridges so registration and writing share one implementation.
export async function setupV2(ctx, {task = taskContext, record, scope = recordingScope} = {}) {
  const controller = new AbortController();
  const live = new Map();
  const captures = new Map();
  const pending = new Map();
  const session = {
    get:async ({path:{id},signal}) => ({data:await ctx.session.get({sessionID:id},{signal})}),
    messages:async ({path:{id},signal}, current) => {
      const messages = await ctx.session.context({sessionID:id},{signal});
      return {data:v2Messages(id, messages, captures.get(current))};
    },
  };
  const recorder = await ContextShareStats({client:{session}}, {record});
  const registration = await ctx.session.hook('context', async input => {
    const id = input.sessionID;
    if (!nativeSession(id) || controller.signal.aborted) return;
    try {
      const info = await ctx.session.get({sessionID:id});
      if (info?.id !== id || info.metadata?.imported || info.time?.archived || info.fork) return;
      const reset = live.get(id) ?? true;
      live.set(id,false);
      const text = await task({adapter:'opencode',id,parent:info.parentID,
        cwd:info.location?.directory || ctx.location.directory,reset});
      if (text) input.system.push({type:'text',text});
    } catch {
      if (live.has(id)) live.set(id,true);
      console.warn('ContextShare could not refresh shared goals for this OpenCode session.');
    }
  });
  // Code Mode assigns each nested invocation a distinct ID, but does not
  // create a transcript row for it. Pair only matching hook boundaries.
  const before = await ctx.tool.hook('execute.before', event => {
    if (!event.codemode || !live.has(event.sessionID)) return;
    pending.set(statsHash([event.sessionID,event.messageID,event.id]),Date.now());
    if (pending.size > 1000) pending.delete(pending.keys().next().value);
  });
  const tools = await ctx.tool.hook('execute.after', async event => {
    const {tool, sessionID, messageID, id, status} = event;
    if (!live.has(sessionID) || (!event.codemode && tool !== 'websearch')) return;
    const key = statsHash([sessionID,messageID,id]), start = pending.get(key), end = Date.now();
    pending.delete(key);
    // Keep only sanitized labels and structured result URLs. Never retain
    // the query, tool arguments, result bodies, snippets or console output.
    const results = tool === 'websearch' && status === 'completed' ? event.result?.output : undefined;
    const detail = actionDetails({type:'tool',tool,state:{input:event.input,metadata:{results}}});
    if (!detail || (!event.codemode && !detail.sources)) return;
    const current = await scope(sessionID).catch(() => undefined);
    if (!current || !live.has(sessionID)) return;
    const byMessage = captures.get(current) ?? new Map();
    const calls = byMessage.get(messageID) ?? new Map();
    if (event.codemode && start !== undefined) {
      calls.set(id,{type:'tool',id:key,tool:detail.name,[projected]:detail,state:{status,time:{start,end}}});
    } else if (detail.sources) calls.set(id,{sources:detail.sources});
    if (calls.size > 1000) calls.delete(calls.keys().next().value);
    byMessage.set(messageID,calls);
    if (byMessage.size > 1000) byMessage.delete(byMessage.keys().next().value);
    captures.set(current,byMessage);
    if (captures.size > 32) captures.delete(captures.keys().next().value);
  });
  async function close(id) {
    recorder.event({event:{type:'session.deleted',properties:{info:{id}}}});
    if (live.delete(id)) await task({adapter:'opencode',id,end:true});
  }
  async function listen() {
    for await (const event of ctx.event.subscribe({types,signal:controller.signal})) {
      const id = event.data?.sessionID;
      if (controller.signal.aborted || !live.has(id)) continue;
      if (event.type === 'session.deleted' || event.type === 'session.archived') {
        await close(id).catch(() => console.warn('ContextShare could not close an OpenCode run.'));
      } else if (event.type === 'session.compaction.ended') {
        live.set(id,true);
      } else {
        // A snapshot can overlap a subsequent execution. The recorder
        // serializes per session and skips still-streaming messages.
        void recorder.event({event:{type:'session.idle',properties:{sessionID:id}}});
      }
    }
  }
  void listen().catch(() => {
    if (!controller.signal.aborted) console.warn('ContextShare stopped receiving OpenCode events.');
  });
  return async () => {
    controller.abort();
    // The standalone CLI disposes plugins as soon as execution ends. Wait
    // for the terminal snapshot before invalidating its lease and captures.
    await recorder.flush();
    recorder.dispose();
    captures.clear();
    pending.clear();
    await Promise.allSettled([registration.dispose(),before.dispose(),tools.dispose(),...[...live.keys()].map(close)]);
  };
}
