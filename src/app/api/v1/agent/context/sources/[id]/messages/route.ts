import { NextRequest } from 'next/server';
import { historyPayload, historyQuery, historySnapshot } from '@/lib/context-history';
import { contextHash, conversationOnly, resolveContextGrant } from '@/lib/task-context';
import { directContextSource, projectContextSource } from '@/lib/context-tasks';
import { measureRetrieval } from '@/lib/context-retrieval';
import { recordContextUsage } from '@/lib/context-usage';
import { db } from '@/lib/db';
import { events } from '@/lib/schema';
import { createId } from '@/lib/auth';
import { contextJson, contextError } from '@/lib/context-response';
import { LifecycleError } from '@/lib/session-writer-lock';
export const dynamic='force-dynamic';
export async function GET(request: NextRequest,{params}:{params:{id:string}}) {
  try {
    const token=request.headers.get('authorization')?.replace(/^Bearer /,'') || '';
    const scope=await resolveContextGrant(token,'membership');
    const taskId=request.nextUrl.searchParams.get('task_id');
    if(request.nextUrl.searchParams.getAll('task_id').length>1) throw new LifecycleError('INVALID_CONTEXT_QUERY',400);
    const implicit=scope.sources.find(s=>s.id===params.id);
    const source=taskId!==null ? await directContextSource(scope,taskId,params.id)
      : implicit ?? await projectContextSource(scope,params.id);
    if(!source) throw new LifecycleError('CONTEXT_SOURCE_NOT_ACCESSIBLE',404);
    const query=historyQuery(request.nextUrl.searchParams);
    const {snapshot,rows}=await historySnapshot({
      hash:contextHash(token), source:source.id, ...query,
      freezeConversation:conversationOnly(implicit ?? source), onlyConversation:conversationOnly(source),
    });
    const current=await resolveContextGrant(token,taskId===null && implicit ? {sourceIds:[source.id]} : 'membership');
    const allowed=taskId!==null ? await directContextSource(current,taskId,source.id)
      : source.relation==='project' ? await projectContextSource(current,source.id)
      : current.sources.find(s=>s.id===source.id && s.task_id===source.task_id && s.relation===source.relation);
    if(!allowed) throw new LifecycleError('CONTEXT_SOURCE_NOT_ACCESSIBLE',404);
    const response=historyPayload({session_id:allowed.id,task_id:allowed.task_id,relation:allowed.relation,
      title:allowed.title,sync_state:allowed.state,confirmed_at:allowed.confirmed_at},snapshot,rows,query);
    const page='message' in response ? [response.message] : response.messages;
    const through=page.at(-1)?.ordinal ?? query.after;
    await db.insert(events).values({id:createId('evt'),sessionId:scope.home.id,action:'context.history_read',
      actor:`context:${scope.instance.id}`,detailsJson:{source_id:source.id,relation:source.relation,
        after:query.after,through,snapshot,...(query.ordinal===null ? {} : {offset:query.offset})}});
    // Some authorized transcripts include tool output and system messages.
    // Preserve the full response for traffic and use the same roles as
    // conversationTurn for both sides of the drift share.
    const content=page.filter(m=>m.role==='user' || m.role==='assistant' || m.role==='correction').map(m=>m.content);
    await recordContextUsage({ownerId:scope.instance.ownerUserId, sessionId:scope.home.id, taskId:scope.home.taskId,
      kind:'history', level:'direct', response, retrieval:measureRetrieval(scope,{history:page.map(m=>m.content)}),
      references:[{taskId:allowed.task_id, sessionId:allowed.id, value:response, content}]});
    return contextJson(response);
  } catch(error) {return contextError(error);}
}
