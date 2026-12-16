import type { NextRequest } from 'next/server';
import { authenticateUi } from '@/lib/ui-auth';
import { SESSION_COOKIE, sha256Hex } from '@/lib/web-session';
import { statsError, statsFailure, statsReply } from '@/lib/session-stats/http';
import { readStatsOverview } from '@/lib/session-stats/overview';
import { statsSorts, type StatsSort, type StatsPage } from '@/lib/stats-overview';

export const dynamic = 'force-dynamic';

const keys = new Set(['days','page','limit','sort','order']);

function parse(query: URLSearchParams) {
  for (const name of query.keys()) if (!keys.has(name) || query.getAll(name).length !== 1) return;
  const days = query.get('days') ?? '30';
  const page = query.get('page') ?? '1';
  const limit = query.get('limit') ?? '10';
  const sort = query.get('sort') ?? 'recent';
  const order = query.get('order') ?? 'desc';
  if (!['7','30','90'].includes(days) || !/^[1-9]\d{0,8}$/.test(page) ||
      !['10','25','50'].includes(limit) || !statsSorts.some(value => value === sort) ||
      (order !== 'asc' && order !== 'desc')) return;
  const paging: StatsPage = { page: Number(page), limit: Number(limit) as StatsPage['limit'], sort: sort as StatsSort, order };
  return { days: Number(days) as 7 | 30 | 90, paging };
}

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return statsError(auth.code, auth.status);
    if (auth.actor.kind !== 'user') return statsError('OWNER_SIGN_IN_REQUIRED', 403);
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    if (!cookie) return statsError('SESSION_EXPIRED', 401);
    const range = parse(request.nextUrl.searchParams);
    if (!range) return statsError('INVALID_RANGE', 400);
    return statsReply(await readStatsOverview(auth.actor, sha256Hex(cookie), range.days, range.paging));
  } catch (error) {
    return statsFailure(error);
  }
}
