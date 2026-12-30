import { NextRequest, NextResponse } from 'next/server';
import { createAccessCode } from '@/lib/access-code';
import { resolveAppBaseUrl } from '@/lib/recording-url';
import { sessionRequest } from '@/lib/session-route';

export const dynamic = 'force-dynamic';

/**
 * Generate a temporary bind/sync link for a session. The raw code is returned
 * only here; the URL (`/l/<code>`) is what a human hands to their agent.
 */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const consequence = 'Unable to create access link';
  return sessionRequest(request, params.id, {
    consequence,
    moduleProcess: 'session administration / create access link',
    cause: 'internal error occurred',
    logCause: 'access code insert failed',
  }, async auth => {
    const result = await createAccessCode(params.id, `human:${auth.actor.userId}`);
    const baseUrl = resolveAppBaseUrl(request.nextUrl.origin);

    return NextResponse.json({
      success: true,
      id: result.id,
      code: result.code,
      url: `${baseUrl}/l/${result.code}`,
      expires_at: result.expiresAt.toISOString(),
      idle_timeout_seconds: 3600,
    }, { status: 201 });
  });
}
