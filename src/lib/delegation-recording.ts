import { sql } from 'drizzle-orm';
import { createId } from './auth';
import { accountDevice, type Connection } from './plugin-auth';
import { events } from './schema';
import { resolveBinding } from './session-binding';
import { resolveLifecycleSession, type SessionIdentity } from './session-lifecycle';
import { LifecycleError, type LifecycleTx } from './session-writer-lock';
import { mergeSessionMessages, type MergeMessage } from './sync-store';

// Archived workers may renew a lease and submit original events, not obtain
// context, start another assignment, or update metadata through a reconnect.
export async function recordingSession(tx: LifecycleTx, instance: Connection, body: SessionIdentity,
  create: boolean, ending = false) {
  try {
    return await resolveLifecycleSession(tx,instance,body,create,ending);
  } catch (error) {
    if (!(error instanceof LifecycleError) || error.code!=='SESSION_OUTSIDE_CONNECTION_SCOPE' ||
      !accountDevice(instance) || !body.native_id || body.session_id || body.resume_from || body.launch_ticket) throw error;
    const agent=body.adapter ?? 'codex';
    const {session}=await resolveBinding(tx,instance,agent,body.native_id,false);
    if (!session?.archived || session.sessionClass==='group' || session.mode==='locked') throw error;
    const [archive]=await tx.execute<{parent_key:string}>(sql`
      SELECT e.parent_key FROM task_delegations d JOIN session_spawns e USING(child_id)
      JOIN tasks t ON t.id=d.task_id AND t.owner_user_id=d.owner_user_id
      WHERE d.child_id=${session.id} AND d.task_id=${session.taskId} AND d.owner_user_id=${instance.ownerUserId}
        AND d.archived_at IS NOT NULL AND e.instance_id=${instance.id} AND e.parent_id=d.creator_id
      FOR UPDATE OF d,t`);
    if (!archive) throw error;
    if (body.parent_native_id && archive.parent_key!==`${instance.deviceId}:${agent}:${body.parent_native_id}`)
      throw new LifecycleError('SESSION_PARENT_CONFLICT');
    return session;
  }
}

export async function mergeDelegatedRecording(tx: LifecycleTx, instance: Connection,
  session: {id:string;archived:boolean}, messages: MergeMessage[]) {
  const actor=`plugin:${instance.id}`, id=session.id;
  const result=await mergeSessionMessages(id,messages,instance.deviceId,actor,new Date(),tx);
  if (!session.archived || !result.ok || result.first_ordinal===null) return result;

  // The original session row is writer-locked throughout this transaction.
  // Only newly inserted execution counts, never a receipt, alias or replay.
  const [work]=await tx.execute<{at:string}>(sql`
    SELECT max(m.provider_timestamp)::text AS at FROM messages m
    JOIN task_delegations d ON d.child_id=m.session_id
    WHERE m.session_id=${id} AND m.ordinal>=${result.first_ordinal}
      AND m.role IN ('user','assistant','tool') AND m.provider_timestamp>d.archived_at`);
  if (!work?.at) return result;
  await tx.execute(sql`UPDATE sessions SET archived=false WHERE id=${id}`);
  await tx.execute(sql`SELECT set_config('pcp.actor',${actor},true)`);
  const reopened=await tx.execute<{id:string}>(sql`
    WITH RECURSIVE path(id,parent_id) AS (
      SELECT t.id,t.parent_id FROM task_delegations d JOIN tasks t ON t.id=d.task_id WHERE d.child_id=${id}
      UNION SELECT t.id,t.parent_id FROM path p JOIN tasks t ON t.id=p.parent_id WHERE t.owner_user_id=${instance.ownerUserId}
    ) UPDATE tasks t SET completed=false,completed_at=NULL,updated_at=now()
      WHERE t.id IN (SELECT id FROM path) AND t.completed AND t.owner_user_id=${instance.ownerUserId}
        AND t.completed_at<${work.at}::timestamptz RETURNING t.id`);
  await tx.execute(sql`UPDATE task_delegations SET archived_at=NULL WHERE child_id=${id}`);
  await tx.insert(events).values({id:createId('evt'),sessionId:id,actor,action:'delegation.reopened',
    detailsJson:{at:work.at,task_ids:reopened.map(row=>row.id)}});
  return result;
}
