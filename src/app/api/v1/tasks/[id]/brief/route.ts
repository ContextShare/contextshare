import { NextRequest } from 'next/server';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { events } from '@/lib/schema';
import { createId } from '@/lib/auth';
import { authenticateUi } from '@/lib/ui-auth';
import { lockContextOwner } from '@/lib/task-context-owner';
import { LifecycleError } from '@/lib/session-writer-lock';
import { contextJson, contextError } from '@/lib/context-response';
import { boundedText } from '@/lib/bounded-body';

export const dynamic='force-dynamic';
const pageSize=5;
const schema=z.object({revision:z.number().int().nonnegative(),goal:z.string().trim().min(1).max(1500),
  constraints:z.string().max(1500), acceptance:z.string().max(1500),
  sources:z.array(z.string().trim().min(1).max(200)).max(12)}).strict();

async function brief(request:NextRequest,{params:{id}}:{params:{id:string}}){
  try {
    const auth=await authenticateUi(request);
    if('error' in auth)return contextJson({code:auth.code,error:auth.error},auth.status);
    const data=request.method==='PUT'?schema.safeParse(await boundedText(request,32768).then(JSON.parse).catch(()=>null)):null;
    return await db.transaction(async tx=>{
      const owner=await lockContextOwner(tx,request,auth.actor,id,'BRIEF_OWNER_REQUIRED');
      if(!data) {
        const query=request.nextUrl.searchParams;
        const history=query.has('history');
        const before=history ? query.get('before') : null;
        if(history && (query.get('history')!=='1' || query.getAll('history').length!==1 ||
            query.getAll('before').length>1 || (before!==null &&
              (!/^[1-9]\d{0,9}$/.test(before) || Number(before)>2147483647)))) {
          throw new LifecycleError('INVALID_BRIEF_CURSOR',400);
        }
        // A cited message may have moved, become private or been removed
        // since publication. Recheck each version and preserve source order.
        const rows=await tx.execute<{revision:number;body:unknown;published_at?:string}>(sql`
          SELECT b.revision,${history ? sql`b.published_at,` : sql``}
            jsonb_build_object('goal',b.body->>'goal',
            'constraints',coalesce(b.body->>'constraints',''),'acceptance',coalesce(b.body->>'acceptance',''),
            'sources',(SELECT coalesce(jsonb_agg(m.id ORDER BY ref.ord),'[]'::jsonb)
              FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(b.body->'sources')='array'
                THEN b.body->'sources' ELSE '[]'::jsonb END) WITH ORDINALITY ref(message_id,ord)
              JOIN messages m ON m.id=ref.message_id JOIN sessions s ON s.id=m.session_id
              WHERE s.task_id=b.task_id AND s.owner_user_id=b.publisher AND NOT s.archived AND s.class<>'group')
          ) AS body FROM task_published_briefs b
          WHERE b.task_id=${id} AND b.publisher=${owner}
            ${before ? sql`AND b.revision<${Number(before)}` : sql``}
          ORDER BY b.revision DESC LIMIT ${history ? pageSize+1 : 1}`);
        if(!history) return contextJson(rows[0] ?? {revision:0,body:null});
        // The task lock keeps the reviewed head stable across both reads.
        // Another publisher's intervening revisions are never selectable.
        const latest=before ? (await tx.execute<{revision:number}>(sql`
          SELECT revision FROM task_published_briefs WHERE task_id=${id} AND publisher=${owner}
          ORDER BY revision DESC LIMIT 1`))[0] : rows[0];
        return contextJson({revision:latest?.revision ?? 0,items:rows.slice(0,pageSize),
          ...(auth.method==='recovery' && {read_only:true}),
          next:rows.length>pageSize ? String(rows[pageSize-1].revision) : null});
      }
      if(!data.success)throw new LifecycleError('INVALID_BRIEF',400);
      const {revision,...body}=data.data;
      // Compare against the same publication the editor saw. The primary
      // key spans all publishers, so allocation continues across transfers.
      const [sequence]=await tx.execute<{visible:number;next_revision:number}>(sql`
        SELECT coalesce(max(revision) FILTER (WHERE publisher=${owner}),0) AS visible,
          coalesce(max(revision),0)+1 AS next_revision FROM task_published_briefs WHERE task_id=${id}`);
      if(revision!==sequence.visible)throw new LifecycleError('BRIEF_CHANGED');
      for(const message of body.sources){
        const [source]=await tx.execute(sql`SELECT m.id FROM messages m JOIN sessions s ON s.id=m.session_id
          WHERE m.id=${message} AND s.task_id=${id} AND s.owner_user_id=${owner} AND NOT s.archived AND s.class<>'group' FOR SHARE`);
        if(!source)throw new LifecycleError('BRIEF_SOURCE_INACCESSIBLE',404);
      }
      const next=sequence.next_revision;
      await tx.execute(sql`INSERT INTO task_published_briefs(task_id,revision,publisher,body) VALUES (${id},${next},${owner},${JSON.stringify(body)}::jsonb)`);
      await tx.insert(events).values({id:createId('evt'),actor:`human:${owner}`,action:'context.published',detailsJson:{task_id:id,revision:next}});
      return contextJson({revision:next,body});
    });
  }catch(error){return contextError(error);}
}
export { brief as GET, brief as PUT };
