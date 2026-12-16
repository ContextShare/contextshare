import type { NextRequest } from 'next/server';
import { authenticateUi } from '@/lib/ui-auth';
import { SESSION_COOKIE, sha256Hex } from '@/lib/web-session';
import { statsError, statsFailure, statsReply } from '@/lib/session-stats/http';
import { readStatsForest } from '@/lib/session-stats/forest';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return statsError(auth.code, auth.status);
    if (auth.actor.kind !== 'user') return statsError('OWNER_SIGN_IN_REQUIRED', 403);
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    if (!cookie) return statsError('SESSION_EXPIRED', 401);
    if (request.nextUrl.searchParams.size) return statsError('INVALID_FOREST_QUERY', 400);
    return statsReply(await readStatsForest(auth.actor, sha256Hex(cookie)));
  } catch (error) {
    return statsFailure(error);
  }
}
