import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { createId } from '@/lib/auth';
import { events } from '@/lib/schema';
import { administrator, invalid, success } from '@/lib/notifications/access';
import { allowedConnection, encryptConnection, smtpHosts } from '@/lib/notifications/smtp-config';
import { readSender, siteSender } from '@/lib/notifications/subscribers';
import type { SmtpSettings } from '@/lib/notification-types';

export const dynamic = 'force-dynamic';

export function GET(request:NextRequest) {
  return administrator(request,async ({tx}) => {
    const {encrypted,config} = await readSender(tx);
    const result:SmtpSettings = {
      configured:!!encrypted, host:config?.host ?? null, port:config?.port ?? null,
      tls:config?.tls ?? null, sender:config?.sender ?? null, smtp_hosts:smtpHosts(),
    };
    return NextResponse.json(result);
  });
}

async function change(request:NextRequest) {
  return administrator(request,async ({id,body,tx}) => {
    let encrypted:string|null = null;
    if (request.method === 'PUT') {
      const parsed = allowedConnection.safeParse(body);
      if (!parsed.success) return invalid();
      encrypted = encryptConnection(siteSender,parsed.data);
    } else if (body !== null) return invalid();
    // Replacing a site's sender must not redirect outstanding deliveries.
    // All account opt-ins and confirmed recipient addresses remain intact.
    await tx.execute(sql`UPDATE notification_smtp_server SET encrypted_config=${encrypted} WHERE id=1`);
    await tx.execute(sql`UPDATE notification_settings SET challenge_hash=NULL,challenge_expires=NULL,
      challenge_attempts=0,last_test_at=NULL WHERE provider='smtp'`);
    await tx.execute(sql`DELETE FROM notification_deliveries d USING notification_settings n
      WHERE n.user_id=d.user_id AND n.id=d.device_id AND n.provider='smtp'`);
    await tx.insert(events).values({id:createId('evt'), action:'site.smtp.updated', actor:'human',
      detailsJson:{by:id, configured:!!encrypted}, createdAt:new Date()});
    return success();
  });
}
export const PUT = change;
export const DELETE = change;
