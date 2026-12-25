import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { publicDevice } from '@/lib/notification-devices';
import { effective, failure, invalid, nickname, personal, selected, subscriptions, success } from '@/lib/notifications/access';
import { emailId, emailTarget, readSender, verified, type Mailbox } from '@/lib/notifications/subscribers';
import type { NotificationsProviders, NotificationEvent, NotificationSubscription } from '@/lib/notification-types';

export const dynamic = 'force-dynamic';
const update = z.discriminatedUnion('provider',[
  z.object({provider:z.literal('defaults'),subscriptions}).strict(),
  z.object({provider:z.literal('web'),subscriptions,enabled:z.boolean().default(true),
    follow_defaults:z.boolean().default(false)}).strict(),
  z.object({provider:z.literal('smtp'),id:emailId.optional(),nickname,target:emailTarget,
    subscriptions,enabled:z.boolean(),follow_defaults:z.boolean()}).strict(),
]);
type ProviderRow = Mailbox & NotificationSubscription & {nickname:string; provider:string; bark_key:string|null};
const missing = () => failure('NOT_FOUND','Email subscriber unavailable.',404);

export function GET(request:NextRequest) {
  return personal(request,async ({id,tx}) => {
    const sender = await readSender(tx);
    const [defaults] = await tx.execute<{subscriptions:NotificationEvent[]}>(sql`
      SELECT subscriptions FROM notification_defaults WHERE user_id=${id}`);
    const rows = await tx.execute<ProviderRow>(sql`SELECT id,nickname,provider,subscriptions,
      follow_defaults,enabled,bark_key,email_target,smtp_connection,verified_for
      FROM notification_settings WHERE user_id=${id} ORDER BY lower(nickname),id`);
    const web = rows.find(row => row.provider === 'web');
    const result:NotificationsProviders = {
      defaults:defaults ?? {subscriptions:[]},
      web:{subscriptions:web?.subscriptions ?? defaults?.subscriptions ?? [],
        follow_defaults:web?.follow_defaults ?? true, enabled:web?.enabled ?? true},
      bark:{devices:rows.flatMap(row => row.provider==='bark' && row.bark_key
        ? [publicDevice(id,{...row,bark_key:row.bark_key})] : [])},
      smtp:{configured:sender.usable,subscribers:rows.filter(row => row.provider==='smtp').map(row => {
        const confirmed = verified(id,row);
        return {id:row.id,nickname:row.nickname,target:row.email_target ?? '',subscriptions:row.subscriptions,
          enabled:confirmed && row.enabled,verified:confirmed,follow_defaults:row.follow_defaults};
      })},
    };
    return NextResponse.json(result);
  });
}

export function PUT(request:NextRequest) {
  return personal(request,async ({id,tx,body}) => {
    const parsed = update.safeParse(body);
    if (!parsed.success) return invalid();
    const value = parsed.data;
    if (value.provider === 'defaults') {
      const events = selected(value.subscriptions);
      await tx.execute(sql`INSERT INTO notification_defaults(user_id,subscriptions) VALUES(${id},${events})
        ON CONFLICT(user_id) DO UPDATE SET subscriptions=excluded.subscriptions`);
      await tx.execute(sql`INSERT INTO notification_settings(user_id,id,nickname,provider,subscriptions,follow_defaults)
        VALUES(${id},'web','In-app','web',${events},true) ON CONFLICT(user_id,id) DO NOTHING`);
      await tx.execute(sql`UPDATE notification_settings SET subscriptions=${events}
        WHERE user_id=${id} AND follow_defaults`);
      await tx.execute(sql`DELETE FROM notification_deliveries d USING notification_settings n
        WHERE d.user_id=${id} AND n.user_id=d.user_id AND n.id=d.device_id AND n.follow_defaults
          AND NOT (d.kind=ANY(n.subscriptions))`);
      return success();
    }
    const events = effective(id,value.follow_defaults,value.subscriptions);
    if (value.provider === 'web') {
      await tx.execute(sql`INSERT INTO notification_settings(user_id,id,nickname,provider,subscriptions,follow_defaults,enabled)
        VALUES(${id},'web','In-app','web',${events},${value.follow_defaults},${value.enabled})
        ON CONFLICT(user_id,id) DO UPDATE SET subscriptions=excluded.subscriptions,
          follow_defaults=excluded.follow_defaults,enabled=excluded.enabled WHERE notification_settings.provider='web'`);
      return success();
    }

    const subscriber = value.id ?? 'smtp-' + randomUUID();
    const [row] = await tx.execute<Mailbox>(sql`SELECT id,email_target,smtp_connection,verified_for
      FROM notification_settings WHERE user_id=${id} AND provider='smtp' AND id=${subscriber} FOR UPDATE`);
    if (value.id && !row) return missing();
    const [duplicate] = await tx.execute(sql`SELECT 1 FROM notification_settings
      WHERE user_id=${id} AND provider='smtp' AND id<>${subscriber} AND lower(email_target)=lower(${value.target})`);
    if (duplicate) return failure('DUPLICATE_TARGET','That email address is already registered.',409);
    const changed = row?.email_target !== value.target;
    if (value.enabled && (!row || changed || !verified(id,row))) {
      return failure('SMTP_VERIFICATION_REQUIRED','Verify this email address before enabling delivery.',409);
    }
    if (row) {
      await tx.execute(sql`UPDATE notification_settings SET nickname=${value.nickname},email_target=${value.target},
        enabled=${value.enabled},subscriptions=${events},follow_defaults=${value.follow_defaults}
        ${changed ? sql`,smtp_connection=NULL,verified_for=NULL,challenge_hash=NULL,
          challenge_expires=NULL,challenge_attempts=0,last_test_at=NULL` : sql``}
        WHERE user_id=${id} AND id=${subscriber} AND provider='smtp'`);
      await tx.execute(sql`DELETE FROM notification_deliveries WHERE user_id=${id} AND device_id=${subscriber}
        ${value.enabled ? sql`AND NOT (kind=ANY(${events}))` : sql``}`);
    } else {
      await tx.execute(sql`INSERT INTO notification_settings
        (user_id,id,nickname,provider,enabled,subscriptions,follow_defaults,email_target)
        VALUES(${id},${subscriber},${value.nickname},'smtp',false,${events},${value.follow_defaults},${value.target})`);
    }
    return NextResponse.json({ok:true,id:subscriber});
  });
}

export function DELETE(request:NextRequest) {
  return personal(request,async ({id,tx,body}) => {
    const query = request.nextUrl.searchParams;
    const subscriber = emailId.safeParse(query.get('id'));
    if (body !== null || query.get('provider') !== 'smtp' || [...query].length !== 2 || !subscriber.success) return invalid();
    const [removed] = await tx.execute(sql`DELETE FROM notification_settings
      WHERE user_id=${id} AND id=${subscriber.data} AND provider='smtp' RETURNING id`);
    return removed ? success() : missing();
  });
}
