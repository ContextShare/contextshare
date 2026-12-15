'use client';

import { useSyncExternalStore } from 'react';
import { uiAuthHeaders } from './client-auth';
import { componentIds, type ComponentId, type ComponentSettings } from './component-contract';

type State = { settings?: ComponentSettings; saving?: ComponentId; failed?: boolean };
const empty: State = {};
let state = empty;
let checked = 0;
let pending: AbortController | undefined;
const listeners = new Set<() => void>();

// Keep one snapshot per tab. Credentials never enter a React snapshot, an
// application cache key, persistent storage or a cross-tab message.
function browserSession() {
  try {
    const headers = uiAuthHeaders();
    if (!headers.Authorization && !headers['X-PCP-CSRF']) return;
    return {
      personal: !headers.Authorization,
      current() {
        try {
          const next = uiAuthHeaders();
          return headers.Authorization === next.Authorization && headers['X-PCP-CSRF'] === next['X-PCP-CSRF'];
        } catch { return false; }
      },
    };
  } catch { return; }
}
let session: ReturnType<typeof browserSession>;

function publish(next: State) {
  state = next;
  for (const listener of listeners) listener();
}

function reset() {
  pending?.abort();
  pending = undefined;
  session = undefined;
  checked = 0;
  publish(empty);
}

function valid(data: ComponentSettings, personal: boolean) {
  return data?.editable === personal && Array.isArray(data.components) &&
    data.components.length === componentIds.length && componentIds.every(id => {
      const item = data.components.find(value => value?.id === id);
      return item && typeof item.available === 'boolean' && typeof item.preferred === 'boolean' &&
        item.enabled === (item.available && item.preferred);
    });
}

async function request(change?: { id: ComponentId; enabled: boolean }) {
  const owner = session;
  if (!owner?.current()) return;
  const controller = new AbortController();
  pending = controller;
  if (change) publish({ settings: state.settings, saving: change.id });
  const timeout = window.setTimeout(() => controller.abort(), 12_000);
  let result: State;
  try {
    const response = await fetch('/api/v1/components', {
      cache: 'no-store', redirect: 'error', signal: controller.signal,
      method: change ? 'PATCH' : 'GET',
      headers: { ...uiAuthHeaders(), ...(change && { 'Content-Type': 'application/json' }) },
      body: change ? JSON.stringify(change) : undefined,
    });
    if (!response.ok) throw new Error();
    const settings: ComponentSettings = await response.json();
    if (!valid(settings, owner.personal)) throw new Error();
    result = { settings };
  } catch {
    result = { failed: true };
  } finally {
    window.clearTimeout(timeout);
  }
  if (pending !== controller) return;
  pending = undefined;
  if (!owner.current()) {
    refreshComponentSettings();
    return;
  }
  checked = Date.now();
  publish(result);
}

export function refreshComponentSettings() {
  if (session && !session.current()) reset();
  session ??= browserSession();
  if (session && !pending) void request();
}

export function setComponentEnabled(id: ComponentId, enabled: boolean) {
  if (!session?.current()) return refreshComponentSettings();
  if (!state.settings?.editable || state.saving ||
      !state.settings.components.some(item => item.id === id && item.available)) return;
  // A response from an earlier GET must never undo the committed PATCH.
  pending?.abort();
  void request({ id, enabled });
}

function checkSession() {
  if (!session?.current() || (!document.hidden && Date.now() - checked >= 60_000)) refreshComponentSettings();
}

function returned() {
  if (!document.hidden && (!session?.current() || Date.now() - checked > 1000)) refreshComponentSettings();
}

let timer: number;
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener('storage', checkSession);
    window.addEventListener('focus', returned);
    window.addEventListener('pageshow', returned);
    document.addEventListener('visibilitychange', returned);
    // Cookie rotation and logout do not dispatch a storage event in this tab.
    timer = window.setInterval(checkSession, 2000);
    checkSession();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    window.clearInterval(timer);
    window.removeEventListener('storage', checkSession);
    window.removeEventListener('focus', returned);
    window.removeEventListener('pageshow', returned);
    document.removeEventListener('visibilitychange', returned);
    // Coalesce React's immediate unmount/remount and navigation between pages.
    queueMicrotask(() => { if (!listeners.size) reset(); });
  };
}

const snapshot = () => session?.current() ? state : empty;
const initial = () => empty;

export function useComponentSettingsState() {
  return useSyncExternalStore(subscribe, snapshot, initial);
}

export function useComponentSettings(): ComponentSettings | undefined {
  return useComponentSettingsState().settings;
}

export function useComponentEnabled(id: ComponentId): boolean {
  return useComponentSettings()?.components.some(item => item.id === id && item.enabled) ?? false;
}
