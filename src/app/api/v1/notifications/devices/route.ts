import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { encryptBarkKey } from '@/lib/bark';
import { invalidDevice, readDeviceSettings } from '@/lib/notification-devices';
import { personal } from '@/lib/notifications/access';
import type { BarkDevice } from '@/lib/notification-types';

export const dynamic = 'force-dynamic';

export function GET(request: NextRequest) {
  return personal(request, async ({id,tx}) => {
    const devices = await tx.execute<BarkDevice>(sql`SELECT id, nickname, subscriptions
      FROM notification_settings WHERE user_id = ${id} AND provider='bark' ORDER BY lower(nickname), id`);
    return NextResponse.json({ devices }, { headers: { 'Cache-Control': 'private, no-store' } });
  });
}

export function POST(request: NextRequest) {
  return personal(request, async ({id:userId,tx,body}) => {
    const settings = readDeviceSettings(body, true);
    if (!settings?.device_key) return invalidDevice();
    const [device] = await tx.execute<BarkDevice>(sql`INSERT INTO notification_settings
      (user_id, id, nickname, bark_key, subscriptions)
      VALUES (${userId}, ${randomUUID()}, ${settings.nickname}, ${encryptBarkKey(settings.device_key, userId)}, ${settings.subscriptionsSql})
      RETURNING id, nickname, subscriptions`);
    return NextResponse.json({ device }, { status: 201 });
  });
}
