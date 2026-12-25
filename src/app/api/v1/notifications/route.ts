import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { encryptBarkKey } from '@/lib/bark';
import { failure, invalid, personal, selected, subscriptions } from '@/lib/notifications/access';

export const dynamic = 'force-dynamic';
const schema = z.object({
  device_key: z.string().trim().regex(/^[A-Za-z0-9_-]{8,128}$/).optional(),
  subscriptions,
}).strict();

// Compatibility endpoint for the original single Bark destination.
export function GET(request: NextRequest) {
  return personal(request, async ({id, tx}) => {
    const [row] = await tx.execute<{subscriptions:string[]}>(sql`SELECT subscriptions FROM notification_settings
      WHERE user_id=${id} AND provider='bark' AND id='legacy'`);
    return NextResponse.json({configured:!!row, subscriptions:row?.subscriptions ?? []});
  });
}

export function PUT(request: NextRequest) {
  return personal(request, async ({id, tx, body}) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) return invalid();
    const values = [...new Set(parsed.data.subscriptions)];
    const array = selected(values);
    const key = parsed.data.device_key;
    if (key) {
      await tx.execute(sql`INSERT INTO notification_settings (user_id, bark_key, subscriptions)
        VALUES (${id}, ${encryptBarkKey(key, id)}, ${array})
        ON CONFLICT (user_id, id) DO UPDATE SET bark_key = excluded.bark_key, subscriptions = excluded.subscriptions,
          follow_defaults = false, enabled = true`);
    } else {
      const [row] = await tx.execute(sql`UPDATE notification_settings SET subscriptions=${array},follow_defaults=false,enabled=true
        WHERE user_id=${id} AND provider='bark' AND id='legacy' RETURNING user_id`);
      if (!row) return failure('BARK_REQUIRED','Add your Bark device key first.');
    }
    await tx.execute(sql`DELETE FROM notification_deliveries WHERE user_id=${id} AND device_id='legacy'
      ${key ? sql`` : sql`AND NOT (kind = ANY(${array}))`}`);
    return NextResponse.json({configured:true, subscriptions:values});
  });
}

export function DELETE(request: NextRequest) {
  return personal(request, async ({id,tx}) => {
    await tx.execute(sql`DELETE FROM notification_settings WHERE user_id=${id} AND id='legacy' AND provider='bark'`);
    return NextResponse.json({configured:false, subscriptions:[]});
  });
}
