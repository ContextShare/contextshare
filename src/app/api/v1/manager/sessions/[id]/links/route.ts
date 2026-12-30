import { NextResponse, type NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import { addLink, readLinks, removeLink } from '@/lib/link-route';
import { sessionTopicId } from '@/lib/session-store';
import { managerRequest } from '@/lib/manager-route';
import { sessions } from '@/lib/schema';
import { coversSession, type ResolvedScopedToken } from '@/lib/scoped-token';

export const dynamic = 'force-dynamic';

interface Params { id: string; }

function visibleSessions(token: ResolvedScopedToken) {
  if (token.scope === 'global') return undefined;
  return token.scope === 'folder' ? eq(sessions.topicId, token.folderId ?? '') : eq(sessions.id, token.sessionId ?? '');
}

/** List links for a session the scoped token can read. */
export async function GET(request: NextRequest, { params }: { params: Params }) {
  return managerRequest(request, {
    permission: 'read_all', consequence: 'Unable to list links',
    operation: 'link list query', cause: 'link query failed',
  }, async tok => {
    const topicId = await sessionTopicId(params.id);
    if (topicId === undefined) {
      return NextResponse.json({ error: 'Unable to list links: session link administration / session lookup - session not found', code: 'NOT_FOUND' }, { status: 404 });
    }
    if (!coversSession(tok, params.id, topicId)) {
      return NextResponse.json({ error: 'Unable to list links: scoped token permissions / scope check - session outside token scope', code: 'FORBIDDEN' }, { status: 403 });
    }
    return readLinks(params.id, visibleSessions(tok));
  });
}

/** Create a link between two sessions within the token's scope. */
export async function POST(request: NextRequest, { params }: { params: Params }) {
  return managerRequest(request, {
    permission: 'create_sessions', consequence: 'Unable to create link',
    operation: 'create link transaction', cause: 'internal error occurred',
    logCause: 'session lookup, scope check, or link insert failed',
  }, tok => addLink(request, params.id, async target => {
    const [from, to] = await Promise.all([sessionTopicId(params.id), sessionTopicId(target)]);
    if (from === undefined || to === undefined) {
      return NextResponse.json({ error: 'Unable to create link: session link administration / session lookup - one or both sessions not found', code: 'NOT_FOUND' }, { status: 404 });
    }
    if (!coversSession(tok, params.id, from) || !coversSession(tok, target, to)) {
      return NextResponse.json({ error: 'Unable to create link: scoped token permissions / scope check - one or both sessions outside token scope', code: 'FORBIDDEN' }, { status: 403 });
    }
    return null;
  }));
}

/** Remove a link by id. */
export async function DELETE(request: NextRequest, { params }: { params: Params }) {
  return managerRequest(request, {
    permission: 'create_sessions', consequence: 'Unable to delete link',
    operation: 'permanent link deletion', cause: 'link delete failed',
  }, tok => removeLink(request, params.id, visibleSessions(tok)));
}
