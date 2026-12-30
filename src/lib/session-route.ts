import type { NextRequest } from 'next/server';
import { authorizeSession } from './session-access';
import { uiRequest, type UiAction, type UiHandler } from './ui-route';

type Action = Omit<UiAction, 'access'> & { access?: string };

export function sessionRequest(request: NextRequest, id: string, action: Action, handle: UiHandler) {
  return uiRequest(request, {
    ...action, access: actor => authorizeSession(actor, id, action.access ?? action.consequence),
  }, handle);
}
