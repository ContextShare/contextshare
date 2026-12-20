'use client';

import { useEffect, useRef, useState } from 'react';
import { Monitor, RotateCw } from 'lucide-react';
import { uiAuthHeaders } from '@/lib/client-auth';
import { RENEWED, type DeviceRenewal } from './device-activity';
import { RememberDevice } from './remember-device';

type Device = {
  device_id: string;
  label: string;
  method: 'oidc' | 'recovery';
  remember_hours: number;
  signed_in_at: string;
  expires_at: string;
  reauthenticate_at: string;
};
type DeviceList = { user_id: string; current_device_id: string; devices: Device[] };
const url = '/api/v1/profile/devices';
const button = 'rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:hover:bg-slate-800';
const time = (date: string) => new Date(date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** A sign-in represents one browser. Labels are display hints, not identifiers. */
export function DeviceSettings({ userId }: { userId: string }) {
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<DeviceList | null>(null);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const currentAuth = useRef('');

  useEffect(() => {
    const controller = new AbortController();
    const headers = uiAuthHeaders();
    const csrf = headers['X-PCP-CSRF'];
    currentAuth.current = csrf;
    setSelected('');
    setError('');
    setData(null);
    const valid = () => !controller.signal.aborted && sameSession(csrf);
    async function load() {
      if (!valid()) throw new Error();
      const response = await fetch(url, { headers, signal: controller.signal, cache: 'no-store', redirect: 'error' });
      if (!response.ok) throw new Error();
      const result: DeviceList = await response.json();
      if (result.user_id !== userId || !result.devices.some(row => row.device_id === result.current_device_id)) throw new Error();
      if (valid()) setData(result);
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setError('Could not load your devices. Check your sign-in and retry.');
    });
    function renewed(event: Event) {
      const detail: DeviceRenewal = (event as CustomEvent).detail;
      if (!valid() || detail?.user_id !== userId) return;
      setData(previous => previous && detail.device_id === previous.current_device_id ? {
        ...previous,
        devices: previous.devices.map(row => row.device_id === detail.device_id &&
          Date.parse(detail.session_expires_at) > Date.parse(row.expires_at)
          ? { ...row, expires_at: detail.session_expires_at } : row),
      } : previous);
    }
    window.addEventListener(RENEWED, renewed);
    return () => {
      controller.abort();
      currentAuth.current = '';
      window.removeEventListener(RENEWED, renewed);
    };
  }, [userId, version]);

  async function revoke(device: Device) {
    if (!data || busy || data.user_id !== userId || device.device_id === data.current_device_id) return;
    const csrf = currentAuth.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (!sameSession(csrf)) throw new Error();
      const response = await fetch(url, {
        method: 'POST', cache: 'no-store', redirect: 'error',
        headers: { ...uiAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'revoke', current_device_id: data.current_device_id, device_id: device.device_id }),
      });
      if (!response.ok || (await response.json()).revoked !== device.device_id ||
          csrf !== currentAuth.current || !sameSession(csrf)) throw new Error();
      setNotice(`Signed out ${device.label}.`);
      setSelected('');
      setData(previous => previous && { ...previous, devices: previous.devices.filter(row => row.device_id !== device.device_id) });
    } catch {
      setError('Could not sign out that browser. The session may have changed. Refresh the device list and retry.');
    } finally {
      setBusy(false);
    }
  }

  const current = data?.user_id === userId ? data.devices.find(row => row.device_id === data.current_device_id) : null;
  return <section aria-labelledby="active-browsers" className="mt-6 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="active-browsers" className="font-semibold">Signed-in devices</h2>
      <button type="button" className="inline-flex items-center gap-2 text-sm text-sky-700 hover:underline dark:text-sky-300"
        disabled={busy} onClick={() => { setNotice(''); setVersion(value => value + 1); }}>
        <RotateCw size={14} aria-hidden />Refresh devices
      </button>
    </div>
    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {!current && !error && <p role="status" className="text-sm">Loading signed-in devices…</p>}
    {current && data && <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white text-sm dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-900">
      {[current, ...data.devices.filter(row => row.device_id !== current.device_id)].map(row => {
        const here = row.device_id === current.device_id;
        return <div key={row.device_id} className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <h3 className="flex flex-wrap items-center gap-2 font-medium">
                <Monitor aria-hidden size={16} />{row.label}
                {here && <span className="rounded bg-sky-100 px-2 py-0.5 text-xs text-sky-900 dark:bg-sky-950 dark:text-sky-200">This browser</span>}
              </h3>
              <p className="text-xs leading-5 text-slate-600 dark:text-slate-300">
                {row.method === 'recovery' ? 'Recovery sign-in' : 'Signed in'} {time(row.signed_in_at)}
                {row.remember_hours > 0 && ` · ${row.remember_hours} hours of inactivity`}<br />
                Expires {time(row.expires_at)}
                {row.remember_hours > 0 && ` · Sign in again by ${time(row.reauthenticate_at)}`}
              </p>
            </div>
            {!here && selected !== row.device_id && <button className={button} type="button" disabled={busy}
              aria-label={`Sign out ${row.label} signed in ${time(row.signed_in_at)}`}
              onClick={() => { setNotice(''); setSelected(row.device_id); }}>Sign out</button>}
          </div>
          {!here && selected === row.device_id && <div className="flex flex-wrap items-center gap-2">
            <p>End this browser session now?</p>
            <button type="button" className={button} disabled={busy} onClick={() => revoke(row)}>Confirm sign out</button>
            <button type="button" className={button} disabled={busy} onClick={() => setSelected('')}>Cancel</button>
          </div>}
          {here && <details>
            <summary className="cursor-pointer text-sky-700 hover:underline dark:text-sky-300">Change sign-in duration</summary>
            <form className="mt-3" action="/auth/login" method="post" onSubmit={e => {
              if (!sameSession(currentAuth.current)) { e.preventDefault(); setError('Your sign-in changed. Refresh the device list.'); }
            }}>
              <input type="hidden" name="next" value="/profile" />
              <RememberDevice initialHours={row.remember_hours} />
              <button type="submit" className={button}>Sign in again to apply</button>
            </form>
          </details>}
        </div>;
      })}
    </div>}
  </section>;
}

function sameSession(csrf: string) {
  const headers = uiAuthHeaders();
  return !!csrf && !headers.Authorization && csrf === headers['X-PCP-CSRF'];
}
