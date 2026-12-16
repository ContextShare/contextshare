import type { NextRequest } from 'next/server';
import { authenticateUi } from '@/lib/ui-auth';
import { SESSION_COOKIE, sha256Hex } from '@/lib/web-session';
import { statsError, statsFailure, statsReply } from '@/lib/session-stats/http';
import { readContextUsage } from '@/lib/context-usage';

export const dynamic = 'force-dynamic';

const keys = new Set(['days', 'session_id', 'task_id', 'warning_page']);
const validId = /^[A-Za-z0-9_.:-]{1,160}$/;

function parse(query: URLSearchParams) {
  for (const key of query.keys()) if (!keys.has(key) || query.getAll(key).length !== 1) return;
  const sessionId = query.get('session_id');
  const taskId = query.get('task_id');
  if ((sessionId !== null && taskId !== null) || (sessionId !== null && !validId.test(sessionId))
    || (taskId !== null && !validId.test(taskId))) return;
  const days = query.get('days') ?? '30';
  if (!/^[1-9]\d{0,2}$/.test(days) || Number(days) > 365) return;
  const page = query.get('warning_page');
  if (page !== null && !/^[1-9]\d{0,8}$/.test(page)) return;
  return {sessionId, taskId, days: Number(days), warningPage: page === null ? undefined : Number(page)};
}

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return statsError(auth.code, auth.status);
    if (auth.actor.kind !== 'user') return statsError('OWNER_SIGN_IN_REQUIRED', 403);
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    if (!cookie) return statsError('SESSION_EXPIRED', 401);
    const scope = parse(request.nextUrl.searchParams);
    if (!scope) return statsError('INVALID_USAGE_QUERY', 400);
    return statsReply(await readContextUsage(auth.actor.userId, sha256Hex(cookie), scope));
  } catch (error) { return statsFailure(error); }
}
