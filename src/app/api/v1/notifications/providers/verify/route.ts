import { sql } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { failure, invalid, personal, success } from '@/lib/notifications/access';
import { accountAddress, matchesProof, proof } from '@/lib/notifications/smtp-config';
import { challenge, emailId, readSender } from '@/lib/notifications/subscribers';

const schema = z.object({id:emailId,code:z.string().regex(/^\d{6}$/)}).strict();

export function POST(request:NextRequest) {
  return personal(request,async ({id,tx,body}) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) return invalid();
    const {id:subscriber,code} = parsed.data;
    const {encrypted,usable} = await readSender(tx);
    const [row] = await tx.execute<{email_target:string;challenge_hash:string}>(sql`
      SELECT email_target,challenge_hash FROM notification_settings
      WHERE user_id=${id} AND id=${subscriber} AND provider='smtp' AND challenge_hash IS NOT NULL
        AND challenge_expires>clock_timestamp() AND challenge_attempts<5 FOR UPDATE`);
    const address = accountAddress(row?.email_target ?? null);
    const expired = () => failure('SMTP_INVALID_CODE','The verification code is incorrect or expired.',400);
    if (!row || !address || !encrypted || !usable) return expired();
    if (!matchesProof(row.challenge_hash,challenge(id,subscriber,encrypted,address,code))) {
      await tx.execute(sql`UPDATE notification_settings SET challenge_attempts=challenge_attempts+1
        WHERE user_id=${id} AND id=${subscriber} AND provider='smtp'`);
      return expired();
    }
    const [confirmed] = await tx.execute(sql`UPDATE notification_settings
      SET verified_for=${proof(id,subscriber,address)},smtp_connection=NULL,challenge_hash=NULL,challenge_expires=NULL,
        challenge_attempts=0 WHERE user_id=${id} AND id=${subscriber} AND provider='smtp'
        AND challenge_expires>clock_timestamp() RETURNING id`);
    return confirmed ? success() : expired();
  });
}
