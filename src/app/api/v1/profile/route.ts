import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { logError } from '@/lib/logging';
import { readOidcConfig } from '@/lib/oidc-config';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { statsEnabled } from '@/lib/session-stats/enabled';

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
  if ('error' in auth) return authErrorResponse(auth);
  const { actor } = auth;
  if (actor.kind !== 'user') return NextResponse.json({ account_url: null, stats: null }, { headers });
  try {
    if (!await statsEnabled(actor.userId)) {
      return NextResponse.json({ account_url: accountUrl(), stats: null }, { headers });
    }
    // Personal totals are narrower than board visibility, even for administrators.
    const [stats] = await db.execute(sql`
      SELECT * FROM (
        SELECT count(*)::int AS tasks, count(*) FILTER (WHERE completed)::int AS completed
        FROM tasks WHERE owner_user_id = ${actor.userId}
      ) t CROSS JOIN (
        SELECT count(*)::int AS sessions, count(*) FILTER (WHERE archived)::int AS archived
        FROM sessions WHERE owner_user_id = ${actor.userId} AND class <> 'group'
      ) s`);
    return NextResponse.json({ account_url: accountUrl(), stats }, { headers });
  } catch (error) {
    logError({ consequence: 'Unable to load profile statistics', moduleProcess: 'profile / personal totals', cause: 'query failed', error });
    return NextResponse.json({ error: 'Unable to load statistics: profile / personal totals - query failed' }, { status: 500, headers });
  }
}
