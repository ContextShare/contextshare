import { isDeepStrictEqual } from 'node:util';
import { and, asc, count, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db';
import { decisionWaitsBySession } from '../approval/decision-waits';
import { accountDevice, type Connection } from '../plugin-auth';
import { pluginConfigSchema } from '../plugin-contract';
import { messages, messageSyncKeys, sessions, sessionStats, syncReceipts } from '../schema';
import { visibleSessionsFilter } from '../session-access';
import { resolveLifecycleSession } from '../session-lifecycle';
import { LifecycleError, type LifecycleTx, verifySessionWriterLock } from '../session-writer-lock';
import { currentSnapshotHash } from '../sync-receipts';
import type { UiActor } from '../ui-auth';
import { mergeStatsEvent, STATS_PAGE_SIZE, STATS_SESSION_LIMIT, type StatsUpload } from './contract';
import { publicEvent, recordedEvent, statsRow } from './rows';
import { statsEnabled } from './enabled';

const conflict = () => new LifecycleError('STATS_EVENT_CONFLICT');

// Match plugin authentication and the personal report. JSONB containment
// matches an exact array member, including punctuation in a configured name.
function membership(group: string) {
  return sql`(u.is_admin OR (jsonb_typeof(u.groups_json)='array'
    AND u.groups_json @> ${JSON.stringify([group])}::text::jsonb))`;
}

async function anchorIds(tx: LifecycleTx, sessionId: string, keys: string[]) {
  const originals = await tx.select({id: messages.id, key: messages.externalMessageId}).from(messages)
    .where(and(eq(messages.sessionId, sessionId), inArray(messages.externalMessageId, keys))).for('share');
  // Older imported messages have no external ID on the message itself.
  const aliases = await tx.select({id: messages.id, key: messageSyncKeys.externalId}).from(messageSyncKeys)
    .innerJoin(messages, and(eq(messages.id, messageSyncKeys.messageId), eq(messages.sessionId, messageSyncKeys.sessionId)))
    .where(and(eq(messageSyncKeys.sessionId, sessionId), inArray(messageSyncKeys.externalId, keys),
      isNull(messages.externalMessageId))).for('share');

  const anchors = new Map<string, string>();
  for (const {id, key} of [...originals, ...aliases]) {
    if (!key || (anchors.has(key) && anchors.get(key) !== id)) throw conflict();
    anchors.set(key, id);
  }
  if (anchors.size !== keys.length) throw new LifecycleError('STATS_ANCHOR_NOT_FOUND');
  return anchors;
}

async function writeBatch(tx: LifecycleTx, sessionId: string, events: StatsUpload['events']) {
  const anchors = await anchorIds(tx, sessionId, [...new Set(events.map(e => e.message_key))]);
  const messageIds = events.filter(e => e.kind === 'message').map(e => anchors.get(e.message_key)!);
  const prior = await tx.select().from(sessionStats).where(and(eq(sessionStats.sessionId, sessionId), or(
    inArray(sessionStats.eventKey, events.map(e => e.key)),
    messageIds.length ? and(eq(sessionStats.kind, 'message'), inArray(sessionStats.messageId, messageIds)) : undefined,
  )));
  const byKey = new Map(prior.map(row => [row.eventKey, row]));
  const byMessage = new Map(prior.filter(row => row.kind === 'message').map(row => [row.messageId, row.eventKey]));
  const changes: (typeof sessionStats.$inferInsert)[] = [];
  let added = 0;
  for (const event of events) {
    const messageId = anchors.get(event.message_key)!;
    const old = byKey.get(event.key);
    if (old && old.messageId !== messageId) throw conflict();
    if (event.kind === 'message') {
      if (byMessage.has(messageId) && byMessage.get(messageId) !== event.key) throw conflict();
      byMessage.set(messageId, event.key);
    }
    const merged = old ? mergeStatsEvent(recordedEvent(old), event) : event;
    if (!merged) throw conflict();
    const row = statsRow(sessionId, messageId, merged);
    if (!old) added++;
    if (!old || !isDeepStrictEqual(row, old)) changes.push(row);
  }

  if (added) {
    const [{size}] = await tx.select({size: count()}).from(sessionStats).where(eq(sessionStats.sessionId, sessionId));
    if (size + added > STATS_SESSION_LIMIT) throw new LifecycleError('STATS_SESSION_LIMIT');
  }
  if (!changes.length) return;
  // The locked session serializes writers, including competing retries and
  // the first insert. Never update event identity or its message reference.
  await tx.insert(sessionStats).values(changes).onConflictDoUpdate({
    target: [sessionStats.sessionId, sessionStats.eventKey],
    set: {
      state: sql`excluded.state`, roundKey: sql`excluded.round_key`,
      tool: sql`excluded.tool`, action: sql`coalesce(session_stats.action, excluded.action)`,
      startMs: sql`excluded.start_ms`, endMs: sql`excluded.end_ms`, durationMs: sql`excluded.duration_ms`,
      inputTokens: sql`excluded.input_tokens`, outputTokens: sql`excluded.output_tokens`,
      cachedTokens: sql`excluded.cached_tokens`, reasoningTokens: sql`excluded.reasoning_tokens`,
      totalTokens: sql`excluded.total_tokens`,
    },
  });
}

export async function recordSessionStats(instance: Connection, body: StatsUpload) {
  if (!accountDevice(instance)) throw new LifecycleError('ACCOUNT_DEVICE_REQUIRED', 403);
  if (!pluginConfigSchema.parse(instance.desiredConfig).sync_enabled) throw new LifecycleError('SYNC_DISABLED');
  const writer = `plugin:${instance.id}`;
  return db.transaction(async tx => {
    // Check after reading the bounded body. A preference change during the
    // upload must take effect before any event can be recorded.
    if (!await statsEnabled(instance.ownerUserId, tx)) throw new LifecycleError('STATS_DISABLED');
    // statsEnabled holds the user's settings row FOR SHARE through commit.
    // Membership can have changed while the request body was being read.
    const group = process.env.PCP_OIDC_REQUIRED_GROUP;
    if (group) {
      const [current] = await tx.execute(sql`SELECT 1 FROM users u
        WHERE u.id=${instance.ownerUserId} AND ${membership(group)}`);
      if (!current) throw new LifecycleError('INSTANCE_CREDENTIAL_REJECTED', 401);
    }
    const session = await resolveLifecycleSession(tx, instance, {native_id: body.native_id, adapter: 'codex'});
    await verifySessionWriterLock(tx, session.id, body.run_id, writer);
    const [receipt] = await tx.select().from(syncReceipts).where(eq(syncReceipts.sessionId, session.id)).for('share');
    if (!receipt || receipt.state !== 'synced' || !receipt.confirmedAt ||
        receipt.sourceKey !== session.externalKey || receipt.sourceFingerprint !== body.fingerprint ||
        receipt.provider !== 'codex' || receipt.deviceId !== instance.deviceId ||
        receipt.statsRunId !== body.run_id || receipt.statsInstanceId !== instance.id ||
        !receipt.snapshotHash || receipt.snapshotHash !== await currentSnapshotHash(tx, session.id)) {
      throw new LifecycleError('STATS_UNVERIFIED');
    }
    await writeBatch(tx, session.id, body.events);
    // A slow upload must not cross lease expiry or implicitly renew the lease.
    await verifySessionWriterLock(tx, session.id, body.run_id, writer);
    return {accepted: body.events.length};
  });
}

/** Keep even an empty authorized page distinguishable from missing access. */
async function eventPage(tx: LifecycleTx, actor: UiActor, sessionId: string, after?: string) {
  const visible = visibleSessionsFilter(actor) ?? sql`true`;
  const rows = await tx.select({allowed: sql<boolean>`(${visible}) IS TRUE`, stat: sessionStats})
    .from(sessions)
    .leftJoin(sessionStats, and(
      eq(sessionStats.sessionId, sessions.id), visible,
      after ? gt(sessionStats.eventKey, after) : undefined,
      sql`EXISTS (
        SELECT 1 FROM messages m
        WHERE m.id = ${sessionStats.messageId} AND m.session_id = ${sessionStats.sessionId}
          AND (m.external_message_id = ${sessionStats.messageKey}
            OR (m.external_message_id IS NULL AND EXISTS (
              SELECT 1 FROM message_sync_keys k WHERE k.message_id = m.id
                AND k.session_id = m.session_id AND k.external_id = ${sessionStats.messageKey}
            )))
      )`,
    ))
    .where(eq(sessions.id, sessionId))
    .orderBy(asc(sessionStats.eventKey)).limit(STATS_PAGE_SIZE + 1);
  if (!rows.length) throw new LifecycleError('NOT_FOUND', 404);
  if (!rows[0].allowed) throw new LifecycleError('FORBIDDEN', 403);
  const events = rows.slice(0, STATS_PAGE_SIZE).flatMap(({stat}) => stat ? [publicEvent(stat)] : []);
  return {events, next: rows.length > STATS_PAGE_SIZE ? events[events.length - 1].key : null};
}

/** One snapshot for the current account, visibility, anchors and board waits.
 * A prior role or session lookup cannot grant access to a later page. */
export async function readSessionStats(actor: UiActor, sessionId: string, after?: string, cookieHash?: string) {
  return db.transaction(async tx => {
    if (!await statsEnabled(actor.userId, tx)) return {events: [], next: null, disabled: true};
    if (actor.kind === 'user') {
      if (!cookieHash) throw new LifecycleError('SESSION_EXPIRED', 401);
      const group = process.env.PCP_OIDC_REQUIRED_GROUP;
      const [account] = await tx.execute<{permitted: boolean}>(sql`
        SELECT u.is_admin=${actor.isAdmin} AND ${group ? membership(group) : sql`true`} AS permitted
        FROM users u JOIN web_sessions w ON w.user_id=u.id
        WHERE u.id=${actor.userId} AND w.id_hash=${cookieHash} AND w.expires_at>clock_timestamp()
        FOR SHARE OF w`);
      if (!account) throw new LifecycleError('SESSION_EXPIRED', 401);
      if (!account.permitted) throw new LifecycleError('FORBIDDEN', 403);
    }
    const page = await eventPage(tx, actor, sessionId, after);
    // Approval history has stricter permissions than the recording. Return
    // only timestamp pairs and only alongside the first page.
    const waits = !after && cookieHash
      ? (await decisionWaitsBySession(actor, cookieHash, [sessionId], tx)).get(sessionId) : undefined;
    return waits?.length ? {...page, decision_waits: waits} : page;
  }, {isolationLevel: 'repeatable read'});
}
