import { NextRequest } from 'next/server';
import { sql } from 'drizzle-orm';
import { conversationOnly, conversationTurn, resolveContextGrant } from '@/lib/task-context';
import { db } from '@/lib/db';
import { contextJson, contextError } from '@/lib/context-response';
import { searchSessions } from '@features/search/engine';
import { componentEnabled } from '@/lib/component-settings';
import { measureRetrieval } from '@/lib/context-retrieval';
import { recordContextUsage } from '@/lib/context-usage';
import { LifecycleError } from '@/lib/session-writer-lock';

export const dynamic='force-dynamic';

// The general session index also contains system/tool messages, summaries and
// compactions. A hit must never disclose a match in those fields to a reader
// whose grant allows only the visible conversation.
async function conversationSearch(ids: string[], q: string) {
  if (!ids.length) return [];
  const rows = await db.execute<{id:string}>(sql`
    SELECT s.id FROM sessions s
    WHERE s.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::text::jsonb))
      AND (strpos(lower(s.title),lower(${q}))>0 OR EXISTS (
        SELECT 1 FROM messages m WHERE m.session_id=s.id AND ${conversationTurn}
          AND strpos(lower(left(m.content,32768)),lower(${q}))>0))
    ORDER BY s.updated_at DESC, s.id LIMIT 30`);
  return rows.map(row => row.id);
}

export async function GET(request:NextRequest){
  try {
    const token=request.headers.get('authorization')?.replace(/^Bearer /,'') || '';
    const scope=await resolveContextGrant(token,'membership');
    const q=request.nextUrl.searchParams.get('q')?.trim();
    if(!q || q.length>500 || q.includes('\0'))throw new LifecycleError('INVALID_CONTEXT_QUERY',400);
    const indexed = new Set(scope.sources.filter(s=>!conversationOnly(s)).map(s=>s.id));
    const conversations = scope.sources.filter(conversationOnly).map(s=>s.id);
    const enhanced = indexed.size > 0 && process.env.PCP_SEARCH_URL?.trim() &&
      await componentEnabled('contextsearch', scope.instance.ownerUserId);
    const [ranked, visible] = await Promise.all([
      enhanced ? searchSessions(q,[...indexed]).catch(() => null) : null,
      conversationSearch(conversations,q),
    ]);
    const matchesInScope = ranked?.ids ?? await conversationSearch([...indexed], q);
    const ids=new Set([...matchesInScope.filter(id=>indexed.has(id)),...visible]);
    const current=await resolveContextGrant(token,{sourceIds:[...ids]});
    const permitted=new Map(current.sources.map(s=>[s.id,s]));
    const matches=[...ids].flatMap(id=>{
      const hit=permitted.get(id);
      return hit?[{session_id:id,task_id:hit.task_id,relation:hit.relation,title:hit.title,sync_state:hit.state}]:[];
    });
    const response={semantic:ranked?.semantic ?? false,matches};
    await recordContextUsage({ownerId:scope.instance.ownerUserId, sessionId:scope.home.id, taskId:scope.home.taskId,
      kind:'search', level:'direct', response, retrieval:measureRetrieval(scope),
      references:matches.map(hit=>({taskId:hit.task_id, sessionId:hit.session_id, value:hit}))});
    return contextJson(response);
  }catch(error){return contextError(error);}
}
