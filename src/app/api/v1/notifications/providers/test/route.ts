import { randomInt } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { failure, invalid, personal } from '@/lib/notifications/access';
import { accountAddress, decryptConnection, matchesProof, proof, smtpHosts } from '@/lib/notifications/smtp-config';
import { sendSmtp, smtpDetail } from '@/lib/notifications/smtp';

const schema = z.object({provider:z.literal('smtp')}).strict();

export function POST(request:NextRequest) {
  return personal(request,async ({id,tx,body,email}) => {
    if (!schema.safeParse(body).success) return invalid();
    const address = accountAddress(email);
    if (!address) return failure('ACCOUNT_EMAIL_REQUIRED','Your account needs an email address.',409);
    const [row] = await tx.execute<{smtp_connection:string;verified_for:string|null}>(sql`
      SELECT smtp_connection,verified_for FROM notification_settings WHERE user_id=${id} AND provider='smtp' FOR UPDATE`);
    const config = row && decryptConnection(id,row.smtp_connection);
    if (!config || !smtpHosts().includes(config.host)) {
      return failure('SMTP_REQUIRED','Save a supported SMTP connection first.',409);
    }
    const [allowed] = await tx.execute(sql`INSERT INTO notification_smtp_rate(user_id,last_test_at)
      VALUES(${id},clock_timestamp()) ON CONFLICT(user_id) DO UPDATE SET last_test_at=clock_timestamp()
        WHERE notification_smtp_rate.last_test_at < clock_timestamp()-interval '60 seconds' RETURNING user_id`);
    if (!allowed) return failure('SMTP_RATE_LIMITED','Wait a minute before requesting another email.',429);
    const verify = !matchesProof(row.verified_for,proof(id,row.smtp_connection,address));
    return async () => {
      const code = verify ? randomInt(1_000_000).toString().padStart(6,'0') : '';
      const title = verify ? 'Verify PCP email notifications' : 'PCP test notification';
      const text = verify
        ? 'Your PCP notification verification code is ' + code + '. It expires in 10 minutes.'
        : 'This is a test of your PCP email notifications.';
      const result = await sendSmtp(config,address,title,text);
      const sent = result === 'sent';
      const detail = smtpDetail[result];
      const current = await db.transaction(async next => {
        // A removed or rotated connection cannot claim an earlier challenge.
        const [same] = await next.execute(sql`SELECT id FROM users
          WHERE id=${id} AND email=${address} FOR SHARE`);
        if (!same) return false;
        const [entry] = await next.execute(sql`UPDATE notification_settings SET last_test_at=clock_timestamp()
          ${verify && sent ? sql`,challenge_hash=${proof(id,row.smtp_connection,address,code)},
            challenge_expires=clock_timestamp()+interval '10 minutes',challenge_attempts=0` : sql``}
          WHERE user_id=${id} AND provider='smtp' AND smtp_connection=${row.smtp_connection} RETURNING id`);
        if (!entry) return false;
        await next.execute(sql`INSERT INTO notification_history
          (user_id,kind,object_id,status,title,body,detail,attempt,device_id,device_nickname,provider,event_id,event_at)
          VALUES(${id},'notification.test','test',${sent ? 'sent' : 'failed'},${title},
            ${verify ? 'Email verification request.' : 'SMTP test message.'},${detail},1,
            'smtp','SMTP','smtp',nextval('notification_event_id_seq'),clock_timestamp())`);
        return true;
      });
      if (!current) return failure('SMTP_CHANGED','Email settings changed. Request a new test.',409);
      if (!sent) return failure('SMTP_TEST_FAILED',detail,502);
      return NextResponse.json({ok:true,verification_required:verify});
    };
  });
}
