import { NextRequest, NextResponse } from 'next/server';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';

export const dynamic = 'force-dynamic';

/** Who is signed in. 401 when anonymous. */
export async function GET(request: NextRequest) {
  const auth = await authenticateUi(request);
  if ('error' in auth) return authErrorResponse(auth);
  return NextResponse.json({
    user_id: auth.actor.userId,
    display_name: auth.actor.displayName,
    picture_url: auth.actor.kind === 'user' ? auth.actor.pictureUrl : null,
    is_admin: auth.actor.isAdmin,
    method: auth.actor.kind === 'user' ? (auth.method ?? 'oidc') : 'break_glass',
    remember_hours: auth.rememberHours,
    device_id: auth.deviceId,
    session_expires_at: auth.sessionExpiresAt?.toISOString() ?? null,
    server_time: new Date().toISOString(),
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
