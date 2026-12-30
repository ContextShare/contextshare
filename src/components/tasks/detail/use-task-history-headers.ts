import { useCallback, useRef } from 'react';
import { HistoryConflictError } from '@cdk/history';
import { sameUiAccount, uiAuthHeaders } from '@/lib/client-auth';
import { getPrivateJson } from '@/lib/client-request';

// A history disclosure and its drafts belong to one signed-in session.
// Never submit a recovered description with a replacement account's headers.
export function useTaskHistoryHeaders() {
  const identity = useRef(uiAuthHeaders());
  return useCallback(()=>{
    const current = uiAuthHeaders();
    if ((!current.Authorization && !current['X-PCP-CSRF']) || !sameUiAccount(identity.current, current)) {
      throw new HistoryConflictError('Your sign-in changed. Reload the task to view history.');
    }
    return current;
  },[]);
}

export function taskVersionsUrl(taskId: string) {
  return '/api/v1/tasks/' + encodeURIComponent(taskId) + '/versions';
}

/** Recheck the account after parsing, before showing any version or restoring a draft. */
export async function readTaskVersions<T>(headers: ReturnType<typeof useTaskHistoryHeaders>,
  taskId: string, field: 'description' | 'task', before: string | null, signal?: AbortSignal) {
  const query = new URLSearchParams({ field });
  if (before) query.set('before', before);
  const page = await getPrivateJson<T>(taskVersionsUrl(taskId) + '?' + query, headers(), signal);
  headers();
  return page;
}
