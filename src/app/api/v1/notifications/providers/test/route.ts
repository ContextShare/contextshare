import { randomInt } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { failure, invalid, personal } from '@/lib/notifications/access';
import { accountAddress } from '@/lib/notifications/smtp-config';
import { challenge, emailId, readSender, verified, type Mailbox } from '@/lib/notifications/subscribers';
import { sendSmtp, smtpDetail } from '@/lib/notifications/smtp';

const schema = z.object({provider:z.literal('smtp'),id:emailId}).strict();

export function POST(request:NextRequest) {
  return personal(request,async ({id,tx,body}) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) return invalid();
    const {config,encrypted,usable} = await readSender(tx);
    if (!encrypted || !config || !usable) {
      return failure('SMTP_REQUIRED','An administrator must configure the SMTP sender first.',409);
    }
    const [row] = await tx.execute<Mailbox & {nickname:string}>(sql`SELECT id,nickname,email_target,
      smtp_connection,verified_for FROM notification_settings
      WHERE user_id=${id} AND id=${parsed.data.id} AND provider='smtp' FOR UPDATE`);
    if (!row) return failure('NOT_FOUND','Email subscriber unavailable.',404);
    const address = accountAddress(row.email_target);
    if (!address) return failure('EMAIL_REQUIRED','Save a valid recipient email address first.',409);
    const [allowed] = await tx.execute(sql`INSERT INTO notification_smtp_rate(user_id,last_test_at)
      VALUES(${id},clock_timestamp()) ON CONFLICT(user_id) DO UPDATE SET last_test_at=clock_timestamp()
        WHERE notification_smtp_rate.last_test_at < clock_timestamp()-interval '60 seconds' RETURNING user_id`);
    if (!allowed) return failure('SMTP_RATE_LIMITED','Wait a minute before requesting another email.',429);
    const verify = !verified(id,row);
    // Record request identity before releasing the transaction. A changed
    // address, profile or sender invalidates even an in-flight request.
    const [start] = await tx.execute<{stamp:string}>(sql`UPDATE notification_settings
      SET last_test_at=clock_timestamp(),challenge_hash=NULL,challenge_expires=NULL,challenge_attempts=0
      WHERE user_id=${id} AND id=${row.id} RETURNING last_test_at::text AS stamp`);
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
        const [same] = await next.execute(sql`SELECT id FROM users WHERE id=${id} FOR SHARE`);
        if (!same) return false;
        await next.execute(sql`INSERT INTO notification_history
          (user_id,kind,object_id,status,title,body,detail,attempt,device_id,device_nickname,provider,event_id,event_at)
          VALUES(${id},'notification.test','test',${sent ? 'sent' : 'failed'},${title},
            ${verify ? 'Email verification request.' : 'SMTP test message.'},${detail},1,
            ${row.id},${row.nickname},'smtp',nextval('notification_event_id_seq'),clock_timestamp())`);
        if ((await readSender(next)).encrypted !== encrypted) return false;
        const [entry] = await next.execute(sql`UPDATE notification_settings SET
          challenge_hash=${verify && sent ? challenge(id,row.id,encrypted,address,code) : null},
          challenge_expires=${verify && sent ? sql`clock_timestamp()+interval '10 minutes'` : sql`NULL`}
          WHERE user_id=${id} AND id=${row.id} AND provider='smtp'
            AND email_target=${address} AND last_test_at=${start.stamp}::timestamptz RETURNING id`);
        return !!entry;
      });
      if (!current) return failure('SMTP_CHANGED','Email settings changed. Request a new test.',409);
      if (!sent) return failure('SMTP_TEST_FAILED',detail,502);
      return NextResponse.json({ok:true,verification_required:verify});
    };
  });
}
