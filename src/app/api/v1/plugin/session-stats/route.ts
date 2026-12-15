import type { NextRequest } from 'next/server';
import { boundedText } from '@/lib/bounded-body';
import { authenticatePlugin } from '@/lib/plugin-auth';
import { STATS_BODY_BYTES, statsUpload } from '@/lib/session-stats/contract';
import { statsError, statsFailure, statsReply } from '@/lib/session-stats/http';
import { recordSessionStats } from '@/lib/session-stats/store';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const instance = await authenticatePlugin(request);
    if (!instance) return statsError('INSTANCE_CREDENTIAL_REJECTED', 401);
    let data: unknown;
    try {
      data = JSON.parse(await boundedText(request, STATS_BODY_BYTES));
    } catch (error) {
      if (error instanceof Error && error.message === 'BODY_TOO_LARGE') return statsError('BODY_TOO_LARGE', 413);
      return statsError('INVALID_SESSION_STATS', 400);
    }
    const parsed = statsUpload.safeParse(data);
    if (!parsed.success) return statsError('INVALID_SESSION_STATS', 400);
    return statsReply(await recordSessionStats(instance, parsed.data));
  } catch (error) {
    return statsFailure(error);
  }
}
