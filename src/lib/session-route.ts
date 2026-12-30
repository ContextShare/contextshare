import { NextResponse } from 'next/server';
import { authorizeSession } from './session-access';
import { resourceEndpoint, type ResourceAction, type ResourceHandler } from './ui-route';

export function sessionEndpoint<P extends { id: string } = { id: string }>(
  { access, ...action }: ResourceAction & { access?: string }, handle: ResourceHandler<P>,
) {
  return resourceEndpoint<P>({
    ...action, authorize: (actor, id, consequence) => authorizeSession(actor, id, access ?? consequence),
  }, handle);
}

export function sessionNotFound(
  consequence: string, area: 'session administration' | 'session review' | 'session token administration' = 'session administration',
) {
  return NextResponse.json({ error: `${consequence}: ${area} / session lookup - session not found`, code: 'NOT_FOUND' }, { status: 404 });
}
