import { NextResponse, type NextRequest } from 'next/server';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { boundedText } from '@/lib/bounded-body';
import { componentIds } from '@/lib/component-contract';
import { componentAvailable, componentSettings } from '@/lib/component-settings';
import { localizePendingApprovals } from '@features/approval/server';
import { authenticateUi } from '@/lib/ui-auth';
import { csrfMatches, CSRF_HEADER, SESSION_COOKIE, sha256Hex } from '@/lib/web-session';

export const dynamic = 'force-dynamic';

const changeSchema = z.object({ id: z.enum(componentIds), enabled: z.boolean() }).strict();
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const failure = (code: string, status: number) =>
  reply({ code, error: 'Unable to access component preferences.' }, status);

async function handle(request: NextRequest, write: boolean) {
  try {
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    if (!write && !cookie && !request.headers.has('authorization')) return reply(componentSettings());

    const auth = await authenticateUi(request);
    if ('error' in auth) return failure(auth.code, auth.status);
    if (auth.actor.kind !== 'user') {
      return write ? failure('PERSONAL_SIGN_IN_REQUIRED', 403) : reply(componentSettings());
    }
    if (!cookie) return failure('SESSION_EXPIRED', 401);

    const change = write ? changeSchema.safeParse(
      await boundedText(request, 1024).then(raw => JSON.parse(raw)).catch(() => null),
    ) : null;
    if (change && !change.success) return failure('INVALID_COMPONENT_PREFERENCE', 400);
    const patch = change?.data;
    const required = process.env.PCP_OIDC_REQUIRED_GROUP;
    return await db.transaction(async tx => {
      // A session may be revoked while receiving a body or waiting for an
      // earlier edit. Check the clock after acquiring both locks on writes.
      const [owner] = await tx.execute<{ csrf_hash: string; allowed: boolean; component_preferences: unknown }>(sql`
        WITH held AS MATERIALIZED (
          SELECT w.csrf_hash, w.expires_at, u.component_preferences,
            ${required ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([required])}::jsonb)` : sql`true`} AS allowed
          FROM users u JOIN web_sessions w ON w.user_id = u.id
          WHERE u.id = ${auth.userId} AND w.id_hash = ${sha256Hex(cookie)}
          ${patch ? sql`FOR UPDATE OF u FOR SHARE OF w` : sql``}
        )
        SELECT csrf_hash, allowed, component_preferences FROM held WHERE expires_at > clock_timestamp()`);
      if (!owner) return failure('SESSION_EXPIRED', 401);
      if (!owner.allowed) return failure('GROUP_REQUIRED', 403);
      if (!patch) return reply(componentSettings(owner.component_preferences, true));
      if (!csrfMatches(request.headers.get(CSRF_HEADER), owner.csrf_hash)) return failure('CSRF_REJECTED', 403);
      if (!componentAvailable(patch.id)) return failure('COMPONENT_DISABLED', 409);

      // Merge one key in PostgreSQL so concurrent tabs cannot erase other choices.
      const [saved] = await tx.execute<{ component_preferences: unknown }>(sql`
        UPDATE users SET component_preferences =
          component_preferences || jsonb_build_object(${patch.id}::text, ${patch.enabled}::boolean)
        WHERE id = ${auth.userId} RETURNING component_preferences`);
      if (patch.id === 'contextapproval' && !patch.enabled) {
        await localizePendingApprovals(tx, auth.userId);
      }
      return reply(componentSettings(saved.component_preferences, true));
    });
  } catch {
    return failure('INTERNAL_ERROR', 500);
  }
}

export const GET = (request: NextRequest) => handle(request, false);
export const PATCH = (request: NextRequest) => handle(request, true);
