import { and, eq, sql } from 'drizzle-orm';
import { db } from './db';
import { decryptBarkKey, sendBark } from './bark';
import { visibleTasksFilter } from './board-access';
import { visibleSessionsFilter } from './session-access';
import { sessions, tasks } from './schema';
import { isPluginOutdated, releaseInfo } from './plugin-contract';
import { approvalComponent } from './approval/component';
import { rows, item } from './approval/store';
import { LEASE_MS } from './presence';
import { notificationEvents, type NotificationDeliveryStatus } from './notification-types';

const labels = new Map<string, string>(notificationEvents);
type Delivery = {
  id: string;
  user_id: string;
  kind: string;
  object_id: string;
  fields: string[];
  attempts: number;
  device_id: string;
  device_nickname: string;
  event_id: string;
  event_at: string;
};

export async function expireSessionConnections() {
  await db.transaction(async tx => {
    const [lock] = await tx.execute<{ acquired: boolean }>(sql`SELECT pg_try_advisory_xact_lock(21980, 31) AS acquired`);
    if (!lock.acquired) return;
    await tx.execute(sql`
      WITH expired AS (
        UPDATE session_presence p SET expired_at = now()
        WHERE p.state <> 'closed' AND p.expired_at IS NULL
          AND p.seen_at <= now() - ${LEASE_MS} * interval '1 millisecond'
        RETURNING p.session_id, p.seen_at
      )
      SELECT pcp_queue_notification('session.connection_lost', candidate.session_id)
      FROM (SELECT session_id, max(seen_at) AS seen_at FROM expired GROUP BY session_id) candidate
      WHERE NOT EXISTS (
        SELECT 1 FROM session_presence other WHERE other.session_id = candidate.session_id AND (
          (other.state <> 'closed' AND other.seen_at > now() - ${LEASE_MS} * interval '1 millisecond') OR
          (other.state = 'closed' AND other.seen_at > candidate.seen_at)
        )
      )`);
  });
}

async function deliveryBody(delivery: Delivery, isAdmin: boolean) {
  if (delivery.kind === 'approval.requested') {
    if (!approvalComponent().enabled) return null;
    const [question] = await db.transaction(tx =>
      rows(tx, delivery.user_id, sql`q.id::text=${delivery.object_id}`));
    if (!question || item(question).state !== 'open') return null;
    const message = 'Review a pending question in PCP.';
    const origin = process.env.PCP_APP_URL;
    if (!origin || !URL.canParse(origin) || new URL(origin).protocol !== 'https:') return message;
    return message + '\n' + new URL('/approvals?id=' + question.id, new URL(origin).origin).href;
  }
  if (delivery.kind === 'plugin.outdated') {
    const release = releaseInfo();
    if (delivery.fields[0] !== release.version) return null;
    const [plugin] = await db.execute<{ label: string; device_id: string; installed: string }>(sql`
      SELECT label, device_id, report->>'plugin_version' AS installed FROM plugin_instances
      WHERE id = ${delivery.object_id} AND owner_user_id = ${delivery.user_id}
        AND NOT revoked AND credential_expires_at > now() AND client_type <> 'manual'`);
    if (!plugin || !isPluginOutdated(plugin.installed, release.version)) return null;
    return `${plugin.label} (${plugin.device_id})\nInstalled: ${plugin.installed} · Available: ${release.version}\n${release.url}`;
  }
  const actor = { kind: 'user' as const, userId: delivery.user_id, displayName: '', isAdmin };
  const [object] = delivery.kind.startsWith('task.')
    ? await db.select({ title: tasks.title }).from(tasks).where(and(eq(tasks.id, delivery.object_id), visibleTasksFilter(actor)))
    : await db.select({ title: sessions.title }).from(sessions).where(and(eq(sessions.id, delivery.object_id), visibleSessionsFilter(actor)));
  if (!object) return null;
  const fields = delivery.fields.length ? `\nChanged: ${delivery.fields.join(', ')}` : '';
  return `${object.title.slice(0, 140)}${fields}`;
}

