'use client';

import { useState } from 'react';
import { REMEMBER_HOURS, rememberHours } from '@/lib/browser-retention';

/** Place inside a same-origin POST form to /auth/login. */
export function RememberDevice({ initialHours = 0 }: { initialHours?: number }) {
  const initial = rememberHours(initialHours);
  const [remember, setRemember] = useState(Boolean(initial));
  return <fieldset className="mb-4 space-y-2 text-sm">
    <legend className="sr-only">Sign-in duration</legend>
    <label className="inline-flex cursor-pointer items-center gap-2 font-medium">
      <input type="checkbox" autoComplete="off" checked={remember} onChange={event => setRemember(event.target.checked)}
        className="h-4 w-4 rounded border-slate-300 accent-sky-700" />
      Remember this device
    </label>
    {remember && <label className="flex flex-wrap items-center gap-2">
      Sign out after
      <select className="rounded-md border px-2 py-1 dark:border-slate-700 dark:bg-slate-900"
        name="remember_hours" defaultValue={initial || 72}>
        {REMEMBER_HOURS.map(hours => <option key={hours} value={hours}>{hours} hours</option>)}
      </select>
      of inactivity
    </label>}
    <p className="max-w-prose text-xs leading-5 text-slate-600 dark:text-slate-300">{remember
      ? 'Only use this on a private device. Activity extends your session up to 30 days from sign-in.'
      : 'This sign-in lasts 12 hours. Leave this unchecked on shared devices.'}</p>
  </fieldset>;
}
