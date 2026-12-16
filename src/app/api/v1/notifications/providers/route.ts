import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { failure, invalid, personal, selected, subscriptions, success } from '@/lib/notifications/access';
import {
  accountAddress, allowedConnection, decryptConnection, encryptConnection, matchesProof, proof, smtpHosts,
} from '@/lib/notifications/smtp-config';
import type { NotificationsProviders, NotificationEvent } from '@/lib/notification-types';

export const dynamic = 'force-dynamic';
const update = z.discriminatedUnion('provider',[
  z.object({provider:z.literal('web'),subscriptions}).strict(),
  z.object({provider:z.literal('smtp'),subscriptions,enabled:z.boolean(),connection:allowedConnection.optional()}).strict(),
]);
type ProviderRow = {
  id:string; nickname:string; provider:string; subscriptions:NotificationEvent[];
  smtp_connection:string|null; verified_for:string|null; enabled:boolean;
};

export function GET(request:NextRequest) {
  return personal(request,async ({id,email,tx}) => {
    const rows = await tx.execute<ProviderRow>(sql`SELECT id,nickname,provider,subscriptions,
      smtp_connection,verified_for,enabled FROM notification_settings WHERE user_id=${id} ORDER BY lower(nickname),id`);
    const smtp = rows.find(row => row.provider === 'smtp');
    const address = accountAddress(email);
    const config = smtp?.smtp_connection ? decryptConnection(id,smtp.smtp_connection) : null;
    const hosts = smtpHosts();
    const verified = !!(address && smtp?.smtp_connection && config && hosts.includes(config.host)
      && matchesProof(smtp.verified_for,proof(id,smtp.smtp_connection,address)));
    const result:NotificationsProviders = {
      web:{subscriptions:rows.find(row => row.provider === 'web')?.subscriptions ?? []},
      bark:{devices:rows.filter(row => row.provider === 'bark').map(({id,nickname,subscriptions}) =>
        ({id,nickname,subscriptions}))},
      smtp:{configured:!!smtp, account_email_available:!!address, verified, enabled:verified && !!smtp?.enabled,
        host:config?.host ?? null, port:config?.port ?? null, tls:config?.tls ?? null,
        subscriptions:smtp?.subscriptions ?? []},
      smtp_hosts:hosts,
    };
    return NextResponse.json(result);
  });
}

export function PUT(request:NextRequest) {
  return personal(request,async ({id,email,tx,body}) => {
    const parsed = update.safeParse(body);
    if (!parsed.success) return invalid();
    const value = parsed.data;
    const array = selected(value.subscriptions);
    if (value.provider === 'web') {
      await tx.execute(sql`INSERT INTO notification_settings(user_id,id,nickname,provider,subscriptions)
        VALUES(${id},'web','Web inbox','web',${array})
        ON CONFLICT(user_id,id) DO UPDATE SET subscriptions=excluded.subscriptions
        WHERE notification_settings.provider='web'`);
      return success();
    }
    const unverified = () => failure('SMTP_VERIFICATION_REQUIRED',
      'Save the connection with email delivery off and verify it before enabling.',409);
    if (value.connection) {
      if (value.enabled) return unverified();
      const encrypted = encryptConnection(id,value.connection);
      await tx.execute(sql`INSERT INTO notification_settings(user_id,id,nickname,provider,enabled,subscriptions,smtp_connection)
        VALUES(${id},'smtp','SMTP','smtp',false,${array},${encrypted})
        ON CONFLICT(user_id,id) DO UPDATE SET smtp_connection=excluded.smtp_connection,
          subscriptions=excluded.subscriptions,enabled=false,verified_for=NULL,
          challenge_hash=NULL,challenge_expires=NULL,challenge_attempts=0
        WHERE notification_settings.provider='smtp'`);
    } else {
      const [row] = await tx.execute<ProviderRow>(sql`SELECT smtp_connection,verified_for FROM notification_settings
        WHERE user_id=${id} AND provider='smtp' FOR UPDATE`);
      if (!row?.smtp_connection) return failure('SMTP_REQUIRED','Add an SMTP connection first.',409);
      if (value.enabled) {
        const address = accountAddress(email);
        const config = decryptConnection(id,row.smtp_connection);
        if (!address || !config || !smtpHosts().includes(config.host)
          || !matchesProof(row.verified_for,proof(id,row.smtp_connection,address))) return unverified();
      }
      await tx.execute(sql`UPDATE notification_settings SET enabled=${value.enabled},subscriptions=${array}
        WHERE user_id=${id} AND provider='smtp'`);
    }
    // A new credential, disable or removed subscription drops its pending work.
    await tx.execute(sql`DELETE FROM notification_deliveries WHERE user_id=${id} AND device_id='smtp'
      ${value.enabled ? sql`AND NOT (kind=ANY(${array}))` : sql``}`);
    return success();
  });
}

export function DELETE(request:NextRequest) {
  return personal(request,async ({id,tx}) => {
    const query = request.nextUrl.searchParams;
    if (query.get('provider') !== 'smtp' || [...query].length !== 1) return invalid();
    await tx.execute(sql`DELETE FROM notification_settings WHERE user_id=${id} AND provider='smtp'`);
    return success();
  });
}
