import { activeAccount } from '@/lib/oidc-access';
import { sql } from 'drizzle-orm';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { boundedText } from '../bounded-body';
import { db } from '../db';
import { notificationEvents } from '../notification-types';
import type { LifecycleTx } from '../session-writer-lock';
import { authenticateUi, requireAdmin } from '../ui-auth';
import { csrfMatches, CSRF_HEADER, SESSION_COOKIE, sha256Hex } from '../web-session';

const supported = new Set<string>(notificationEvents.map(([id]) => id));
export const subscriptions = z.array(z.string().refine(id => supported.has(id))).max(supported.size);
export const nickname = z.string().trim().min(1).max(60).regex(/^[^\x00-\x1f\x7f]+$/);
export const selected = (values: string[]) =>
  sql`ARRAY[${sql.join([...new Set(values)].map(value => sql`${value}`), sql`, `)}]::text[]`;
export const effective = (id:string, follow:boolean, events:string[]) => follow
  ? sql`COALESCE((SELECT subscriptions FROM notification_defaults WHERE user_id=${id}),'{}'::text[])`
  : selected(events);
export const failure = (code: string, error: string, status = 400) =>
  NextResponse.json({code, error: 'Notification request failed in account settings. ' + error}, {status, headers:{'Cache-Control':'private, no-store'}});
export const invalid = () => failure('INVALID_NOTIFICATION_REQUEST','The request has invalid fields or values. Review your entries and try again.');
export const success = () => NextResponse.json({ok:true});
export const validCursor = (value: string) => /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= BigInt('9223372036854775807');

export type NotificationAccount = {id:string; tx:LifecycleTx; body:unknown};
type Action<T = NextRequest> = (account: NotificationAccount, input: T) => Promise<NextResponse | (() => Promise<NextResponse>)>;

export const personal = (handle: Action) => (request: NextRequest) => authorized(request, handle, false);
export const administrator = (handle: Action) => (request: NextRequest) => authorized(request, handle, true);

export function personalDevice(handle: Action<string>) {
  return (request: NextRequest, { params }: { params: { id: string } }) =>
    authorized(request, account => handle(account, params.id), false);
}

export function personalJson<S extends z.ZodTypeAny>(schema: S, handle: Action<z.output<S>>) {
  return personal(async account => {
    const parsed = schema.safeParse(account.body);
    return parsed.success ? handle(account, parsed.data) : invalid();
  });
}

// Parse bounded input before taking locks. Recheck the exact browser session,
// account and anti-forgery token inside the same transaction as every change.
// An explicitly requested provider test runs only after that transaction commits.
async function authorized(request: NextRequest, handle: Action, admin: boolean) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return failure(auth.code,auth.code === 'CSRF_REJECTED' ? 'The request no longer matches your browser session. Reload the page.' : 'Sign in again to manage notifications.',auth.status);
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    if (admin && (requireAdmin(auth.actor,'Unable to manage the SMTP sender') || auth.method === 'recovery')) {
      return failure('FORBIDDEN','SMTP settings require an administrator sign-in.',403);
    }
    if (!admin && (auth.actor.kind !== 'user' || !cookie)) return failure('ACCOUNT_REQUIRED','Use your personal PCP account.',403);
    const write = request.method !== 'GET';
    let body: unknown = null;
    if (write) {
      try {
        const raw = await boundedText(request,16 * 1024);
        if (raw) body = JSON.parse(raw);
      } catch { return invalid(); }
    }
    const id = auth.userId;
    const result = await db.transaction(async tx => {
      if (admin && auth.actor.kind === 'break_glass') return handle({id,body,tx}, request);
      // Serialize a user's default and subscriber changes, including the first
      // save when there is no notification_defaults row to lock yet.
      const account = await activeAccount(tx,id,sha256Hex(cookie ?? ''),write ? 'notifications' : 'share');
      if (!account) return failure('SESSION_EXPIRED','Sign in again to manage notifications.',401);
      if (!account.allowed) return failure('GROUP_REQUIRED','This account no longer has access.',403);
      if (admin && !account.admin) return failure('FORBIDDEN','Administrator access changed.',403);
      if (write && !csrfMatches(request.headers.get(CSRF_HEADER),account.csrf_hash)) {
        return failure('CSRF_REJECTED','The request no longer matches your browser session. Reload the page and try again.',403);
      }
      return handle({id,body,tx}, request);
    });
    const reply = typeof result === 'function' ? await result() : result;
    reply.headers.set('Cache-Control','private, no-store');
    return reply;
  } catch {
    // Never include SQL parameters, SMTP errors or user input in diagnostics.
    return failure('NOTIFICATION_UNAVAILABLE','The server could not complete the operation. Try again shortly.',503);
  }
}
