import { sql } from 'drizzle-orm';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { boundedText } from '../bounded-body';
import { db } from '../db';
import { notificationEvents } from '../notification-types';
import type { LifecycleTx } from '../session-writer-lock';
import { authenticateUi } from '../ui-auth';
import { csrfMatches, CSRF_HEADER, SESSION_COOKIE, sha256Hex } from '../web-session';

const supported = new Set<string>(notificationEvents.map(([id]) => id));
export const subscriptions = z.array(z.string().refine(id => supported.has(id))).max(supported.size);
export const selected = (values: string[]) =>
  sql`ARRAY[${sql.join([...new Set(values)].map(value => sql`${value}`), sql`, `)}]::text[]`;
export const failure = (code: string, error: string, status = 400) =>
  NextResponse.json({code, error: 'Notification request failed in account settings. ' + error}, {status, headers:{'Cache-Control':'private, no-store'}});
export const invalid = () => failure('INVALID_NOTIFICATION_REQUEST','The request has invalid fields or values. Review your entries and try again.');
export const success = () => NextResponse.json({ok:true});
export const validCursor = (value: string) => /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= BigInt('9223372036854775807');

export type NotificationAccount = {id:string; email:string|null; tx:LifecycleTx; body:unknown};
type Action = (account:NotificationAccount) => Promise<NextResponse | (() => Promise<NextResponse>)>;

// Parse bounded input before taking locks. Recheck the exact browser session,
// account and anti-forgery token inside the same transaction as every change.
// An explicitly requested provider test runs only after that transaction commits.
export async function personal(request: NextRequest, handle: Action) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return failure(auth.code,auth.code === 'CSRF_REJECTED' ? 'The request no longer matches your browser session. Reload the page.' : 'Sign in again to manage notifications.',auth.status);
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    if (auth.actor.kind !== 'user' || !cookie) return failure('ACCOUNT_REQUIRED','Use your personal PCP account.',403);
    const write = request.method !== 'GET';
    let body: unknown = null;
    if (write) {
      try {
        const raw = await boundedText(request,16 * 1024);
        if (raw) body = JSON.parse(raw);
      } catch { return invalid(); }
    }
    const id = auth.userId;
    const group = process.env.PCP_OIDC_REQUIRED_GROUP?.trim();
    const result = await db.transaction(async tx => {
      const [account] = await tx.execute<{email:string|null;csrf_hash:string;member:boolean}>(sql`
        WITH held AS MATERIALIZED (
          SELECT w.csrf_hash,w.expires_at,u.email,
            ${group ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::text::jsonb)` : sql`true`} AS member
          FROM users u JOIN web_sessions w ON w.user_id=u.id
          WHERE u.id=${id} AND w.id_hash=${sha256Hex(cookie)} FOR SHARE OF u,w
        ) SELECT * FROM held WHERE expires_at>clock_timestamp()`);
      if (!account) return failure('SESSION_EXPIRED','Sign in again to manage notifications.',401);
      if (!account.member) return failure('GROUP_REQUIRED','This account no longer has access.',403);
      if (write && !csrfMatches(request.headers.get(CSRF_HEADER),account.csrf_hash)) {
        return failure('CSRF_REJECTED','The request no longer matches your browser session. Reload the page and try again.',403);
      }
      return handle({id,email:account.email,body,tx});
    });
    const reply = typeof result === 'function' ? await result() : result;
    reply.headers.set('Cache-Control','private, no-store');
    return reply;
  } catch {
    // Never include SQL parameters, SMTP errors or user input in diagnostics.
    return failure('NOTIFICATION_UNAVAILABLE','The server could not complete the operation. Try again shortly.',503);
  }
}
