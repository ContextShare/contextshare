import type { NextRequest } from 'next/server';
import { authenticateUi } from '@/lib/ui-auth';
import { SESSION_COOKIE, sha256Hex } from '@/lib/web-session';
import { statsKey } from '@/lib/session-stats/contract';
import { statsEnabled } from '@/lib/session-stats/enabled';
import { statsError, statsFailure, statsReply } from '@/lib/session-stats/http';
import { readSessionStats } from '@/lib/session-stats/store';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, {params}: {params: {id: string}}) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return statsError(auth.code, auth.status);
    if (!await statsEnabled(auth.userId)) return statsReply({events: [], next: null, disabled: true});
    const query = request.nextUrl.searchParams;
    const after = query.getAll('after');
    if ([...query.keys()].some(key => key !== 'after') || after.length > 1 ||
        (after.length === 1 && !statsKey.safeParse(after[0]).success)) return statsError('INVALID_CURSOR', 400);
    const cookie = auth.actor.kind === 'user' ? request.cookies.get(SESSION_COOKIE)?.value : undefined;
    return statsReply(await readSessionStats(auth.actor, params.id, after[0], cookie ? sha256Hex(cookie) : undefined));
  } catch (error) {
    return statsFailure(error);
  }
}
