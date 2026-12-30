import { uiAuthHeaders } from './client-auth';
import { readJsonResponse } from './http';
import { diagnosticMessage, errorCause } from './logging';

type JsonMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Only for JSON writes. Pass the checked headers when a change is bound to an account snapshot. */
export function jsonMutation(method: JsonMethod, body: unknown, headers = uiAuthHeaders()) {
  return { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) };
}

const privateOptions = { cache: 'no-store', redirect: 'error' } as const;

export async function getPrivateJson<T>(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { ...privateOptions, headers, signal });
  if (!response.ok) throw new Error(`Could not load private data. The server returned HTTP ${response.status}.`);
  return response.json();
}

export function sendPrivateJson(url: string, method: JsonMethod, body: object, headers: Record<string, string>, signal?: AbortSignal) {
  return fetch(url, { ...privateOptions, ...jsonMutation(method, body, headers), signal });
}

/** Keep response parsing and error messages consistent without taking over the caller's status or cancellation checks. */
export function requestContext(consequence: string, moduleProcess: string, rejectionCause = 'request was rejected') {
  const context = { consequence, moduleProcess };
  return {
    rejected: diagnosticMessage({ ...context, cause: rejectionCause }),
    read<T extends object = object>(response: Response, endpoint = 'endpoint'): Promise<T & { error?: string }> {
      return readJsonResponse(response, { ...context, fallbackCause: `${endpoint} did not return JSON` });
    },
    failed(err: unknown, unreachable?: string, detail = unreachable && `browser could not reach the ${unreachable} endpoint`) {
      const cause = detail ? `${detail}; ${errorCause(err)}` : errorCause(err);
      return diagnosticMessage({ ...context, cause });
    },
  };
}

export type ChangeOptions = {
  /** A null endpoint preserves actions that accept empty or malformed responses. */
  jsonEndpoint?: string | null;
  networkEndpoint?: string;
  rejected?: string;
};

export type ChangeAction<T extends object> = ChangeOptions & {
  consequence: string;
  moduleProcess: string;
  rejectionCause?: string;
  failureDetail?: string;
  responseError?: (data: Partial<T> & { error?: string }) => string | undefined;
  signal?: AbortSignal;
};

export async function submitChange<T extends object = object>(
  action: ChangeAction<T>,
  send: () => Promise<Response>,
  setError: (message: string) => void,
  onSuccess: (data: T) => void | Promise<unknown>,
) {
  const context = requestContext(action.consequence, action.moduleProcess, action.rejectionCause);
  try {
    const res = await send();
    const data: T & { error?: string } = action.jsonEndpoint === null
      ? await res.json().catch(() => ({}))
      : await context.read<T>(res, action.jsonEndpoint);
    if (action.signal?.aborted) return false;
    if (!res.ok || data.error) {
      setError(action.responseError?.(data) || data.error || action.rejected || context.rejected);
      return false;
    }
    await onSuccess(data);
    return true;
  } catch (err) {
    if (!action.signal?.aborted) setError(context.failed(err, action.networkEndpoint, action.failureDetail));
    return false;
  }
}
