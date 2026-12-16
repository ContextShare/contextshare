// Shared by lifecycle, hooks and doctor. Never persist server error text,
// arbitrary codes, requests, paths or tokens in the explanation for a loss.
const reasons = new Set(['binding', 'busy', 'denied', 'disabled', 'invalid', 'scope_changed', 'temporary']);
export const contextReason = reason => reasons.has(reason) ? reason : 'invalid';
export const transientContext = reason => ['temporary', 'busy', 'scope_changed'].includes(reason);

export function failureReason(error) {
  if (error.code === 'SYNC_DISABLED') return 'disabled';
  if (error.status === 403 && error.code === 'CONTEXT_SCOPE_CHANGED') return 'scope_changed';
  if ([401, 403, 404].includes(error.status) || error.message === 'INSTANCE_CREDENTIAL_REJECTED') return 'denied';
  if (!(error instanceof SyntaxError) && (!error.status || [408, 429].includes(error.status) || error.status >= 500)) return 'temporary';
  return 'invalid';
}

// Called only while holding this run's lifecycle lock. A temporary outage
// may later prove to be a restriction. Report each type once per interruption,
// even if the two alternate. Preserve notices from older plugin versions.
export function loseContext(state, reason, notify, previous = state.context) {
  const loss = state.contextLoss;
  const hadAccess = loss?.hadAccess ?? Boolean(previous);
  const notices = new Set(['temporary', 'restricted'].filter(type => Array.isArray(loss?.notices) && loss.notices.includes(type)));
  if (!loss?.notices && loss?.notified) notices.add(transientContext(loss.reason) ? 'temporary' : 'restricted');
  const type = transientContext(reason) ? 'temporary' : 'restricted';
  const announce = notify && !notices.has(type) && (reason !== 'disabled' || hadAccess);
  if (announce) notices.add(type);
  state.context = null;
  state.contextLoss = { reason: contextReason(reason), hadAccess, notified: notices.size > 0, notices: [...notices] };
  return { enabled: false, reason: state.contextLoss.reason, announce };
}
