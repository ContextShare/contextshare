import { sql } from 'drizzle-orm';
import { createId } from './auth';
import { db } from './db';
import { events } from './schema';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function guardProviderRevision(tx: Tx, revision?: number) {
  if (revision === undefined) return;
  const [current] = await tx.execute(sql`SELECT FROM oidc_provider_settings
    WHERE id=1 AND revision=${revision} FOR SHARE`);
  if (!current) throw new Error('Cannot complete sign-in because the provider changed. Sign in again.');
}

export async function revokeDeniedMembership(tx: Tx, issuer: string, subject: string) {
  const [user] = await tx.execute<{ id: string }>(sql`
    UPDATE users SET groups_json='[]'::jsonb, is_admin=false
    WHERE oidc_issuer=${issuer} AND oidc_sub=${subject} RETURNING id`);
  if (!user) return;
  await tx.execute(sql`DELETE FROM web_sessions WHERE user_id=${user.id}`);
  await tx.execute(sql`DELETE FROM user_recovery_tokens WHERE user_id=${user.id}`);
  await tx.insert(events).values({
    id:createId('evt'), action:'auth.membership_denied', actor:'oidc',
    detailsJson:{user_id:user.id},
  });
}
