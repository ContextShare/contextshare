import { NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { decryptBarkKey, sendBark } from './bark';
import { db } from './db';
import { selected, subscriptions, type NotificationAccount } from './notifications/access';

const deviceKey = z.string().trim().regex(/^[A-Za-z0-9_-]{8,128}$/);
const deviceSettings = z.object({
  nickname: z.string().trim().min(1).max(60).refine(name => !/[\x00-\x1f\x7f]/.test(name)),
  subscriptions,
}).strict();
const createDevice = deviceSettings.extend({ device_key: deviceKey });
const editDevice = deviceSettings.extend({ device_key: deviceKey.optional() });

export function readDeviceSettings(body: unknown, create: boolean) {
  const parsed = (create ? createDevice : editDevice).safeParse(body);
  if (!parsed.success) return null;
  return { ...parsed.data, subscriptionsSql: selected(parsed.data.subscriptions) };
}

export const deviceNotFound = () => NextResponse.json({ error: 'Bark device not found.' }, { status: 404 });
export const invalidDevice = () => NextResponse.json({ error: 'Enter a nickname, a valid Bark key, and supported events.' }, { status: 400 });

export async function sendDeviceTest({id:userId,tx}: NotificationAccount, deviceId: string) {
  const [row] = await tx.execute<{ bark_key: string; nickname: string }>(sql`
    UPDATE notification_settings SET last_test_at = now()
    WHERE user_id = ${userId} AND id = ${deviceId} AND provider='bark'
      AND (last_test_at IS NULL OR last_test_at < now() - interval '15 seconds')
    RETURNING bark_key, nickname`);
  if (!row) {
    const [exists] = await tx.execute(sql`SELECT 1 FROM notification_settings WHERE user_id = ${userId} AND id = ${deviceId} AND provider='bark'`);
    return exists ? NextResponse.json({ error: 'Wait 15 seconds between tests for this device.' }, { status: 409 }) : deviceNotFound();
  }
  return () => deliverTest(userId,deviceId,row);
}

async function deliverTest(userId:string, deviceId:string, row:{nickname:string;bark_key:string}) {
  const title = 'PCP test notification';
  const body = 'This is a test of your PCP Bark notifications.';
  let key: string | undefined;
  try { key = decryptBarkKey(row.bark_key, userId); } catch { /* Record the failure without exposing the saved key. */ }
  const result = key ? await sendBark(key, title, body) : null;
  const sent = result === 'sent';
  const detail = !key ? 'Re-enter your Bark device key in Settings.'
    : sent ? 'Bark accepted the test notification.'
      : result === 'retry' ? 'Temporary Bark error. Try again in a moment.' : 'Bark rejected the test. Check your saved device key.';
  await db.execute(sql`INSERT INTO notification_history
    (user_id, kind, object_id, status, title, body, detail, attempt, device_id, device_nickname, event_id, event_at)
    SELECT id, 'notification.test', 'test', ${sent ? 'sent' : 'failed'}, ${title}, ${body}, ${detail}, 1,
      ${deviceId}, ${row.nickname}, nextval('notification_event_id_seq'), now()
    FROM users WHERE id = ${userId} FOR KEY SHARE`);
  if (!sent) return NextResponse.json({ error: detail, sent: false }, { status: key ? 502 : 409 });
  return NextResponse.json({ sent: true });
}