export async function dispatchNotifications(
  send: (key: string, title: string, body: string) => ReturnType<typeof sendBark> = sendBark,
) {
  await expireSessionConnections();
  const deliveries = await db.execute<Delivery>(sql`
    WITH due AS (
      SELECT id FROM notification_deliveries WHERE available_at <= now()
      ORDER BY available_at, id LIMIT 8 FOR UPDATE SKIP LOCKED
    )
    UPDATE notification_deliveries d SET available_at = now() + interval '90 seconds', attempts = attempts + 1
    FROM due WHERE d.id = due.id
    RETURNING d.id::text, d.user_id, d.kind, d.object_id, d.fields, d.attempts, d.device_id,
      d.device_nickname, d.event_id::text, d.created_at::text AS event_at`);
  await Promise.all(deliveries.map(async delivery => {
    const [recipient] = await db.execute<{ bark_key: string; is_admin: boolean; nickname: string }>(sql`
      SELECT n.bark_key, u.is_admin, n.nickname FROM notification_settings n JOIN users u ON u.id = n.user_id
      JOIN notification_deliveries d ON d.user_id = n.user_id AND d.device_id = n.id
      WHERE d.id = ${delivery.id} AND ${delivery.kind} = ANY(n.subscriptions)`);
    const label = labels.get(delivery.kind);
    let status: NotificationDeliveryStatus = 'skipped';
    let title = label ?? delivery.kind;
    let body = '';
    let detail = delivery.kind === 'plugin.outdated' ? 'The subscription or plugin update no longer applies.'
      : 'The subscription or the task/session was unavailable.';
    if (recipient && label) {
      const message = await deliveryBody(delivery, recipient.is_admin);
      if (message !== null) {
        let key: string | undefined;
        try { key = decryptBarkKey(recipient.bark_key, delivery.user_id); } catch { /* Re-enter the key after rotating the instance secret. */ }
        if (key) {
          title = `PCP · ${label}`;
          body = message;
          const result = await send(key, title, body);
          status = result === 'sent' ? 'sent' : result === 'retry' && delivery.attempts < 5 ? 'retrying' : 'failed';
          detail = result === 'sent' ? 'Bark accepted the notification.' : result === 'rejected'
            ? 'Bark rejected the notification.' : status === 'retrying' ? 'Temporary Bark error. Another attempt is scheduled.'
              : 'Bark could not be reached after five attempts.';
        } else {
          status = 'failed';
          detail = 'The saved Bark key could not be read. Re-enter it in Settings.';
        }
      }
    }
    await db.transaction(async tx => {
      const current = sql`id = ${delivery.id} AND attempts = ${delivery.attempts}`;
      const [changed] = status === 'retrying'
        ? await tx.execute(sql`UPDATE notification_deliveries
            SET available_at = now() + ${15 * 2 ** delivery.attempts} * interval '1 second'
            WHERE ${current} RETURNING id`)
        : await tx.execute(sql`DELETE FROM notification_deliveries WHERE ${current} RETURNING id`);
      if (changed || status !== 'skipped') {
        // Removing/replacing a device can clear a claimed queue row while Bark is answering.
        // Keep the result of actual attempts. A deleted user has no history to keep.
        await tx.execute(sql`INSERT INTO notification_history
          (user_id, kind, object_id, status, title, body, detail, attempt, device_id, device_nickname, event_id, event_at)
          SELECT id, ${delivery.kind}, ${delivery.object_id}, ${status}, ${title}, ${body}, ${detail}, ${delivery.attempts},
            ${delivery.device_id}, ${recipient?.nickname ?? delivery.device_nickname}, ${delivery.event_id}::bigint, ${delivery.event_at}::timestamptz
          FROM users WHERE id = ${delivery.user_id} FOR KEY SHARE`);
      }
    });
  }));
  return deliveries.length;
}
