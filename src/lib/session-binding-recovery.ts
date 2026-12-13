import { sql } from 'drizzle-orm';
import { createId } from './auth';
import { connectionSessions, events } from './schema';
import { LifecycleError, type LifecycleTx } from './session-writer-lock';
import type { UiActor } from './ui-auth';

/** Explicit owner operation, never called by a plugin start or sync. Require
 * a freshly approved and claimed enrollment for the original environment.
 * The replacement still has to acquire a lease through normal lifecycle. */
export async function recoverSessionBinding(tx: LifecycleTx, actor: UiActor, sessionId: string, instanceId: string) {
  const denied = () => new LifecycleError('DEVICE_RECOVERY_NOT_VERIFIED',403);
  if (actor.kind !== 'user') throw denied();
  const owner = actor.userId;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(40,hashtext(${owner}))`);
  const [device] = await tx.execute<{device_id:string}>(sql`
    SELECT i.device_id FROM plugin_instances i JOIN plugin_bind_requests b ON b.instance_id=i.id
    WHERE i.id=${instanceId} AND i.owner_user_id=${owner} AND b.owner_user_id=i.owner_user_id
      AND b.device_id=i.device_id AND b.credential_hash=i.token_hash AND b.client_type=i.client_type
      AND b.approved_at IS NOT NULL AND b.claimed_at >= b.approved_at AND b.expires_at > clock_timestamp()
      AND i.client_type IN ('plugin','helper') AND i.scope_session_id IS NULL AND i.purpose='upload'
      AND NOT i.revoked AND i.credential_expires_at > clock_timestamp() FOR UPDATE OF i FOR SHARE OF b`);
  if (!device) throw denied();
  const [session] = await tx.execute<{external_key:string}>(sql`
    SELECT external_key FROM sessions WHERE id=${sessionId} AND owner_user_id=${owner}
      AND device_id=${device.device_id} AND NOT archived AND class<>'group'
      AND external_key ~ '^[^:]+:(codex|claude|opencode):[^:]+$'
      AND external_key=device_id || ':' || agent_name || ':' || split_part(external_key,':',3) FOR UPDATE`);
  if (!session) throw denied();
  const prior = await tx.execute<{revoked:boolean;original:boolean}>(sql`
    SELECT i.revoked, EXISTS(SELECT FROM connection_sessions c WHERE c.instance_id=i.id
      AND c.session_id=${sessionId} AND c.local_key=${session.external_key}
      AND c.purpose='upload' AND c.expires_at IS NULL) AS original
    FROM plugin_instances i WHERE i.owner_user_id=${owner} AND i.device_id=${device.device_id}
      AND i.id<>${instanceId} AND i.purpose='upload' AND i.scope_session_id IS NULL
    ORDER BY i.id FOR SHARE`);
  if (!prior.some(row=>row.original) || prior.some(row=>!row.revoked)) throw denied();
  const inserted = await tx.insert(connectionSessions).values({instanceId,sessionId,purpose:'upload',localKey:session.external_key})
    .onConflictDoNothing().returning();
  if (!inserted.length) throw denied();
  await tx.insert(events).values({id:createId('evt'),sessionId,actor:`human:${owner}`,
    action:'session.binding_recovered',detailsJson:{instance_id:instanceId}});
}
