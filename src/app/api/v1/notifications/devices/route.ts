import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { encryptBarkKey } from '@/lib/bark';
import { invalidDevice, publicDevice, readDeviceSettings, type StoredBarkDevice } from '@/lib/notification-devices';
import { effective, personal } from '@/lib/notifications/access';

export const dynamic = 'force-dynamic';

export function GET(request: NextRequest) {
  return personal(request, async ({id,tx}) => {
    const rows = await tx.execute<StoredBarkDevice>(sql`SELECT id,nickname,bark_key,subscriptions,follow_defaults,enabled
      FROM notification_settings WHERE user_id = ${id} AND provider='bark' ORDER BY lower(nickname), id`);
    return NextResponse.json({devices:rows.map(row => publicDevice(id,row))});
  });
}

export function POST(request: NextRequest) {
  return personal(request, async ({id:userId,tx,body}) => {
    const settings = readDeviceSettings(body, true);
    if (!settings?.device_key) return invalidDevice();
    const events = effective(userId,settings.follow_defaults,settings.subscriptions);
    const [device] = await tx.execute<StoredBarkDevice>(sql`INSERT INTO notification_settings
      (user_id,id,nickname,bark_key,subscriptions,follow_defaults,enabled)
      VALUES (${userId},${randomUUID()},${settings.nickname},${encryptBarkKey(settings.device_key,userId)},
        ${events},${settings.follow_defaults},${settings.enabled})
      RETURNING id,nickname,bark_key,subscriptions,follow_defaults,enabled`);
    return NextResponse.json({device:publicDevice(userId,device)}, {status:201});
  });
}
