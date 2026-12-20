import { useCallback, useRef } from 'react';
import { HistoryConflictError } from '@cdk/history';
import { uiAuthHeaders } from '@/lib/client-auth';

// A history disclosure and its drafts belong to one signed-in session.
// Never submit a recovered description with a replacement account's headers.
export function useTaskHistoryHeaders() {
  const identity = useRef(uiAuthHeaders());
  return useCallback(()=>{
    const current = uiAuthHeaders();
    const initial = identity.current;
    if ((!current.Authorization && !current['X-PCP-CSRF']) || initial.Authorization!==current.Authorization ||
        initial['X-PCP-CSRF']!==current['X-PCP-CSRF']) {
      throw new HistoryConflictError('Your sign-in changed. Reload the task to view history.');
    }
    return current;
  },[]);
}
