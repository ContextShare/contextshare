import { NextRequest } from 'next/server';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { pluginInstances, events } from '@/lib/schema';
import { authenticateUi } from '@/lib/ui-auth';
import { lockContextOwner } from '@/lib/task-context-owner';
import { createId } from '@/lib/auth';
import { LifecycleError } from '@/lib/session-writer-lock';
import { type ContextPolicy } from '@/lib/task-context';
import { accountDevice } from '@/lib/plugin-auth';
import { contextJson, contextError } from '@/lib/context-response';
import { boundedText } from '@/lib/bounded-body';
export const dynamic='force-dynamic';
import { launchKey } from '@/lib/launch-parent';
const schema=z.object({enabled:z.boolean(),instance_ids:z.array(z.string().min(1).max(100)).max(100),revision:z.number().int().nonnegative(),launch_key:launchKey.nullable().optional()}).strict();
export async function GET(request:NextRequest,{params}:{params:{id:string}}) {
  try {
    const auth=await authenticateUi(request);
    if('error' in auth)return contextJson({code:auth.code,error:auth.error},auth.status);
    return await db.transaction(async tx=>{
      const owner=await lockContextOwner(tx,request,auth.actor,params.id,'CONTEXT_POLICY_OWNER_REQUIRED');
      // Keep an old owner's policy as a boundary. Skipping it would silently
      // replace a restriction with the next ancestor or the account default.
      const [nearest]=await tx.execute<ContextPolicy>(sql`
        WITH RECURSIVE path AS (
          SELECT id,parent_id,1 AS depth FROM tasks WHERE id=${params.id} AND owner_user_id=${owner}
          UNION ALL SELECT t.id,t.parent_id,p.depth+1 FROM tasks t JOIN path p ON t.id=p.parent_id
            WHERE t.owner_user_id=${owner} AND p.depth<32
        ) SELECT b.* FROM path p JOIN task_context_policies b ON b.task_id=p.id ORDER BY p.depth LIMIT 1`);
      if(nearest && nearest.owner_user_id!==owner) throw new LifecycleError('CONTEXT_POLICY_OWNER_REQUIRED',404);
      const eligible=await tx.select({id:pluginInstances.id,label:pluginInstances.label,device_id:pluginInstances.deviceId,
        scopeSessionId:pluginInstances.scopeSessionId,clientType:pluginInstances.clientType,purpose:pluginInstances.purpose}).from(pluginInstances)
        .where(and(eq(pluginInstances.ownerUserId,owner),eq(pluginInstances.revoked,false),eq(pluginInstances.purpose,'upload'),sql`${pluginInstances.credentialExpiresAt}>clock_timestamp()`));
      const connections=eligible.map(({id,label,device_id})=>({id,label,device_id}));
      const available=new Set(connections.map(c=>c.id));
      const instance_ids=nearest ? nearest.instance_ids.filter(id=>available.has(id)) : eligible.filter(accountDevice).map(c=>c.id);
      const inherited=nearest?.task_id!==params.id;
      const policy=inherited ? {task_id:params.id,enabled:nearest?.enabled ?? true,revision:0,instance_ids}
        : {...nearest,instance_ids};
      return contextJson({policy,connections,inherited});
    });
  }catch(error){return contextError(error);}
}
export async function PUT(request:NextRequest,{params}:{params:{id:string}}) {
  try {
    const auth=await authenticateUi(request);
    if('error' in auth)return contextJson({code:auth.code,error:auth.error},auth.status);
    const body=schema.safeParse(await boundedText(request,16384).then(JSON.parse).catch(()=>null));
    if(!body.success)throw new LifecycleError('INVALID_CONTEXT_POLICY',400);
    const b=body.data;
    return await db.transaction(async tx=>{
      const owner=await lockContextOwner(tx,request,auth.actor,params.id,'CONTEXT_POLICY_OWNER_REQUIRED');
      const [old]=await tx.execute<ContextPolicy>(sql`SELECT * FROM task_context_policies WHERE task_id=${params.id}`);
      if(old && old.owner_user_id!==owner)throw new LifecycleError('CONTEXT_POLICY_OWNER_REQUIRED',404);
      if((old?.revision ?? 0)!==b.revision)throw new LifecycleError('CONTEXT_POLICY_CHANGED');
      const ids=[...new Set(b.instance_ids)];
      const allowed=ids.length ? await tx.select({id:pluginInstances.id}).from(pluginInstances).where(and(inArray(pluginInstances.id,ids),eq(pluginInstances.ownerUserId,owner),eq(pluginInstances.revoked,false),eq(pluginInstances.purpose,'upload'),sql`${pluginInstances.credentialExpiresAt}>clock_timestamp()`)).for('share') : [];
      if(allowed.length!==ids.length || (b.enabled && !ids.length))throw new LifecycleError('CONTEXT_CONNECTION_NOT_ACCESSIBLE',403);
      const key=b.launch_key===undefined ? old?.launch_key ?? null : b.launch_key;
      if(key){
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
        const [other]=await tx.execute(sql`SELECT 1 FROM task_context_policies WHERE launch_key=${key} AND task_id<>${params.id} AND owner_user_id=${owner}`);
        if(other)throw new LifecycleError('PROJECT_ALREADY_ASSIGNED');
      }
      const [policy]=await tx.execute<ContextPolicy>(sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids,revision,launch_key) VALUES(${params.id},${owner},${b.enabled},${JSON.stringify(ids)}::jsonb,1,${key})
        ON CONFLICT(task_id) DO UPDATE SET enabled=excluded.enabled,instance_ids=excluded.instance_ids,launch_key=excluded.launch_key,revision=task_context_policies.revision+1,updated_at=clock_timestamp()
          WHERE task_context_policies.owner_user_id=excluded.owner_user_id RETURNING *`);
      if(!policy)throw new LifecycleError('CONTEXT_POLICY_OWNER_REQUIRED',404);
      await tx.insert(events).values({id:createId('evt'),action:'context.policy_updated',actor:`human:${owner}`,detailsJson:{task_id:params.id,revision:policy.revision,enabled:b.enabled,instance_ids:ids}});
      return contextJson({policy});
    });
  }catch(error){return contextError(error);}
}
