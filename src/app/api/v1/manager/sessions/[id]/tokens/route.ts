import { NextResponse, NextRequest } from 'next/server';
import { managerRequest } from '@/lib/manager-route';
import { coversSession } from '@/lib/scoped-token';
import { mintSessionTokenRecord } from '@/lib/token-store';
import { sessionTopicId } from '@/lib/session-store';

export const dynamic = 'force-dynamic';

interface Params { id: string; }

/**
 * Mint a scoped recording token for an EXISTING session: `POST
 * /api/v1/manager/sessions/:id/tokens` with a scoped token that has
 * `mint_tokens` and covers the session. Complements the create+mint path in
 * `manager/sessions` so a worker can re-open a previously created session.
 */
export async function POST(request: NextRequest, { params }: { params: Params }) {
  return managerRequest(request, {
    permission: 'mint_tokens', consequence: 'Unable to mint token',
    operation: 'mint token transaction', cause: 'internal error occurred',
    logCause: 'permission check, session lookup, or token insert failed',
  }, async tok => {
    const topicId = await sessionTopicId(params.id);
    if (topicId === undefined) {
      return NextResponse.json({ error: 'Unable to mint token: scoped token manager / session lookup - session not found', code: 'NOT_FOUND' }, { status: 404 });
    }

    if (!coversSession(tok, params.id, topicId)) {
      return NextResponse.json({ error: 'Unable to mint token: scoped token permissions / scope check - session outside token scope', code: 'FORBIDDEN' }, { status: 403 });
    }

    const body = await request.text();
    let options;
    try { options = body ? JSON.parse(body) : {}; } catch { options = null; }
    if (!options || typeof options !== 'object' || Array.isArray(options) || (options.purpose !== undefined && !['recording', 'resume'].includes(options.purpose))) {
      return NextResponse.json({ error: 'Unable to mint token: manager token request - invalid JSON or unsupported purpose', code: 'VALIDATION_ERROR' }, { status: 400 });
    }
    const resume = options.purpose === 'resume';
    const name = typeof options.name === 'string' && options.name ? options.name : resume ? 'adapter-resume' : 'manager';
    const minted = await mintSessionTokenRecord({ actor: 'manager', sessionId: params.id, name, canRename: !resume, transcriptOnly: resume });
    if (!minted) {
      return NextResponse.json({ error: 'Unable to mint token: scoped token manager / session lookup - session not found', code: 'NOT_FOUND' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      session_id: params.id,
      access_token: minted.token,
      token_id: minted.tokenId,
      name: minted.name,
      expires_at: minted.expiresAt ? minted.expiresAt.toISOString() : null,
      purpose: resume ? 'resume' : 'recording',
      ...(resume ? { transcript_url: `/r/${encodeURIComponent(params.id)}/transcript` } : {}),
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  });
}
