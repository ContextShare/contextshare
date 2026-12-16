import { sql } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { failure, invalid, personal, success } from '@/lib/notifications/access';
import { accountAddress, matchesProof, proof } from '@/lib/notifications/smtp-config';

const schema = z.object({code:z.string().regex(/^\d{6}$/)}).strict();

export function POST(request:NextRequest) {
  return personal(request,async ({id,tx,body,email}) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) return invalid();
    const address = accountAddress(email);
    const [row] = await tx.execute<{smtp_connection:string;challenge_hash:string}>(sql`
      SELECT smtp_connection,challenge_hash FROM notification_settings
      WHERE user_id=${id} AND provider='smtp' AND challenge_hash IS NOT NULL
        AND challenge_expires>clock_timestamp() AND challenge_attempts<5 FOR UPDATE`);
    const expired = () => failure('SMTP_INVALID_CODE','The verification code is incorrect or expired.',400);
    if (!row || !address) return expired();
    if (!matchesProof(row.challenge_hash,proof(id,row.smtp_connection,address,parsed.data.code))) {
      await tx.execute(sql`UPDATE notification_settings SET challenge_attempts=challenge_attempts+1
        WHERE user_id=${id} AND provider='smtp'`);
      return expired();
    }
    const [verified] = await tx.execute(sql`UPDATE notification_settings
      SET verified_for=${proof(id,row.smtp_connection,address)},challenge_hash=NULL,challenge_expires=NULL,
        challenge_attempts=0 WHERE user_id=${id} AND provider='smtp'
        AND challenge_expires>clock_timestamp() RETURNING id`);
    return verified ? success() : expired();
  });
}
