'use client';

import { useSyncExternalStore } from 'react';
import { relativeTime } from '@/lib/relative-time';

// Share one clock across relative labels and active countdowns. Only changed values re-render.
const listeners = new Set<() => void>();
let timer: number;
function tick() {
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  if (!listeners.size) {
    timer = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    }
  };
}

function idle() { return () => {}; }

/** Return whole seconds. Expired or absent deadlines release their clock subscription. */
export function useCountdown(deadline: number | null, round = Math.ceil) {
  const read = () => deadline !== null && Number.isFinite(deadline)
    ? Math.max(0, round((deadline - Date.now()) / 1000)) : 0;
  return useSyncExternalStore(read() > 0 ? subscribe : idle, read, () => 0);
}

export function LiveTime({ value, fallback = 'never' }: { value?: string | null; fallback?: string }) {
  const active = value && Number.isFinite(Date.parse(value));
  const label = useSyncExternalStore(active ? subscribe : idle, () => relativeTime(value, Date.now(), fallback), () => fallback);
  return <time dateTime={value ?? undefined} className="whitespace-nowrap tabular-nums">{label}</time>;
}
