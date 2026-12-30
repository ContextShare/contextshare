import { NextRequest, NextResponse } from 'next/server';
import { statsEnabled } from '@features/stats/sync';
import { createGrantSchema, endGrantSchema } from '@/lib/validations';
import { serviceRequest } from '@/lib/service-route';
import { createTurnGrant, revokeGrant } from '@/lib/turn-grants';
import { resolveAppBaseUrl } from '@/lib/recording-url';

export const dynamic = 'force-dynamic';

/**
 * Start a turn: PCP resolves the principal's home session and stores which
 * sessions this turn may read, keyed by the OpenClaw session key. The
 * response carries no credential; later calls present only the service
 * credential and the session key.
 */
export async function POST(request: NextRequest) {
  return serviceRequest(request, createGrantSchema, {
    consequence: 'Unable to create turn grant', needsGrant: false,
    moduleProcess: 'service sync / turn grant', cause: 'session resolution or grant insert failed',
    async handle({ body, credential }) {
      const result = await createTurnGrant(credential, {
        sessionKey: body.session_key,
        principal: body.principal,
        chat: body.chat,
        groupId: body.group_id,
        ttlSeconds: body.ttl_seconds,
        issueClaim: body.issue_claim,
      });
      if (!result.ok) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });

      const base = resolveAppBaseUrl(request.nextUrl.origin);
      return NextResponse.json({
        grant_id: result.grantId,
        session_id: result.homeSessionId,
        readable_session_ids: result.readableSessionIds,
        expires_at: result.expiresAt.toISOString(),
        linked: Boolean(result.linkedUserId),
        ...(body.chat === 'direct' && result.linkedUserId && await statsEnabled(result.linkedUserId)
          ? { stats_version: 1 } : {}),
        claim: result.claim
          ? {
            code: result.claim.code,
            claim_url: base ? `${base}/claim?code=${encodeURIComponent(result.claim.code)}` : null,
            expires_at: result.claim.expiresAt.toISOString(),
          }
          : null,
      });
    },
  });
}

/** End the turn's grant early (body `{ session_key }`). */
export async function DELETE(request: NextRequest) {
  return serviceRequest(request, endGrantSchema, {
    consequence: 'Unable to end turn grant', needsGrant: false,
    moduleProcess: 'service sync / end turn grant', cause: 'grant update failed',
    async handle({ body, credential }) {
      const ended = await revokeGrant(credential.id, body.session_key);
      return NextResponse.json({ success: true, ended });
    },
  });
}
