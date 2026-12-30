import { addLink, readLinks, removeLink } from '@/lib/link-route';
import { authorizeSession, visibleSessionsFilter } from '@/lib/session-access';
import { sessionEndpoint } from '@/lib/session-route';
import { authErrorResponse } from '@/lib/ui-auth';

export const dynamic = 'force-dynamic';

/** List every link attached to a session, with the linked session's title. */
export const GET = sessionEndpoint({
  consequence: 'Unable to list links', access: 'Unable to list session links',
  moduleProcess: 'session link administration / link list query',
  cause: 'link or session query failed',
}, (params, _request, { actor }) => readLinks(params.id, visibleSessionsFilter(actor)));

/** Create an undirected link between this session and another. */
export const POST = sessionEndpoint({
  consequence: 'Unable to create link', access: 'Unable to link sessions',
  moduleProcess: 'session link administration / create link transaction',
  cause: 'internal error occurred',
  logCause: 'session lookup, link insert, or duplicate check failed',
}, (params, request, { actor }) => addLink(request, params.id, async target => {
  const denied = await authorizeSession(actor, target, 'Unable to link sessions');
  return denied ? authErrorResponse(denied) : null;
}));

/** Remove a link by its id. */
export const DELETE = sessionEndpoint({
  consequence: 'Unable to delete link', access: 'Unable to unlink sessions',
  moduleProcess: 'session link administration / permanent link deletion',
  cause: 'link delete failed',
}, (params, request, { actor }) => removeLink(request, params.id, visibleSessionsFilter(actor)));
