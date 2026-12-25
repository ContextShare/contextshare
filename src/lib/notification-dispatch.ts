import { oidcMember } from '@/lib/oidc-access';
import { sql } from 'drizzle-orm';
import { db } from './db';
import { decryptBarkKey, sendBark } from './bark';
import { isPluginOutdated, releaseInfo } from './plugin-contract';
import { approvalNotification } from '@features/approval/server';
import type { NotificationDeliveryStatus } from './notification-types';
import { eventBody, labels, safeText, visibleEvent } from './notifications/events';
import { accountAddress, decryptConnection, smtpHosts } from './notifications/smtp-config';
import { siteSender, verified, type Mailbox } from './notifications/subscribers';
import { sendSmtp, smtpDetail } from './notifications/smtp';

type Delivery = {
  id: string;
  user_id: string;
  kind: string;
  object_id: string;
  object_revision: number | null;
  fields: string[];
  attempts: number;
  device_id: string;
  device_nickname: string;
  event_id: string;
  event_at: string;
};
type Recipient = Mailbox & {
  provider: 'bark' | 'smtp';
  nickname: string;
  bark_key: string | null;
  encrypted_config: string | null;
};
type BarkSender = (key: string, title: string, body: string) => ReturnType<typeof sendBark>;
type Attempt = { status: NotificationDeliveryStatus; detail: string };

export async function expireSessionConnections() {
  await db.transaction(async tx => {
    const [lock] = await tx.execute<{ acquired: boolean }>(sql`SELECT pg_try_advisory_xact_lock(21980, 31) AS acquired`);
    if (!lock.acquired) return;
    await tx.execute(sql`
      WITH expired AS (
        UPDATE session_presence p SET expired_at = now()
        WHERE p.state <> 'closed' AND p.expired_at IS NULL
          AND p.seen_at <= now() - (SELECT cutoff_seconds FROM site_settings WHERE id=1) * interval '1 second'
        RETURNING p.session_id, p.seen_at
      )
      SELECT pcp_queue_notification('session.connection_lost', candidate.session_id)
      FROM (SELECT session_id, max(seen_at) AS seen_at FROM expired GROUP BY session_id) candidate
      WHERE NOT EXISTS (
        SELECT 1 FROM session_presence other WHERE other.session_id = candidate.session_id AND (
          (other.state <> 'closed' AND other.seen_at > now() - (SELECT cutoff_seconds FROM site_settings WHERE id=1) * interval '1 second') OR
          (other.state = 'closed' AND other.seen_at > candidate.seen_at)
        )
      )`);
  });
}

async function deliveryBody(delivery: Delivery) {
  if (delivery.kind === 'pcp.upgraded') return eventBody(delivery.kind, delivery.object_id);
  if (delivery.kind === 'approval.requested') {
    // Before notification revisions were recorded, all deliveries used v1.
    return approvalNotification(delivery.user_id, delivery.object_id, delivery.object_revision ?? 1);
  }
  if (delivery.kind === 'plugin.outdated') {
    const release = releaseInfo();
    if (delivery.fields[0] !== release.version) return null;
    const [plugin] = await db.execute<{label: string; device_id: string; installed: string}>(sql`
      SELECT label, device_id, report->>'plugin_version' AS installed FROM plugin_instances
      WHERE id = ${delivery.object_id} AND owner_user_id = ${delivery.user_id}
        AND NOT revoked AND credential_expires_at > clock_timestamp() AND client_type <> 'manual'`);
    if (!plugin || !isPluginOutdated(plugin.installed, release.version)) return null;
    return safeText(`${plugin.label} (${plugin.device_id})\nInstalled: ${plugin.installed} · Available: ${release.version}\n${release.url}`);
  }
  const [object] = await db.execute<{title: string}>(delivery.kind.startsWith('task.')
    ? sql`SELECT title FROM tasks WHERE id=${delivery.object_id} AND owner_user_id=${delivery.user_id}`
    : sql`SELECT title FROM sessions WHERE id=${delivery.object_id} AND owner_user_id=${delivery.user_id}
        AND NOT archived AND class <> 'group'`);
  if (!object) return null;
  const fields = delivery.fields.length ? '\nChanged: ' + safeText(delivery.fields.join(', ')) : '';
  return eventBody(delivery.kind, object.title) + fields;
}

async function attempt(
  delivery: Delivery, recipient: Recipient, title: string, body: string, bark: BarkSender, smtp: typeof sendSmtp,
): Promise<Attempt> {
  const retry = delivery.attempts < 5;
  if (recipient.provider === 'smtp') {
    const address = accountAddress(recipient.email_target);
    const encrypted = recipient.encrypted_config;
    const config = encrypted && decryptConnection(siteSender, encrypted);
    if (!address || !encrypted || !config || !smtpHosts().includes(config.host)
        || !verified(delivery.user_id,recipient)) {
      return { status: 'failed', detail: smtpDetail.invalid };
    }
    const result = await smtp(config, address, title, body);
    const status = result === 'sent' ? 'sent' : result === 'retry' && retry ? 'retrying' : 'failed';
    return { status, detail: smtpDetail[result] + (status === 'retrying' ? ' Another attempt is scheduled.' : '') };
  }
  let key: string | undefined;
  try {
    if (recipient.bark_key) key = decryptBarkKey(recipient.bark_key, delivery.user_id);
  } catch { /* The instance secret may have changed. Never log the saved key. */ }
  if (!key) return { status: 'failed', detail: 'The saved Bark key could not be read. Re-enter it in Settings.' };
  const result = await bark(key, title, body);
  const status = result === 'sent' ? 'sent' : result === 'retry' && retry ? 'retrying' : 'failed';
  const detail = result === 'sent' ? 'Bark accepted the notification.' : result === 'rejected'
    ? 'Bark rejected the notification.' : status === 'retrying' ? 'Temporary Bark error. Another attempt is scheduled.'
      : 'Bark could not be reached after five attempts.';
  return { status, detail };
}

