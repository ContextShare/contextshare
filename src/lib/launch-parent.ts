import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { createId } from './auth';
import { events } from './schema';
import type { Connection } from './plugin-auth';
import { LifecycleError, type LifecycleTx } from './session-writer-lock';

export const launchKey = z.string().trim().toLowerCase().max(300).regex(/^git:[a-z0-9.-]+(?:\/[a-z0-9._-]+)+$/);
export const nativeId = z.union([z.string().uuid(), z.string().regex(/^ses_[a-zA-Z0-9_-]{5,100}$/)]);
export const adapter = z.enum(['codex','opencode','claude']);
export type LaunchHints = {project_key?:string; workspace_keys?:string[]; parent_native_id?:string; adapter?:z.infer<typeof adapter>};

/** Neither a repo URL nor a native ID is authority. Resolve the nearest owner
 * policy first, including disabled boundaries, and lock it through registration. */
export async function launchParent(tx:LifecycleTx, instance:Connection, hints:LaunchHints) {
  const owner = instance.ownerUserId;
  if (!hints.parent_native_id && !hints.project_key) return null;
  const key = `${instance.deviceId}:${hints.adapter ?? 'codex'}:${hints.parent_native_id}`;
  const [native] = hints.parent_native_id ? await tx.execute<{task_id:string}>(sql`
    SELECT s.task_id FROM connection_sessions c JOIN sessions s ON s.id=c.session_id
    WHERE c.local_key=${key} AND c.instance_id=${instance.id} AND c.purpose='upload'
      AND (c.expires_at IS NULL OR c.expires_at>now()) AND s.owner_user_id=${owner}
      AND NOT s.archived AND s.class<>'group' AND s.task_id IS NOT NULL FOR SHARE OF s,c`) : [];
  const [root] = hints.project_key ? await tx.execute<{task_id:string}>(sql`
    SELECT task_id FROM task_context_policies WHERE owner_user_id=${owner} AND launch_key=${hints.project_key}
      AND enabled AND instance_ids ? ${instance.id} FOR SHARE`) : [];
  const parent = native?.task_id ?? root?.task_id;
  if (!parent) return null;
  const [policy] = await tx.execute<{task_id:string;permitted:boolean;depth:number}>(sql`
    WITH RECURSIVE path AS (
      SELECT id,parent_id,1 AS depth FROM tasks WHERE id=${parent} AND owner_user_id=${owner}
      UNION ALL SELECT t.id,t.parent_id,p.depth+1 FROM tasks t JOIN path p ON t.id=p.parent_id
        WHERE t.owner_user_id=${owner} AND p.depth<32
    ) SELECT b.task_id,p.depth,b.enabled AND b.instance_ids ? ${instance.id} AS permitted
      FROM path p JOIN task_context_policies b ON b.task_id=p.id AND b.owner_user_id=${owner}
      ORDER BY p.depth LIMIT 1 FOR SHARE OF b`);
  if (!policy?.permitted || (root && root.task_id!==policy.task_id)) return null;
  if (policy.depth>=32) throw new LifecycleError('CONTEXT_TREE_TOO_DEEP');
  await reopenBranch(tx,instance,parent,policy.task_id);
  return parent;
}

export async function reopenBranch(tx:LifecycleTx, instance:Connection, parent:string, boundary:string) {
  const owner=instance.ownerUserId;
  await tx.execute(sql`SELECT set_config('pcp.actor',${`plugin:${instance.id}`},true)`);
  // Only reopen the requested path, stopping at the same owner and nearest
  // policy boundary. Completed siblings and descendants must stay archived.
  const reopened = await tx.execute<{id:string}>(sql`
    WITH RECURSIVE path AS (
      SELECT id,parent_id FROM tasks WHERE id=${parent} AND owner_user_id=${owner}
      UNION SELECT t.id,t.parent_id FROM tasks t JOIN path p ON t.id=p.parent_id
        WHERE t.owner_user_id=${owner} AND p.id<>${boundary}
          AND NOT EXISTS (SELECT FROM task_context_policies x WHERE x.task_id=p.id)
    ) UPDATE tasks SET completed=false,completed_at=NULL,updated_at=now()
      WHERE completed AND owner_user_id=${owner} AND id IN (SELECT id FROM path)
        AND EXISTS(SELECT FROM path WHERE id=${boundary}) RETURNING id`);
  if (reopened.length) await tx.insert(events).values({id:createId('evt'),actor:`plugin:${instance.id}`,
    action:'context.reopened',detailsJson:{parent,task_ids:reopened.map(r=>r.id)}});
}
