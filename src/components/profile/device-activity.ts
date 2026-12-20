'use client';

import { useEffect, useState } from 'react';
import { csrfCookie, sessionDeadline, type SignedInUser, uiAuthHeaders } from '@/lib/client-auth';
import { HOUR_MS, rememberHours } from '@/lib/browser-retention';

const refreshInterval = 5 * 60 * 1000;
export const RENEWED = 'contextshare-browser-renewed';

export type DeviceRenewal = {
  device_id: string;
  user_id: string;
  session_expires_at: string;
  server_time: string;
};

// Activity is an opt-in signal for a single signed-in browser. Do not submit
// event contents, keys, coordinates, or an idle heartbeat.
export function useDeviceDeadline(user: SignedInUser) {
  const [state, setState] = useState(() => ({ deadline: sessionDeadline(user), expiresAt: user.session_expires_at }));
  useEffect(() => {
    const hours = rememberHours(user.remember_hours);
    const id = user.device_id;
    const csrf = csrfCookie();
    if (user.method !== 'oidc' || !hours || !id || !csrf || !user.session_expires_at) return;
    let active = true;
    let pending = false;
    // Throttle even across navigation. The remaining duration tells us when
    // the server last renewed a session without relying on the local clock.
    const remaining = Date.parse(user.session_expires_at) - Date.parse(user.server_time);
    let next = Date.now() + Math.max(0, refreshInterval - (hours * HOUR_MS - remaining));
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(RENEWED) : null;
    function accept(data: DeviceRenewal) {
      if (!active || !data || data.device_id !== id || data.user_id !== user.user_id || csrfCookie() !== csrf) return false;
      const deadline = sessionDeadline({ ...user, ...data });
      if (!deadline || !Number.isFinite(Date.parse(data.session_expires_at))) return false;
      next = Date.now() + refreshInterval;
      setState(previous => Date.parse(data.session_expires_at) > Date.parse(previous.expiresAt ?? '')
        ? { deadline, expiresAt: data.session_expires_at } : previous);
      window.dispatchEvent(new CustomEvent(RENEWED, { detail: data }));
      return true;
    }
    if (channel) channel.onmessage = event => accept(event.data);
    async function activity(event: Event) {
      if (!event.isTrusted || document.visibilityState !== 'visible' || !document.hasFocus() ||
          pending || Date.now() < next || csrfCookie() !== csrf) return;
      const headers = uiAuthHeaders();
      if (headers.Authorization || !headers['X-PCP-CSRF']) return;
      pending = true;
      next = Date.now() + 30_000;
      try {
        const result = await fetch('/api/v1/profile/devices', {
          method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, cache: 'no-store',
          redirect: 'error', body: JSON.stringify({ action: 'renew', current_device_id: id }),
        });
        if (result.ok) {
          const data: DeviceRenewal = await result.json();
          if (accept(data)) channel?.postMessage(data);
        } else if (active && result.status === 401 && csrfCookie() === csrf) {
          setState(previous => ({ ...previous, deadline: Date.now() }));
        }
      } catch {
        // A network error leaves the last server-confirmed expiry in place.
      } finally { pending = false; }
    }
    const events = ['pointerdown', 'keydown', 'wheel'];
    for (const event of events) document.addEventListener(event, activity, { capture: true, passive: true });
    return () => {
      active = false;
      channel?.close();
      for (const event of events) document.removeEventListener(event, activity, true);
    };
  }, [user]);
  return state;
}
