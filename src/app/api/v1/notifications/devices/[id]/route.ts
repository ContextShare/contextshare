import { NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { encryptBarkKey } from '@/lib/bark';
import { deviceNotFound, invalidDevice, publicDevice, readDeviceSettings, type StoredBarkDevice } from '@/lib/notification-devices';
import { effective, personalDevice } from '@/lib/notifications/access';

export const PUT = personalDevice(async ({id:userId,body,tx}, deviceId) => {
  const settings = readDeviceSettings(body, false);
  if (!settings) return invalidDevice();
  const key = settings.device_key;
  const events = effective(userId,settings.follow_defaults,settings.subscriptions);
  const [device] = await tx.execute<StoredBarkDevice>(sql`UPDATE notification_settings
        SET nickname=${settings.nickname}, subscriptions=${events},
          follow_defaults=${settings.follow_defaults}, enabled=${settings.enabled}
          ${key ? sql`, bark_key=${encryptBarkKey(key,userId)}` : sql``}
        WHERE user_id=${userId} AND id=${deviceId} AND provider='bark'
        RETURNING id,nickname,bark_key,subscriptions,follow_defaults,enabled`);
  if (!device) return deviceNotFound();
  await tx.execute(sql`DELETE FROM notification_deliveries
      WHERE user_id=${userId} AND device_id=${deviceId}
        ${key || !settings.enabled ? sql`` : sql`AND NOT (kind=ANY(${events}))`}`);
  return NextResponse.json({device:publicDevice(userId,device)});
});

export const DELETE = personalDevice(async ({id,tx}, deviceId) => {
  const [deleted] = await tx.execute(sql`DELETE FROM notification_settings
      WHERE user_id = ${id} AND id = ${deviceId} AND provider='bark' RETURNING id`);
  return deleted ? NextResponse.json({ removed: true }) : deviceNotFound();
});
