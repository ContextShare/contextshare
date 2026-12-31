/**
 * Browser-side auth helpers. Casdoor sign-in uses HttpOnly cookies the browser
 * sends automatically; state-changing requests must also echo the CSRF token
 * from the readable `__Host-pcp_csrf` cookie. When the operator has enabled
 * break-glass admin-token login and it was used, the token kept in
 * localStorage is sent as a Bearer header instead.
 */

export const BREAK_GLASS_STORAGE_KEY = 'ui_token';
const CSRF_COOKIE = '__Host-pcp_csrf';

function readCookie(name: string): string {
  if (typeof document === 'undefined') return '';
  const prefix = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) return decodeURIComponent(trimmed.slice(prefix.length));
  }
  return '';
}

export function breakGlassToken(): string {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem(BREAK_GLASS_STORAGE_KEY) || '';
}

export function csrfCookie(): string {
  return readCookie(CSRF_COOKIE);
}

/** Headers for any web UI API call (safe to spread into every request). */
export function uiAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const token = breakGlassToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const csrf = csrfCookie();
  if (csrf) headers['X-PCP-CSRF'] = csrf;
  return headers;
}

/** Compare both sign-in methods. Callers still decide which methods have access. */
export function sameUiAccount(first: Record<string, string>, next = uiAuthHeaders()) {
  return first.Authorization === next.Authorization && first['X-PCP-CSRF'] === next['X-PCP-CSRF'];
}

/** Personal settings require the original CSRF cookie and no current break-glass token. */
export function samePersonalSession(csrf: string, current = uiAuthHeaders()) {
  return !!csrf && !current.Authorization && csrf === current['X-PCP-CSRF'];
}

/** Capture a reader without exposing credentials as a cache key or component prop. */
export function browserSession() {
  try {
    const headers = uiAuthHeaders();
    if (!headers.Authorization && !headers['X-PCP-CSRF']) return;
    return {
      personal: !headers.Authorization,
      current() {
        try { return sameUiAccount(headers); }
        catch { return false; }
      },
    };
  } catch { return; }
}

export interface SignedInUser {
  user_id: string;
  display_name: string;
  picture_url?: string | null;
  is_admin: boolean;
  method: 'oidc' | 'recovery' | 'break_glass';
  remember_hours?: number;
  device_id?: string;
  session_expires_at: string | null;
  server_time: string;
}

/** Map the server's remaining duration onto the browser clock just once. */
export function sessionDeadline(user: SignedInUser, now = Date.now()): number | null {
  if (user.method === 'break_glass' || !user.session_expires_at) return null;
  const remaining = Date.parse(user.session_expires_at) - Date.parse(user.server_time);
  return Number.isFinite(remaining) ? now + remaining : null;
}

export function formatSessionTime(remainingMs: number): string {
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}

async function readSignedInUser(headers: Record<string, string>): Promise<SignedInUser | null> {
  try {
    const res = await fetch('/api/v1/auth/me', { headers, cache: 'no-store' });
    if (!res.ok) return null;
    const user = await res.json() as SignedInUser;
    return sameUiAccount(headers) ? user : null;
  } catch {
    return null;
  }
}

// Navigation and the page often mount together. Share only a pending browser
// request for the same sign-in. Never cache a completed identity or a failure.
let pendingUser: {
  matches: (headers: Record<string, string>) => boolean;
  result: Promise<SignedInUser | null>;
} | undefined;

export function fetchSignedInUser(): Promise<SignedInUser | null> {
  let headers: Record<string, string>;
  try { headers = uiAuthHeaders(); } catch { return Promise.resolve(null); }
  if (pendingUser?.matches(headers)) return pendingUser.result;
  pendingUser = undefined;
  const read = readSignedInUser(headers);
  if (typeof window === 'undefined' || (!headers.Authorization && !headers['X-PCP-CSRF'])) return read;
  const result: Promise<SignedInUser | null> = read.then(user => {
    // A superseded response must neither restore an old account nor clear its replacement.
    if (pendingUser?.result !== result) return null;
    pendingUser = undefined;
    return user;
  });
  pendingUser = { matches: next => sameUiAccount(headers, next), result };
  return result;
}

/** Clear the old identity on a sign-in change. Settings also rechecks
 * permissions whenever the tab returns, even with unchanged credentials. */
export function watchSignedInUser(
  setUser: (user: SignedInUser | null) => void,
  { revalidate = false, onAnonymous }: { revalidate?: boolean; onAnonymous?: () => void } = {},
) {
  const events = new AbortController();
  const { signal } = events;
  let owner = browserSession();
  let generation = 0;
  const current = () => owner ? owner.current() : !browserSession();
  function refresh() {
    const request = ++generation;
    fetchSignedInUser().then(user => {
      if (signal.aborted || request !== generation) return;
      if (!current()) return changed();
      setUser(user);
      if (!user) onAnonymous?.();
    });
  }
  function changed() {
    if (!current()) {
      owner = browserSession();
      setUser(null);
      refresh();
    } else if (revalidate && !document.hidden) refresh();
  }
  refresh();
  document.addEventListener('visibilitychange', changed, { signal });
  window.addEventListener('pageshow', changed, { signal });
  window.addEventListener('focus', changed, { signal });
  window.addEventListener('storage', changed, { signal });
  return () => events.abort();
}

export async function signOut() {
  const headers = uiAuthHeaders();
  const response = await fetch('/auth/logout', { method: 'POST', headers });
  if (!response.ok) throw new Error('Unable to sign out. Reload the page and try again.');
  pendingUser = undefined;
  localStorage.removeItem(BREAK_GLASS_STORAGE_KEY);
}
