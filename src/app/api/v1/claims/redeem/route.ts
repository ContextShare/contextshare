import { NextRequest, NextResponse } from 'next/server';
import { uiRequest } from '@/lib/ui-route';
import { redeemClaim } from '@/lib/claims';

export const dynamic = 'force-dynamic';

/**
 * Redeem a claim code for the signed-in Casdoor user (CSRF-checked). Links the
 * code's platform principal to this user and makes them the session owner.
 */
export async function POST(request: NextRequest) {
  return uiRequest(request, {
    consequence: 'Unable to redeem claim code', access: 'signed-in',
    moduleProcess: 'identity claims / claim redemption', cause: 'claim lookup or identity link transaction failed',
  }, async ({ actor }) => {
    if (actor.kind !== 'user') {
      return NextResponse.json(
        { error: 'Unable to redeem claim code: identity claims / account check - claims link an identity to a Casdoor account; sign in with Casdoor, not the break-glass admin token', code: 'OIDC_USER_REQUIRED' },
        { status: 403 },
      );
    }

    const body = await request.json().catch(() => ({}));
    const result = await redeemClaim(actor.userId, body?.code);
    if (!result.ok) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
    return NextResponse.json({ success: true, session_id: result.sessionId, principal: result.principal });
  });
}
