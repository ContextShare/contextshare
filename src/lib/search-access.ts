import { sql } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { componentAvailable } from './component-settings';
import { db } from './db';
import { authenticateUi, authErrorResponse, type UiActor } from './ui-auth';
import { SESSION_COOKIE, sha256Hex } from './web-session';

const disabled = () => NextResponse.json({code: 'SEARCH_DISABLED', error: 'Search is off for this account or server.'}, {status: 503});

async function access(request: NextRequest, actor: UiActor) {
  const available = componentAvailable('contextsearch');
  if (actor.kind === 'break_glass') return available;
  const cookie = request.cookies.get(SESSION_COOKIE)?.value;
  const group = process.env.PCP_OIDC_REQUIRED_GROUP;
  const [row] = await db.execute<{enabled: boolean}>(sql`
    SELECT u.component_preferences->'contextsearch' IS DISTINCT FROM 'false'::jsonb AS enabled
    FROM users u JOIN web_sessions w ON w.user_id=u.id
    WHERE w.id_hash=${sha256Hex(cookie ?? '')} AND w.expires_at>clock_timestamp()
      AND u.id=${actor.userId} AND u.is_admin=${actor.isAdmin}
      AND ${group ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::text::jsonb)` : sql`true`}`);
  if (!row) return NextResponse.json({code: 'SEARCH_FORBIDDEN', error: 'Search access changed. Sign in again.'}, {status: 403});
  return available && row.enabled;
}

// The account can sign out or disable Search while a request is in flight.
// Never hold a database transaction open during an index request.
export function searchEndpoint(run: (request: NextRequest, actor: UiActor, enhanced: boolean) => Promise<NextResponse>, indexOnly = false) {
  return async (request: NextRequest) => {
    let response: NextResponse;
    try {
      const auth = await authenticateUi(request);
      if ('error' in auth) response = authErrorResponse(auth);
      else {
        const before = await access(request, auth.actor);
        if (typeof before !== 'boolean') response = before;
        else if (!before && indexOnly) response = disabled();
        else {
          const result = await run(request, auth.actor, before && !!process.env.PCP_SEARCH_URL?.trim());
          const after = await access(request, auth.actor);
          response = typeof after !== 'boolean' ? after : before && !after ? disabled() : result;
        }
      }
    } catch {
      response = NextResponse.json({code: 'SEARCH_UNAVAILABLE', error: 'Search is unavailable. Try again later.'}, {status: 503});
    }
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  };
}
