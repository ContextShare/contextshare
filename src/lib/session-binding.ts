import { and, eq, sql } from 'drizzle-orm';
import { accountDevice, type Connection } from './plugin-auth';
import { connectionSessions, pluginInstances, sessions } from './schema';
import { LifecycleError, type LifecycleTx } from './session-writer-lock';

const outside = () => new LifecycleError('SESSION_OUTSIDE_CONNECTION_SCOPE', 403);

/** Recheck after authentication and serialize revocation/rotation with the write.
 * Sync can update last_confirmed_sync_at, so avoid a shared lock upgrade. */
async function lockConnection(tx: LifecycleTx, instance: Connection) {
  const [current] = await tx.select().from(pluginInstances)
    .where(and(eq(pluginInstances.id, instance.id), eq(pluginInstances.revoked, false),
      sql`${pluginInstances.credentialExpiresAt} > clock_timestamp()`)).for('no key update');
  if (!current || current.tokenHash !== instance.tokenHash || current.deviceId !== instance.deviceId ||
      current.ownerUserId !== instance.ownerUserId || current.clientType !== instance.clientType ||
      current.scopeSessionId !== instance.scopeSessionId || current.purpose !== instance.purpose ||
      current.revision !== instance.revision) throw new LifecycleError('INSTANCE_CREDENTIAL_REJECTED', 401);
}

export async function resolveBinding(tx: LifecycleTx, instance: Connection, agent: string, native: string | undefined, create: boolean) {
  await lockConnection(tx, instance);
  if (instance.scopeSessionId) {
    const [session] = await tx.select().from(sessions).where(eq(sessions.id, instance.scopeSessionId)).for('update');
    // A scoped legacy grant cannot stand in for a coding device, even when
    // the caller supplies a matching device label or knows the lease run ID.
    if (session?.externalKey && /^[^:]+:(codex|claude|opencode):/.test(session.externalKey)) throw outside();
    return {session};
  }
  if (!accountDevice(instance) || !native) throw outside();
  const owner = instance.ownerUserId;
  // UUID spelling is case insensitive; OpenCode's opaque IDs are not.
  const normalized = agent === 'opencode' ? native : native.toLowerCase();
  const prefix = `${instance.deviceId}:${agent}:`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(42,hashtext(${`${owner}:${agent}:${normalized}`}))`);
  // Preserve the exact spelling on historical rows. Never choose between
  // ambiguous historical variants unless the caller supplied an exact key.
  const matches = await tx.execute<{external_key:string}>(sql`SELECT external_key FROM sessions WHERE owner_user_id=${owner}
    AND split_part(external_key,':',2)=${agent}
    AND (CASE WHEN split_part(external_key,':',2)='opencode' THEN split_part(external_key,':',3)
              ELSE lower(split_part(external_key,':',3)) END)=${normalized}
    AND external_key ~ '^[^:]+:(codex|claude|opencode):[^:]+$'`);
  const local = matches.map(row=>row.external_key).filter(key=>key.startsWith(prefix));
  if (local.length > 1 && !local.includes(prefix+native)) throw outside();
  const key = local.length === 1 ? local[0] : prefix+native;
  // Keep the existing external-key lock (global unique index, not account scoped).
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
  const [grant] = await tx.select().from(connectionSessions).where(and(
    eq(connectionSessions.instanceId,instance.id), eq(connectionSessions.purpose,'upload'),
    eq(connectionSessions.localKey,key))).for('share');
  const [session] = await tx.select().from(sessions).where(eq(sessions.externalKey,key)).for('update');
  if (grant && (grant.sessionId !== session?.id || grant.expiresAt)) throw outside();
  if (session) {
    if (session.ownerUserId !== owner || session.agentName !== agent || session.deviceId !== instance.deviceId) throw outside();
    if (!grant) throw new LifecycleError('DEVICE_RECOVERY_REQUIRED',403);
  } else if (create && matches.length) {
    // Exact pre-existing copies above stay separate. Never pick a winner,
    // including when the original is archived or its connection was revoked.
    throw new LifecycleError('NATIVE_THREAD_ALREADY_BOUND');
  }
  return {session,key};
}
