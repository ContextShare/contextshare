import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { sessions } from '@/lib/schema';
import { requireAdmin } from '@/lib/ui-auth';
import { uiRequest } from '@/lib/ui-route';
import { createClaim } from '@/lib/claims';
import { resolveAppBaseUrl } from '@/lib/recording-url';

export const dynamic = 'force-dynamic';

/**
 * Admin: issue a single-use, 15-minute claim code for this session and a
 * platform principal (body `{ principal }`; defaults to the session's own).
 * The plaintext code is returned once and never stored.
 */
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  return uiRequest(request, {
    consequence: 'Unable to create claim code', access: requireAdmin,
    moduleProcess: 'identity claims / claim issue', cause: 'session lookup or claim insert failed',
  }, async () => {
    const body = await request.json().catch(() => ({}));
    const [session] = await db.select({ principal: sessions.principal }).from(sessions).where(eq(sessions.id, params.id)).limit(1);
    const principal = typeof body?.principal === 'string' ? body.principal.trim() : session?.principal ?? '';

    const result = await createClaim(params.id, principal);
    if (!result.ok) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });

    const base = resolveAppBaseUrl(request.nextUrl.origin);
    return NextResponse.json({
      success: true,
      claim_id: result.claimId,
      code: result.code,
      claim_url: base ? `${base}/claim?code=${encodeURIComponent(result.code)}` : null,
      expires_at: result.expiresAt.toISOString(),
    });
  });
}
