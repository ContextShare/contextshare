import { eq, lt, or } from 'drizzle-orm';
import { db } from './db';
import { events, oidcLoginStates, users, webSessions } from './schema';
import { createId } from './auth';
import { guardProviderRevision, revokeDeniedMembership } from './oidc-membership';
import type { OidcConfig } from './oidc-config';
import {
  buildAuthorizationRequest,
  decideGroups,
  discover,
  exchangeCode,
  FetchLike,
  OidcError,
  randomUrlToken,
  safeEqual,
  verifyIdToken,
} from './oidc';
import { createWebSession, OIDC_STATE_TTL_MS, sanitizeReturnTo, sha256Hex } from './web-session';
import type { RememberHours } from './browser-retention';

/**
 * Server-side half of the Casdoor login. `startLogin` stores state, nonce and
 * the PKCE verifier under the hash of a random browser-bound value (kept in an
 * HttpOnly cookie). `completeLogin` consumes that row exactly once, exchanges
 * the code, verifies the ID token and enforces the required group before any
 * user row or session is created.
 */

export async function startLogin(config: OidcConfig, returnTo: string | null, fetchImpl: FetchLike = fetch,
    now = new Date(), rememberHours: RememberHours = 0) {
  const discovery = await discover(config, fetchImpl);
  const request = buildAuthorizationRequest(config, discovery);
  const browserValue = randomUrlToken(32);
  await db.transaction(async tx => {
    await guardProviderRevision(tx, config.providerRevision);
    await tx.delete(oidcLoginStates).where(lt(oidcLoginStates.expiresAt, now));
    await tx.insert(oidcLoginStates).values({
      idHash: sha256Hex(browserValue),
      state: request.state,
      nonce: request.nonce,
      codeVerifier: request.codeVerifier,
      returnTo: sanitizeReturnTo(returnTo),
      rememberHours,
      createdAt: now,
      expiresAt: new Date(now.getTime() + OIDC_STATE_TTL_MS),
    });
  });
  return { redirectUrl: request.url, browserValue };
}

export type CompleteLoginResult =
  | { ok: true; userId: string; isAdmin: boolean; returnTo: string; rememberHours: number; authenticatedAt: Date; session: Awaited<ReturnType<typeof createWebSession>> }
  | { ok: false; code: string; reason: string };

export async function completeLogin(
  config: OidcConfig,
  params: { code: string | null; state: string | null; error: string | null },
  browserValue: string | undefined,
  fetchImpl: FetchLike = fetch,
  now = new Date(),
  client: { previous?: string; userAgent?: string | null } = {},
): Promise<CompleteLoginResult> {
  if (!browserValue) return { ok: false, code: 'LOGIN_STATE_MISSING', reason: 'the login request cookie is missing (start sign-in again from /login)' };

  // Single use: delete and read in one statement so a replayed callback fails.
  const [pending] = await db
    .delete(oidcLoginStates)
    .where(eq(oidcLoginStates.idHash, sha256Hex(browserValue)))
    .returning();

  if (!pending) return { ok: false, code: 'LOGIN_STATE_MISSING', reason: 'the login request is unknown or was already used' };
  if (pending.expiresAt.getTime() <= now.getTime()) return { ok: false, code: 'LOGIN_STATE_EXPIRED', reason: 'the login request expired' };
  if (!params.state || !safeEqual(params.state, pending.state)) {
    return { ok: false, code: 'LOGIN_STATE_MISMATCH', reason: 'the state parameter does not match the login request' };
  }
  if (params.error) return { ok: false, code: 'OIDC_PROVIDER_DENIED', reason: 'the identity provider did not authorize the sign-in' };
  if (!params.code) return { ok: false, code: 'OIDC_CODE_MISSING', reason: 'the callback has no authorization code' };

  let identity;
  try {
    const discovery = await discover(config, fetchImpl);
    const idToken = await exchangeCode(config, discovery, params.code, pending.codeVerifier, fetchImpl);
    identity = await verifyIdToken(config, discovery, idToken, pending.nonce, fetchImpl);
  } catch (error) {
    if (error instanceof OidcError) return { ok: false, code: error.code, reason: error.message };
    throw error;
  }

  // Some providers omit auth_time for prompt=login. If supplied, reject an
  // earlier SSO authentication even when the newly issued token is valid.
  if (identity.authTime !== undefined && identity.authTime * 1000 < pending.createdAt.getTime() - 60_000) {
    return { ok: false, code: 'OIDC_ID_TOKEN_INVALID', reason: 'the provider did not perform a fresh sign-in' };
  }
  // Avoid keeping a database lock across discovery and the token exchange.
  // After verification, serialize membership and session writes with policy edits.
  return db.transaction(async (tx): Promise<CompleteLoginResult> => {
    await guardProviderRevision(tx, config.providerRevision);
    const decision = decideGroups(config, identity.groups);
    if (!decision.allowed) {
      await revokeDeniedMembership(tx, config.issuer, identity.sub);
      return { ok: false, code: 'GROUP_REQUIRED', reason: 'your account is not in the group required to use PCP' };
    }

    const groupsSnapshot = identity.groups.slice(0, 200);
    const profile = {
      displayName: identity.displayName,
      email: identity.email,
      pictureUrl: identity.pictureUrl,
      groupsJson: groupsSnapshot,
      isAdmin: decision.isAdmin,
      lastLoginAt: now,
    };
    const [row] = await tx
      .insert(users)
      .values({ id: createId('usr'), oidcIssuer: config.issuer, oidcSub: identity.sub, createdAt: now, ...profile })
      .onConflictDoUpdate({ target: [users.oidcIssuer, users.oidcSub], set: profile })
      .returning({ id: users.id });
    const userId = row.id;

    const authenticatedAt = identity.authTime === undefined ? now : new Date(Math.min(now.getTime(), identity.authTime * 1000));
    // Rotate the old cookie and record the login in the transaction that
    // ends first-run debug mode. An audit failure must roll back all three.
    const previous = client.previous ? eq(webSessions.idHash, sha256Hex(client.previous)) : undefined;
    await tx.delete(webSessions).where(or(previous, lt(webSessions.expiresAt, now)));
    const session = await createWebSession(userId, now, {
      rememberHours: pending.rememberHours, authenticatedAt, userAgent: client.userAgent,
    }, tx);
    await tx.insert(events).values({
      id: createId('evt'), action: 'auth.login', actor: 'human', createdAt: now,
      detailsJson: { user_id: userId, is_admin: decision.isAdmin, method: 'oidc', remember_hours: pending.rememberHours },
    });
    return { ok: true, userId, isAdmin: decision.isAdmin, returnTo: pending.returnTo,
      rememberHours: pending.rememberHours, authenticatedAt, session };
  });
}
