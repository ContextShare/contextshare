'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { formatSessionTime, SignedInUser } from '@/lib/client-auth';
import { sanitizeReturnTo } from '@/lib/return-to';
import { useDeviceDeadline } from './profile/device-activity';

export function Avatar({ user }: { user: SignedInUser }) {
  const [failed, setFailed] = useState('');
  const initials = user.display_name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
  return user.picture_url && failed !== user.picture_url
    ? <img src={user.picture_url} onError={() => setFailed(user.picture_url!)} referrerPolicy="no-referrer" alt="" width={36} height={36} className="h-9 w-9 rounded-full object-cover" />
    : <span aria-hidden className="flex h-9 w-9 items-center justify-center rounded-full bg-sky-800 text-sm font-semibold text-white">{initials || '?'}</span>;
}

function SessionTimer({ user }: { user: SignedInUser }) {
  const { deadline, expiresAt } = useDeviceDeadline(user);
  const [now, setNow] = useState(Date.now);
  const running = deadline !== null && deadline > now;
  useEffect(() => {
    if (!running) return;
    const tick = () => setNow(Date.now());
    const interval = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [running]);

  if (deadline === null || !expiresAt) return null;
  const remaining = deadline - now;
  if (remaining <= 0) {
    const { pathname, search, hash } = window.location;
    const next = sanitizeReturnTo(pathname + search + hash);
    return <a className="text-sky-700 underline dark:text-sky-300" href={`/login?next=${encodeURIComponent(next)}`}
      aria-label="Your ContextShare session expired. Sign in again">Sign in</a>;
  }
  return <span role="timer" aria-label="Time until ContextShare sign-in expires"
    title={`ContextShare session expires at ${new Date(expiresAt).toLocaleString()}`}
    className={'font-mono tabular-nums ' + (remaining <= 300_000 ? 'text-amber-700 dark:text-amber-400' : 'text-slate-600 dark:text-slate-400')}>
    {formatSessionTime(remaining)}
  </span>;
}

const item = 'block w-full rounded px-3 py-2 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800';
export function AccountMenu({ user, logout }: { user: SignedInUser; logout: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) { if (!root.current?.contains(event.target as Node)) setOpen(false); }
    function escape(event: KeyboardEvent) { if (event.key === 'Escape') { setOpen(false); button.current?.focus(); } }
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  return <div ref={root} className="relative -my-1.5 flex flex-col items-center" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
    <button ref={button} type="button" className="block rounded-full" aria-label={`Account: ${user.display_name}`} aria-expanded={open} aria-controls="account-options" onClick={() => setOpen(!open)}><Avatar user={user} /></button>
    {user.method !== 'break_glass' && user.session_expires_at && (
      <div className="flex w-14 justify-center text-[11px] font-medium leading-3 tabular-nums">
        <SessionTimer key={`${user.user_id}-${user.device_id}-${user.server_time}`} user={user} />
      </div>
    )}
    {open && <div id="account-options" className="absolute right-0 top-full mt-2 w-40 rounded border bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-900">
      <Link className={item} href="/profile" onClick={() => setOpen(false)}>Profile</Link>
      <Link className={item} href="/settings" onClick={() => setOpen(false)}>Settings</Link>
      <button className={item} type="button" onClick={() => { setError(false); logout().catch(() => setError(true)); }}>Logout</button>
      {error && <p role="alert" className="px-3 py-2 text-sm">Sign-out failed. Reload and try again.</p>}
    </div>}
  </div>;
}
