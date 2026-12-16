import { sql } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { componentAvailable } from './component-settings';
import { db } from './db';
import { visibleSessionsFilter } from './session-access';
import type { UiActor } from './ui-auth';
import { SESSION_COOKIE, sha256Hex } from './web-session';

export function attachmentForbidden() {
  return NextResponse.json({error: 'Attachment access is unavailable.', code: 'FORBIDDEN'},
    {status: 403, headers: {'Cache-Control': 'private, no-store'}});
}

// Revalidate the browser identity after asynchronous reads. A session grant,
// required group or admin role can change without rotating the browser cookie.
export async function artifactAccessCurrent(request: NextRequest, actor: UiActor,
  surface: 'explorer' | 'core', sessionId?: string) {
  // The switch hides browsing and previews. The underlying session APIs
  // continue to serve authorized recording clients.
  const explorer = surface === 'explorer';
  if (explorer && !componentAvailable('contextartifacts')) return false;
  if (actor.kind === 'break_glass') return true;
  const cookie = request.cookies.get(SESSION_COOKIE)?.value;
  if (!cookie) return false;
  const group = process.env.PCP_OIDC_REQUIRED_GROUP;
  const [row] = await db.execute(sql`
    SELECT 1 FROM users u JOIN web_sessions w ON w.user_id=u.id
    WHERE u.id=${actor.userId} AND w.id_hash=${sha256Hex(cookie)} AND w.expires_at>clock_timestamp()
      AND u.is_admin=${actor.isAdmin}
      ${explorer ? sql`AND u.component_preferences->'contextartifacts' IS DISTINCT FROM 'false'::jsonb` : sql``}
      AND ${group ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::text::jsonb)` : sql`true`}
      ${sessionId === undefined ? sql`` : sql`AND EXISTS (
        SELECT 1 FROM sessions WHERE sessions.id=${sessionId} AND (${visibleSessionsFilter(actor) ?? sql`true`})
        ${explorer ? sql`AND NOT sessions.archived` : sql``}
      )`}`);
  return !!row;
}