export async function dispatchNotifications(bark: BarkSender = sendBark, smtp: typeof sendSmtp = sendSmtp) {
  await expireSessionConnections();
  const deliveries = await db.execute<Delivery>(sql`
    WITH due AS (
      SELECT id FROM notification_deliveries WHERE available_at <= now()
      ORDER BY available_at, id LIMIT 8 FOR UPDATE SKIP LOCKED
    )
    UPDATE notification_deliveries d SET available_at = now() + interval '90 seconds', attempts = attempts + 1
    FROM due WHERE d.id = due.id
    RETURNING d.id::text, d.user_id, d.kind, d.object_id, d.object_revision, d.fields, d.attempts, d.device_id,
      d.device_nickname, d.event_id::text, d.created_at::text AS event_at`);
  await Promise.all(deliveries.map(async delivery => {
    const label = labels.get(delivery.kind);
    const message = label ? await deliveryBody(delivery) : null;
    // Make this the final database check before sending. Replacing a provider,
    // transferring the source, or revoking group access invalidates pending work.
    const [recipient] = await db.execute<Recipient>(sql`
      SELECT p.id,p.bark_key,p.nickname,p.provider,p.email_target,p.smtp_connection,p.verified_for,s.encrypted_config
      FROM notification_deliveries n JOIN notification_settings p ON p.user_id=n.user_id AND p.id=n.device_id
      JOIN users u ON u.id=n.user_id
      LEFT JOIN notification_smtp_server s ON p.provider='smtp' AND s.id=1
      WHERE n.id=${delivery.id} AND n.user_id=${delivery.user_id} AND n.attempts=${delivery.attempts}
        AND p.enabled AND p.provider IN ('bark','smtp') AND n.kind=ANY(p.subscriptions)
        AND ${oidcMember()}
        AND (${visibleEvent()})`);
    const title = 'PCP · ' + (label ?? 'Notification');
    const body = recipient && message !== null && label ? message : '';
    const result: Attempt = recipient && message !== null && label
      ? await attempt(delivery, recipient, title, body, bark, smtp)
      : { status: 'skipped', detail: 'This subscription, event or account is no longer eligible for notification.' };
    const {status, detail} = result;
    await db.transaction(async tx => {
      const current = sql`id = ${delivery.id} AND attempts = ${delivery.attempts}`;
      const [changed] = status === 'retrying'
        ? await tx.execute(sql`UPDATE notification_deliveries
            SET available_at = now() + ${15 * 2 ** delivery.attempts} * interval '1 second'
            WHERE ${current} RETURNING id`)
        : await tx.execute(sql`DELETE FROM notification_deliveries WHERE ${current} RETURNING id`);
      if (!changed && status === 'skipped') {
        // A settings change between claim and the recipient check removed
        // our queue entry. Only a newer worker or terminal log supersedes us.
        const [newer] = await tx.execute(sql`SELECT 1 FROM notification_deliveries WHERE id=${delivery.id}
          UNION ALL SELECT 1 FROM notification_history WHERE user_id=${delivery.user_id}
            AND event_id=${delivery.event_id}::bigint AND device_id=${delivery.device_id}
            AND attempt>=${delivery.attempts} LIMIT 1`);
        if (newer) return;
      }
      // Removing a destination while a provider responds can cancel a
      // claimed delivery. Preserve actual attempts without promising retries.
      const cancelled = !changed && status === 'retrying';
      const provider = recipient?.provider ?? (delivery.device_id === 'smtp' || delivery.device_id.startsWith('smtp-') ? 'smtp' : 'bark');
      await tx.execute(sql`INSERT INTO notification_history
        (user_id,kind,object_id,status,title,body,detail,attempt,device_id,device_nickname,event_id,event_at,provider)
        SELECT id, ${delivery.kind}, ${delivery.object_id}, ${cancelled ? 'failed' : status}, ${title}, ${body},
          ${cancelled ? 'Delivery failed. Settings changed before another attempt could be scheduled.' : detail},
          ${delivery.attempts}, ${delivery.device_id}, ${recipient?.nickname ?? delivery.device_nickname},
          ${delivery.event_id}::bigint, ${delivery.event_at}::timestamptz, ${provider}
        FROM users WHERE id = ${delivery.user_id} FOR KEY SHARE`);
    });
  }));
  return deliveries.length;
}
