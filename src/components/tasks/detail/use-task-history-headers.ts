import { useCallback, useRef } from 'react';
import { HistoryConflictError } from '@cdk/history';
import { sameUiAccount, uiAuthHeaders } from '@/lib/client-auth';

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
