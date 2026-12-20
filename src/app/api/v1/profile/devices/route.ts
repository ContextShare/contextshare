import { and, desc, eq, or, sql } from 'drizzle-orm';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createId } from '@/lib/auth';
import { boundedText } from '@/lib/bounded-body';
import { ABSOLUTE_TTL_MS, HOUR_MS, rememberHours } from '@/lib/browser-retention';
import { db } from '@/lib/db';
import { events, webSessions } from '@/lib/schema';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { CSRF_HEADER, SESSION_COOKIE, csrfMatches, setSessionCookies, sha256Hex } from '@/lib/web-session';

export const dynamic = 'force-dynamic';
const operations = z.discriminatedUnion('action', [
  z.object({ action: z.literal('renew'), current_device_id: z.string().uuid() }).strict(),
  z.object({ action: z.literal('revoke'), current_device_id: z.string().uuid(), device_id: z.string().uuid() }).strict(),
]);

const headers = { 'Cache-Control': 'private, no-store' };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });
const expired = () => reply({ error: 'Sign in again to manage devices. Your browser session changed or expired.' }, 401);
const denied = () => reply({ error: 'Device settings require an OIDC sign-in. This login cannot manage other sessions.' }, 403);

async function devices(request: NextRequest) {
  const auth = await authenticateUi(request);
  if ('error' in auth) {
    const failed = authErrorResponse(auth);
    failed.headers.set('Cache-Control', headers['Cache-Control']);
    return failed;
  }
  const cookie = request.cookies.get(SESSION_COOKIE)?.value;
  if (auth.actor.kind !== 'user' || !cookie) return denied();
  const owner = auth.actor.userId;
  const hash = sha256Hex(cookie);
  const csrf = request.headers.get(CSRF_HEADER);
  const input = request.method === 'GET' ? null
    : operations.safeParse(await boundedText(request, 512).then(JSON.parse).catch(() => null));
  if (input && !input.success) return reply({ error: 'The device request failed because its action or identifier is invalid.' }, 400);
  const op = input?.data;

  try {
    return await db.transaction(async tx => {
      // Lock in stable order even if two browsers revoke each other. A device
      // UUID is a display handle, never an alternative to the cookie and CSRF.
      const target = op?.action === 'revoke' ? eq(webSessions.deviceId, op.device_id) : undefined;
      const query = tx.select().from(webSessions).where(and(eq(webSessions.userId, owner),
        or(eq(webSessions.idHash, hash), target))).orderBy(webSessions.deviceId);
      const locked = await (op ? query.for('update') : query.for('share'));
      const current = locked.find(row => row.idHash === hash);
      if (!current || current.expiresAt.getTime() <= Date.now()) return expired();
      if (current.authMethod !== 'oidc') return denied();

      if (!op) {
        const list = await tx.select({
          device_id: webSessions.deviceId, label: webSessions.deviceLabel, method: webSessions.authMethod,
          remember_hours: webSessions.rememberHours, signed_in_at: webSessions.createdAt,
          expires_at: webSessions.expiresAt, renewed_at: webSessions.lastSeenAt,
        }).from(webSessions).where(and(eq(webSessions.userId, owner), sql`${webSessions.expiresAt}>clock_timestamp()`))
          .orderBy(desc(webSessions.createdAt));
        if (!list.some(item => item.device_id === current.deviceId)) return expired();
        return reply({ user_id: owner, current_device_id: current.deviceId, devices: list.map(item => ({
          ...item, reauthenticate_at: item.remember_hours
            ? new Date(item.signed_in_at.getTime() + ABSOLUTE_TTL_MS) : item.expires_at,
        })) });
      }
      if (op.current_device_id !== current.deviceId) return expired();
      if (!csrf || !csrfMatches(csrf, current.csrfHash)) return denied();
      if (op.action === 'revoke') {
        const other = locked.find(row => row.deviceId === op.device_id && row.deviceId !== current.deviceId);
        if (!other || other.expiresAt.getTime() <= Date.now()) {
          return reply({ error: 'Could not revoke that device. The selected other session is no longer active.' }, 404);
        }
        await tx.delete(webSessions).where(and(eq(webSessions.userId, owner), eq(webSessions.deviceId, other.deviceId)));
        await tx.insert(events).values({ id: createId('evt'), action: 'auth.device_revoked', actor: `human:${owner}`,
          detailsJson: { device_id: other.deviceId } });
        return reply({ revoked: other.deviceId });
      }

      // Ordinary API reads, background polling, and fixed sessions never renew.
      // Apply the absolute cutoff relative to the original sign-in even after
      // concurrent requests and across daylight saving time changes.
      const hours = rememberHours(current.rememberHours);
      if (!hours) return reply({ error: 'This session has a fixed expiry. Sign in again to remember this browser.' }, 409);
      const now = Date.now();
      const expiresAt = new Date(Math.min(current.createdAt.getTime() + ABSOLUTE_TTL_MS, now + hours * HOUR_MS));
      const [saved] = await tx.update(webSessions).set({ lastSeenAt: new Date(now), expiresAt })
        .where(and(eq(webSessions.idHash, hash), eq(webSessions.userId, owner),
          sql`${webSessions.expiresAt}>clock_timestamp()`))
        .returning({ device_id: webSessions.deviceId, session_expires_at: webSessions.expiresAt });
      if (!saved) return expired();
      const serverTime = new Date();
      const maxAge = Math.floor((saved.session_expires_at.getTime() - serverTime.getTime()) / 1000);
      if (maxAge <= 0) return expired();
      const response = reply({ ...saved, user_id: owner, server_time: serverTime });
      setSessionCookies(response, cookie, csrf, maxAge);
      return response;
    });
  } catch {
    return reply({ error: 'Device settings are unavailable because the session database could not complete the request.' }, 503);
  }
}

export const GET = devices;
export const POST = devices;
