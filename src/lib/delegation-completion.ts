import { sql } from 'drizzle-orm';
import { createId } from './auth';
import type { Connection } from './plugin-auth';
import { events } from './schema';
import { resolveLifecycleSession, type SessionIdentity } from './session-lifecycle';
import { LifecycleError, type LifecycleTx, verifySessionWriterLock } from './session-writer-lock';

type Completion = SessionIdentity & {
  run_id:string; child_session_id:string; task_id:string; completion_id:string; completed_at:string;
};

export async function completeDelegation(tx: LifecycleTx, instance: Connection, body: Completion) {
  const owner = instance.ownerUserId, actor = `plugin:${instance.id}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(40,hashtext(${owner}))`);
  const parent = await resolveLifecycleSession(tx,instance,body);
  await verifySessionWriterLock(tx,parent.id,body.run_id,actor);
  const [root] = await tx.execute<{completion_id:string|null; same_time:boolean}>(sql`
    SELECT d.completion_id, d.completed_at=${body.completed_at}::timestamptz AS same_time
    FROM task_delegations d JOIN session_spawns e USING(child_id)
    JOIN tasks p ON p.id=d.parent_task_id
    WHERE d.creator_id=${parent.id} AND e.parent_id=d.creator_id AND e.instance_id=${instance.id}
      AND p.id=${parent.taskId} AND p.owner_user_id=${owner} AND d.owner_user_id=${owner}
      AND d.child_id=${body.child_session_id} AND d.task_id=${body.task_id}
    FOR SHARE OF p,e`);
  if (!root) throw new LifecycleError('DELEGATION_NOT_OWNED',403);
  if (root.completion_id === body.completion_id && root.same_time) return {replayed:true};
  if (root.completion_id) throw new LifecycleError('DELEGATION_ALREADY_COMPLETED');
  const [used] = await tx.execute(sql`SELECT 1 FROM task_delegations
    WHERE creator_id=${parent.id} AND completion_id=${body.completion_id}`);
  if (used) throw new LifecycleError('COMPLETION_ID_CONFLICT');

  // Follow proven delegation edges only, never arbitrary children of a task.
  // Lock the current session/task pairs before checking event time so racing
  // appends either fence this completion or see an archived assignment.
  const branch = await tx.execute<{child_id:string;task_id:string}>(sql`
    WITH RECURSIVE branch(child_id,task_id) AS (
      SELECT ${parent.id}::text,${parent.taskId}::text UNION
      SELECT d.child_id,d.task_id FROM branch b JOIN task_delegations d
        ON d.creator_id=b.child_id AND d.parent_task_id=b.task_id
      JOIN session_spawns e ON e.child_id=d.child_id AND e.parent_id=d.creator_id
      JOIN tasks t ON t.id=d.task_id AND t.parent_id=b.task_id
      JOIN sessions s ON s.id=d.child_id AND s.task_id=t.id
      WHERE (b.child_id<>${parent.id} OR d.child_id=${body.child_session_id})
        AND s.owner_user_id=${owner} AND t.owner_user_id=${owner} AND d.owner_user_id=${owner}
        AND NOT s.archived AND NOT t.completed AND s.class<>'group' AND s.mode<>'locked'
    ) SELECT b.* FROM branch b JOIN sessions s ON s.id=b.child_id JOIN tasks t ON t.id=b.task_id
      JOIN task_delegations d ON d.child_id=b.child_id
      WHERE b.child_id<>${parent.id} AND s.task_id=t.id AND t.parent_id=d.parent_task_id
        AND t.owner_user_id=${owner} AND s.owner_user_id=${owner} AND NOT t.completed AND NOT s.archived
      ORDER BY s.id FOR UPDATE OF s,t,d`);
  if (!branch.some(row=>row.child_id===body.child_session_id)) throw new LifecycleError('DELEGATION_CHANGED');
  const ids = sql`(${sql.join(branch.map(row=>sql`${row.child_id}`),sql`,`)})`;
  const tasks = sql`(${sql.join(branch.map(row=>sql`${row.task_id}`),sql`,`)})`;
  const at = sql`${body.completed_at}::timestamptz`;
  const [stale] = await tx.execute(sql`
    SELECT 1 WHERE ${at}>clock_timestamp() OR EXISTS (
      SELECT FROM task_delegations d WHERE child_id IN ${ids}
        AND (date_trunc('milliseconds',created_at)>${at} OR EXISTS (
          SELECT FROM sessions s WHERE s.task_id=d.task_id AND s.id<>d.child_id))
    ) OR EXISTS (SELECT FROM messages WHERE session_id IN ${ids}
        AND role IN ('user','assistant','tool') AND provider_timestamp>${at})`);
  if (stale) throw new LifecycleError('STALE_DELEGATION_COMPLETION');
  await tx.execute(sql`SELECT set_config('pcp.actor',${actor},true)`);
  await tx.execute(sql`UPDATE task_delegations SET archived_at=${at} WHERE child_id IN ${ids}`);
  await tx.execute(sql`UPDATE task_delegations SET completion_id=${body.completion_id},completed_at=${at}
    WHERE child_id=${body.child_session_id}`);
  await tx.execute(sql`UPDATE tasks SET completed=true,completed_at=${at},updated_at=now() WHERE id IN ${tasks}`);
  await tx.execute(sql`UPDATE sessions SET archived=true,updated_at=now() WHERE id IN ${ids}`);
  await tx.insert(events).values({id:createId('evt'),sessionId:parent.id,actor,action:'delegation.completed',
    detailsJson:{creator_id:parent.id,parent_task_id:parent.taskId,child_id:body.child_session_id,
      task_id:body.task_id,completion_id:body.completion_id,completed_at:body.completed_at,archived:branch}});
  return {replayed:false, archived:branch.length};
}
