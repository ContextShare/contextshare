import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { createId } from './auth';
import { db } from './db';
import { decideGroups, safeEqual } from './oidc';
import type { OidcConfig } from './oidc-config';
import { guardProviderRevision } from './oidc-membership';
import { events } from './schema';
import { createWebSession, sha256Hex } from './web-session';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const DAYS = z.union([z.literal(1), z.literal(7), z.literal(14), z.literal(30)]);
export const recoveryChange = z.discriminatedUnion('action', [
  z.object({ action: z.literal('generate'), revision: z.string().uuid().nullable(),
    days: DAYS, contribution: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  z.object({ action: z.literal('revoke'), revision: z.string().uuid() }).strict(),
]);
type Change = z.infer<typeof recoveryChange>;

type Account = { id: string; oidc_issuer: string; oidc_sub: string; is_admin: boolean; groups_json: unknown };

/** Require the local policy and the latest verified snapshot to agree, even
 * when the IdP is offline. A credential may never switch accounts or roles. */
async function account(tx: Tx, config: OidcConfig, userId: string, write: boolean) {
  const [row] = await tx.execute<Account>(sql`SELECT id, oidc_issuer, oidc_sub, is_admin, groups_json
    FROM users WHERE id=${userId} ${write ? sql`FOR UPDATE` : sql`FOR SHARE`}`);
  if (!row || row.oidc_issuer !== config.issuer || !Array.isArray(row.groups_json)) return;
  const decision = decideGroups(config, row.groups_json);
  if (decision.allowed && decision.isAdmin === row.is_admin) return row;
}

function credentialHash(user: Account, config: OidcConfig, token: string) {
  return sha256Hex(JSON.stringify(['recovery-v1', user.id, user.oidc_issuer, user.oidc_sub, user.is_admin,
    config.requiredGroup, config.adminGroup, config.clientId, config.appOrigin, token]));
}

export function manageRecovery(config: OidcConfig, userId: string, browser: string, change?: Change) {
  return db.transaction(async tx => {
    await guardProviderRevision(tx, config.providerRevision);
    // Serialize with redemption, role changes and revocation. A successful
    // authentication outside this transaction is insufficient for issuance.
    const user = await account(tx, config, userId, !!change);
    if (!user) return { denied: true } as const;
    const [session] = await tx.execute<{ fresh: boolean }>(sql`
      SELECT created_at > clock_timestamp() - interval '10 minutes' AS fresh
      FROM web_sessions WHERE user_id=${userId} AND id_hash=${sha256Hex(browser)}
      AND auth_method='oidc' AND created_at<=clock_timestamp() AND expires_at>clock_timestamp()
      FOR SHARE`);
    if (!session || (change && !session.fresh)) return { denied: true } as const;
    const [current] = await tx.execute<{ revision: string; expires_at: string }>(sql`
      SELECT revision,expires_at FROM user_recovery_tokens
      WHERE user_id=${userId} AND expires_at>clock_timestamp()`);
    const active = current ?? null;
    if (!change) return { active, can_manage: session.fresh };
    if ((active?.revision ?? null) !== change.revision) return { conflict: true } as const;

    // Also retire an expired token before issuing its replacement.
    await tx.execute(sql`DELETE FROM user_recovery_tokens WHERE user_id=${userId}`);
    if (change.action === 'revoke') {
      await tx.insert(events).values({ id: createId('evt'), action: 'auth.recovery_revoked',
        actor: `human:${userId}`, detailsJson: { user_id: userId } });
      return { active: null, can_manage: true };
    }

    // The contribution already combines local Web Crypto randomness with
    // interaction samples. Fresh server randomness protects even a weak client.
    const revision = randomUUID();
    const secret = createHmac('sha256', randomBytes(32))
      .update(Buffer.from(change.contribution, 'hex')).digest('base64url');
    const token = `csr1_${revision}_${secret}`;
    const [created] = await tx.execute<{ revision: string; expires_at: string }>(sql`
      INSERT INTO user_recovery_tokens(user_id,revision,token_hash,created_at,expires_at)
      VALUES(${userId},${revision},${credentialHash(user,config,token)},statement_timestamp(),
        statement_timestamp() + ${change.days * 24} * interval '1 hour')
      RETURNING revision,expires_at`);
    await tx.insert(events).values({ id: createId('evt'), action: 'auth.recovery_generated',
      actor: `human:${userId}`, detailsJson: { user_id: userId, days: change.days, replaced: !!active } });
    return { active: created, can_manage: true, token };
  });
}

const tokenFormat = /^csr1_([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})_[A-Za-z0-9_-]{43}$/;

/** Login never uses a caller-provided account ID, group, role or return URL.
 * Unknown selectors create no attempt rows. Each live selector has its own
 * bounded retry window, shared by all replicas and independent of proxy IPs. */
export async function redeemRecovery(config: OidcConfig, token: string, userAgent: string | null) {
  const revision = tokenFormat.exec(token)?.[1];
  if (!revision) return;
  return db.transaction(async tx => {
    await guardProviderRevision(tx, config.providerRevision);
    const [target] = await tx.execute<{user_id: string}>(sql`
      SELECT user_id FROM user_recovery_tokens WHERE revision=${revision}`);
    if (!target) return;
    const user = await account(tx, config, target.user_id, true);
    if (!user) return;
    const [row] = await tx.execute<{token_hash: string}>(sql`SELECT token_hash FROM user_recovery_tokens
      WHERE user_id=${user.id} AND revision=${revision} AND expires_at>clock_timestamp()
      AND (failures<8 OR failed_since<=clock_timestamp()-interval '15 minutes') FOR UPDATE`);
    if (!row) return;
    if (!safeEqual(row.token_hash, credentialHash(user, config, token))) {
      await tx.execute(sql`UPDATE user_recovery_tokens SET
        failures=CASE WHEN failed_since>statement_timestamp()-interval '15 minutes' THEN failures+1 ELSE 1 END,
        failed_since=CASE WHEN failed_since>statement_timestamp()-interval '15 minutes' THEN failed_since ELSE statement_timestamp() END
        WHERE user_id=${user.id} AND revision=${revision}`);
      return;
    }
    const [spent] = await tx.execute(sql`DELETE FROM user_recovery_tokens WHERE user_id=${user.id}
      AND revision=${revision} AND expires_at>clock_timestamp() RETURNING user_id`);
    if (!spent) return;
    const session = await createWebSession(user.id, new Date(), { method: 'recovery', userAgent }, tx);
    await tx.insert(events).values({ id: createId('evt'), action: 'auth.login', actor: 'human',
      detailsJson: { user_id: user.id, is_admin: user.is_admin, method: 'recovery' } });
    return session;
  });
}
