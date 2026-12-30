import { NextResponse, type NextRequest } from 'next/server';
import { authorizeSession } from './session-access';
import { uiRequest, type CustomAction, type UiAction, type UiHandler } from './ui-route';

type Action = (Omit<UiAction, 'access'> | Omit<CustomAction, 'access'>) & { access?: string };

export function sessionEndpoint<P extends { id: string } = { id: string }>(
  action: Action,
  handle: (params: P, request: NextRequest, auth: Parameters<UiHandler>[0]) => Promise<NextResponse>,
) {
  return (request: NextRequest, { params }: { params: P }) => uiRequest(request, {
    ...action, access: actor => authorizeSession(actor, params.id, action.access ?? action.consequence),
  }, auth => handle(params, request, auth));
}

export function sessionNotFound(
  consequence: string, area: 'session administration' | 'session review' | 'session token administration' = 'session administration',
) {
  return NextResponse.json({ error: `${consequence}: ${area} / session lookup - session not found`, code: 'NOT_FOUND' }, { status: 404 });
}
