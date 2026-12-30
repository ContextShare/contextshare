import { NextResponse } from 'next/server';
import { routeFailure } from '@/lib/route-error';
import { APP_VERSION } from '@/lib/version';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    // Basic health check; database health is kept separate from process health.
    return NextResponse.json({
      status: 'ok',
      version: APP_VERSION,
      database: 'pending',
      build: {
        commit: process.env.PCP_BUILD_COMMIT || '',
        target: process.env.PCP_BUILD_TARGET || process.env.VERCEL_ENV || 'local',
      },
    });
  } catch (error) {
    return routeFailure(error, 'Unable to report health status', 'system health / health endpoint response',
      'health response construction failed');
  }
}
