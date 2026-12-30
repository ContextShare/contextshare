import { NextResponse, type NextRequest } from 'next/server';
import { authorizeSession } from './session-access';
import { uiRequest, type CustomAction, type UiAction, type UiHandler } from './ui-route';

type Action = (Omit<UiAction, 'access'> | Omit<CustomAction, 'access'>) & { access?: string };

export function sessionRequest(request: NextRequest, id: string, action: Action, handle: UiHandler) {
  return uiRequest(request, {
    ...action, access: actor => authorizeSession(actor, id, action.access ?? action.consequence),
  }, handle);
}

export function sessionNotFound(
  consequence: string, area: 'session administration' | 'session review' | 'session token administration' = 'session administration',
) {
  return NextResponse.json({ error: `${consequence}: ${area} / session lookup - session not found`, code: 'NOT_FOUND' }, { status: 404 });
}
