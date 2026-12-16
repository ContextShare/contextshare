import { NextRequest, NextResponse } from 'next/server';
import { and, count, eq, ne, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { sessions } from '@/lib/schema';
import { visibleSessionsFilter } from '@/lib/session-access';
import { logError } from '@/lib/logging';
import { readOidcConfig } from '@/lib/oidc-config';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

function accountUrl() {
  const oidc = readOidcConfig();
  if (!oidc.enabled) return null;
  const issuer = new URL(oidc.config.issuer);
  if (issuer.username || issuer.password || issuer.search || issuer.hash) return null;
  return new URL('account', `${issuer.href.replace(/\/+$/, '')}/`).href;
}

export async function GET(request: NextRequest) {
  const auth = await authenticateUi(request);
  if ('error' in auth) {
    const response = authErrorResponse(auth);
    response.headers.set('Cache-Control', headers['Cache-Control']);
    return response;
  }
  const { actor } = auth;
  if (actor.kind !== 'user') return NextResponse.json({ account_url: null, stats: null }, { headers });
  try {
    // Profile counts are independent of optional telemetry and never inherit
    // broader admin or linked-principal access.
    const [stats] = await db.select({
      sessions: count(),
      archived: sql<number>`count(*) FILTER (WHERE ${sessions.archived})::int`,
    }).from(sessions).where(and(
      visibleSessionsFilter(actor), eq(sessions.ownerUserId, actor.userId), ne(sessions.sessionClass, 'group'),
    ));
    return NextResponse.json({ account_url: accountUrl(), stats }, { headers });
  } catch (error) {
    logError({ consequence: 'Unable to load session counts', moduleProcess: 'profile / personal sessions', cause: 'query failed', error });
    return NextResponse.json({ error: 'Unable to load session counts. The profile query failed.' }, { status: 500, headers });
  }
}
