import type { NextRequest } from 'next/server';
import { addLink, readLinks, removeLink } from '@/lib/link-route';
import { authorizeSession, visibleSessionsFilter } from '@/lib/session-access';
import { sessionRequest } from '@/lib/session-route';
import { authErrorResponse } from '@/lib/ui-auth';

export const dynamic = 'force-dynamic';

interface Params { id: string; }

/** List every link attached to a session, with the linked session's title. */
export async function GET(request: NextRequest, { params }: { params: Params }) {
  return sessionRequest(request, params.id, {
    consequence: 'Unable to list links', access: 'Unable to list session links',
    moduleProcess: 'session link administration / link list query',
    cause: 'link or session query failed',
  }, ({ actor }) => readLinks(params.id, visibleSessionsFilter(actor)));
}

/** Create an undirected link between this session and another. */
export async function POST(request: NextRequest, { params }: { params: Params }) {
  return sessionRequest(request, params.id, {
    consequence: 'Unable to create link', access: 'Unable to link sessions',
    moduleProcess: 'session link administration / create link transaction',
    cause: 'internal error occurred',
    logCause: 'session lookup, link insert, or duplicate check failed',
  }, ({ actor }) => addLink(request, params.id, async target => {
    const denied = await authorizeSession(actor, target, 'Unable to link sessions');
    return denied ? authErrorResponse(denied) : null;
  }));
}

/** Remove a link by its id. */
export async function DELETE(request: NextRequest, { params }: { params: Params }) {
  return sessionRequest(request, params.id, {
    consequence: 'Unable to delete link', access: 'Unable to unlink sessions',
    moduleProcess: 'session link administration / permanent link deletion',
    cause: 'link delete failed',
  }, ({ actor }) => removeLink(request, params.id, visibleSessionsFilter(actor)));
}
