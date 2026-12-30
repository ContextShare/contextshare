import { uiAuthHeaders } from './client-auth';
import { readJsonResponse } from './http';
import { diagnosticMessage, errorCause } from './logging';

/** Only for JSON writes. Bodyless requests and account snapshots supply their own headers. */
export function jsonMutation(method: 'POST' | 'PATCH' | 'DELETE', body: unknown) {
  return { method, headers: { 'Content-Type': 'application/json', ...uiAuthHeaders() }, body: JSON.stringify(body) };
}

/** Keep response parsing and error messages consistent without taking over the caller's status or cancellation checks. */
export function requestContext(consequence: string, moduleProcess: string, rejectionCause = 'request was rejected') {
  const context = { consequence, moduleProcess };
  return {
    rejected: diagnosticMessage({ ...context, cause: rejectionCause }),
    read<T extends object = object>(response: Response, endpoint = 'endpoint'): Promise<T & { error?: string }> {
      return readJsonResponse(response, { ...context, fallbackCause: `${endpoint} did not return JSON` });
    },
    failed(err: unknown, unreachable?: string) {
      const cause = unreachable ? `browser could not reach the ${unreachable} endpoint; ${errorCause(err)}` : errorCause(err);
      return diagnosticMessage({ ...context, cause });
    },
  };
}

export type ChangeOptions = {
  /** Only legacy catalog actions accept empty or malformed responses. */
  jsonEndpoint?: string | null;
  networkEndpoint?: string;
  rejected?: string;
};

export async function submitChange<T extends object = object>(
  action: ChangeOptions & { consequence: string; moduleProcess: string },
  send: () => Promise<Response>,
  setError: (message: string) => void,
  onSuccess: (data: T) => void | Promise<unknown>,
) {
  const context = requestContext(action.consequence, action.moduleProcess);
  try {
    const res = await send();
    const data: T & { error?: string } = action.jsonEndpoint === null
      ? await res.json().catch(() => ({}))
      : await context.read<T>(res, action.jsonEndpoint);
    if (!res.ok || data.error) {
      setError(data.error || action.rejected || context.rejected);
      return false;
    }
    await onSuccess(data);
    return true;
  } catch (err) {
    setError(context.failed(err, action.networkEndpoint));
    return false;
  }
}
