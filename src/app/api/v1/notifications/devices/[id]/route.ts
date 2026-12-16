import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { encryptBarkKey } from '@/lib/bark';
import { deviceNotFound, invalidDevice, readDeviceSettings } from '@/lib/notification-devices';
import { personal } from '@/lib/notifications/access';
import type { BarkDevice } from '@/lib/notification-types';

type Context = { params: { id: string } };

export function PUT(request: NextRequest, { params }: Context) {
  return personal(request, async ({id:userId,body,tx}) => {
    const settings = readDeviceSettings(body, false);
    if (!settings) return invalidDevice();
    const key = settings.device_key;
    const [device] = await tx.execute<BarkDevice>(sql`UPDATE notification_settings
        SET nickname = ${settings.nickname}, subscriptions = ${settings.subscriptionsSql}
          ${key ? sql`, bark_key = ${encryptBarkKey(key, userId)}` : sql``}
        WHERE user_id = ${userId} AND id = ${params.id} AND provider='bark'
        RETURNING id, nickname, subscriptions`);
    if (device) await tx.execute(sql`DELETE FROM notification_deliveries
        WHERE user_id = ${userId} AND device_id = ${params.id}
          ${key ? sql`` : sql`AND NOT (kind = ANY(${settings.subscriptionsSql}))`}`);
    return device ? NextResponse.json({ device }) : deviceNotFound();
  });
}

export function DELETE(request: NextRequest, { params }: Context) {
  return personal(request, async ({id,tx}) => {
    const [deleted] = await tx.execute(sql`DELETE FROM notification_settings
      WHERE user_id = ${id} AND id = ${params.id} AND provider='bark' RETURNING id`);
    return deleted ? NextResponse.json({ removed: true }) : deviceNotFound();
  });
}
