import type { NextRequest } from 'next/server';
import { authenticateUi } from '@/lib/ui-auth';
import { SESSION_COOKIE, sha256Hex } from '@/lib/web-session';
import { statsError, statsFailure, statsReply } from '@/lib/session-stats/http';
import { readStatsOverview } from '@/lib/session-stats/overview';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return statsError(auth.code, auth.status);
    if (auth.actor.kind !== 'user') return statsError('OWNER_SIGN_IN_REQUIRED', 403);
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    if (!cookie) return statsError('SESSION_EXPIRED', 401);
    const query = request.nextUrl.searchParams;
    const values = query.getAll('days');
    const days = values[0] ?? '30';
    if ([...query.keys()].some(k => k !== 'days') || values.length > 1 ||
        (days !== '7' && days !== '30' && days !== '90')) return statsError('INVALID_RANGE', 400);
    return statsReply(await readStatsOverview(auth.actor, sha256Hex(cookie), days === '7' ? 7 : days === '90' ? 90 : 30));
  } catch (error) {
    return statsFailure(error);
  }
}
