import crypto from 'crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { NextResponse } from 'next/server';
import { db } from './db';
import { users, webSessions } from './schema';
import { randomUrlToken, safeEqual } from './oidc';
import { browserLabel, HOUR_MS, rememberHours } from './browser-retention';

/**
 * Browser login sessions for OIDC users. The session cookie holds a random
 * 256-bit value; the database stores only its SHA-256. Each session also has a
 * CSRF token (synchronizer pattern): the browser reads it from a non-HttpOnly
 * cookie and echoes it in the `X-PCP-CSRF` header on state-changing requests,
 * and the server compares it with the hash stored on the session row.
 */

// `__Host-` cookies must be Secure, Path=/ and host-only (no Domain), so they
// cannot be set or shadowed by a sibling subdomain.
export const SESSION_COOKIE = '__Host-pcp_session';
export const CSRF_COOKIE = '__Host-pcp_csrf';
export const OIDC_STATE_COOKIE = '__Host-pcp_oidc';
export const CSRF_HEADER = 'x-pcp-csrf';

export const SESSION_TTL_MS = 12 * HOUR_MS;
export const RECOVERY_TTL_MS = HOUR_MS;
export const OIDC_STATE_TTL_MS = 10 * 60 * 1000;

export function sha256Hex(value: string) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export interface WebSessionUser {
  userId: string;
  sub: string;
  displayName: string;
  email: string | null;
  pictureUrl: string | null;
  isAdmin: boolean;
  groups: string[];
}

type SessionOptions = {
  method?: 'oidc' | 'recovery';
  rememberHours?: number;
  authenticatedAt?: Date;
  userAgent?: string | null;
};
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Create a fresh login. Recovery can join a one-use redemption transaction. */
export async function createWebSession(userId: string, now = new Date(), options: SessionOptions = {}, tx?: Tx) {
  const sessionValue = randomUrlToken(32);
  const csrfValue = randomUrlToken(32);
  const method = options.method ?? 'oidc';
  const hours = method === 'oidc' ? rememberHours(options.rememberHours) : 0;
  const createdAt = method === 'oidc' && options.authenticatedAt && options.authenticatedAt < now
    ? options.authenticatedAt : now;
  const lifetime = method === 'recovery' ? RECOVERY_TTL_MS : hours ? hours * HOUR_MS : SESSION_TTL_MS;
  const expiresAt = new Date(now.getTime() + lifetime);
  await (tx ?? db).insert(webSessions).values({
    idHash: sha256Hex(sessionValue),
    userId,
    authMethod: method,
    rememberHours: hours,
    deviceLabel: browserLabel(options.userAgent),
    csrfHash: sha256Hex(csrfValue),
    createdAt,
    expiresAt,
    lastSeenAt: now,
  });
  // Opportunistic cleanup keeps the table small without a scheduler.
  if (!tx) await db.delete(webSessions).where(lt(webSessions.expiresAt, now));
  return { sessionValue, csrfValue, expiresAt, maxAge: Math.floor(lifetime / 1000) };
}

export async function destroyWebSession(sessionValue: string | undefined) {
  if (!sessionValue) return;
  await db.delete(webSessions).where(eq(webSessions.idHash, sha256Hex(sessionValue)));
}

export type WebSessionLookup =
  | { found: true; user: WebSessionUser; csrfHash: string; expiresAt: Date; createdAt: Date;
      method: 'oidc' | 'recovery'; rememberHours: number; deviceId: string }
  | { found: false };

export async function lookupWebSession(sessionValue: string, now = new Date()): Promise<WebSessionLookup> {
  const [row] = await db
    .select({
      csrfHash: webSessions.csrfHash,
      expiresAt: webSessions.expiresAt,
      method: webSessions.authMethod,
      createdAt: webSessions.createdAt,
      rememberHours: webSessions.rememberHours,
      deviceId: webSessions.deviceId,
      userId: users.id,
      sub: users.oidcSub,
      displayName: users.displayName,
      pictureUrl: users.pictureUrl,
      email: users.email,
      isAdmin: users.isAdmin,
      groups: users.groupsJson,
    })
    .from(webSessions)
    .innerJoin(users, eq(users.id, webSessions.userId))
    .where(and(eq(webSessions.idHash, sha256Hex(sessionValue)), gt(webSessions.expiresAt, now)))
    .limit(1);

  if (!row) return { found: false };
  return {
    found: true,
    csrfHash: row.csrfHash,
    expiresAt: row.expiresAt,
    method: row.method,
    createdAt: row.createdAt,
    rememberHours: row.rememberHours,
    deviceId: row.deviceId,
    user: {
      userId: row.userId,
      sub: row.sub,
      displayName: row.displayName,
      pictureUrl: row.pictureUrl,
      email: row.email,
      isAdmin: row.isAdmin,
      groups: Array.isArray(row.groups) ? (row.groups as string[]) : [],
    },
  };
}

export function csrfMatches(headerValue: string | null, csrfHash: string) {
  if (!headerValue) return false;
  return safeEqual(sha256Hex(headerValue), csrfHash);
}

const baseCookie = { secure: true, sameSite: 'lax' as const, path: '/' };

export function setSessionCookies(response: NextResponse, sessionValue: string, csrfValue: string, maxAge = SESSION_TTL_MS / 1000) {
  response.cookies.set(SESSION_COOKIE, sessionValue, { ...baseCookie, httpOnly: true, maxAge });
  // Readable by same-origin scripts so they can echo it; useless cross-site.
  response.cookies.set(CSRF_COOKIE, csrfValue, { ...baseCookie, httpOnly: false, maxAge });
}

export function clearSessionCookies(response: NextResponse) {
  response.cookies.set(SESSION_COOKIE, '', { ...baseCookie, httpOnly: true, maxAge: 0 });
  response.cookies.set(CSRF_COOKIE, '', { ...baseCookie, httpOnly: false, maxAge: 0 });
}

export function setOidcStateCookie(response: NextResponse, value: string) {
  response.cookies.set(OIDC_STATE_COOKIE, value, { ...baseCookie, httpOnly: true, maxAge: Math.floor(OIDC_STATE_TTL_MS / 1000) });
}

export function clearOidcStateCookie(response: NextResponse) {
  response.cookies.set(OIDC_STATE_COOKIE, '', { ...baseCookie, httpOnly: true, maxAge: 0 });
}

export { sanitizeReturnTo } from './return-to';
