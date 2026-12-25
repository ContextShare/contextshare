'use client';

import { useEffect, useState, type FormEvent } from 'react';
import type { SmtpSettings } from '@/lib/notification-types';
import { NotificationProblem, useNotificationApi, type NotificationApi } from './client';
import { button, input, muted, primary, warning } from './styles';

export function SmtpSettingsPanel() {
  const api = useNotificationApi('smtp');
  return <section aria-labelledby="smtp-heading" className="min-w-0 space-y-5">
    <h1 id="smtp-heading" className="text-xl font-semibold">Outgoing email</h1>
    {api ? <Sender api={api} /> : <p role="alert" className={warning}>Session changed. Reload to manage the SMTP sender.</p>}
  </section>;
}

function Sender({ api }: { api: NotificationApi }) {
  const [current, setCurrent] = useState<SmtpSettings>();
  const [revision, setRevision] = useState(0);
  const [mode, setMode] = useState<'view' | 'edit' | 'remove'>('view');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api<SmtpSettings>('smtp', 'GET', undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setCurrent(data);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Cannot display the SMTP sender. The settings request failed.');
    });
    return () => controller.abort();
  }, [api, revision]);

  function select(next: typeof mode) {
    setMode(next);
    setError('');
    setStatus('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const remove = mode === 'remove';
    const fields = new FormData(event.currentTarget);
    const port = Number(fields.get('port'));
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await api('smtp', remove ? 'DELETE' : 'PUT', remove ? undefined : {
        host: fields.get('host'), port, tls: port === 465 ? 'implicit' : 'starttls',
        username: fields.get('username'), password: fields.get('password'), sender: fields.get('sender'),
      });
      setStatus(remove ? 'SMTP sender removed.' : 'SMTP sender saved.');
      setMode('view');
      setCurrent(undefined);
      setRevision(value => value + 1);
    } catch (failure) {
      setError(failure instanceof NotificationProblem ? failure.message :
        'The SMTP server settings request failed. Reload to check the saved sender before retrying.');
    } finally { setBusy(false); }
  }

  return <div className="max-w-2xl space-y-4 rounded-xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-700 dark:bg-slate-900">
    <h2 className="text-base font-semibold">Site SMTP sender</h2>
    {status && <p role="status" className="text-emerald-700 dark:text-emerald-300">{status}</p>}
    {!current && !error && <p role="status" className={muted}>Loading SMTP settings…</p>}
    {current && (current.configured && mode === 'view' ? <>
      {current.host ? <>
        <p className="font-medium">{current.sender}</p>
        <p className={muted}>{current.host} · {current.tls === 'implicit' ? 'TLS' : 'STARTTLS'} · {current.port}</p>
        {!current.smtp_hosts.includes(current.host) &&
          <p role="alert" className={warning}>Email delivery is unavailable. The saved SMTP host is no longer allowed.</p>}
      </> : <p role="alert" className={warning}>Email delivery is unavailable. The saved SMTP credentials could not be read.</p>}
      <div className="flex flex-wrap gap-2">
        <button className={button} type="button" onClick={() => select('edit')}>Replace sender</button>
        <button className={button + ' !text-rose-700 dark:!text-rose-300'} type="button" onClick={() => select('remove')}>Remove sender</button>
      </div>
    </> : <form onSubmit={submit}>
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        {mode === 'remove' ? <p>Remove {current.sender ?? 'the sender'} and stop email delivery for everyone?</p> : <>
          {current.configured && <p className={muted}>Replacing the sender cancels queued mail and expires pending verification codes.</p>}
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block min-w-0 font-medium">SMTP host
              <select name="host" defaultValue={current.host && current.smtp_hosts.includes(current.host) ? current.host : ''}
                className={input} required>
                <option value="">Select a host</option>
                {current.smtp_hosts.map(item => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            <label className="block font-medium">Encryption and port
              <select name="port" defaultValue={current.port ?? 465} className={input}>
                <option value="465">TLS · 465</option>
                <option value="587">STARTTLS · 587</option>
              </select>
            </label>
          </div>
          <label className="block font-medium">Sender email
            <input className={input} name="sender" type="email" defaultValue={current.sender ?? ''} required maxLength={254} autoComplete="off" spellCheck={false} />
          </label>
          <label className="block font-medium">SMTP username
            <input className={input} name="username" required maxLength={512} autoComplete="off" spellCheck={false} />
          </label>
          <label className="block font-medium">SMTP password
            <input className={input} name="password" type="password" required maxLength={512} autoComplete="new-password" />
          </label>
        </>}
        <div className="flex flex-wrap gap-2">
          <button className={mode === 'remove' ? primary + ' !bg-rose-700 !text-white' : primary} type="submit">
            {mode === 'remove' ? 'Confirm removal' : 'Save sender'}
          </button>
          {current.configured && <button type="button" className={button} onClick={() => select('view')}>Cancel</button>}
        </div>
      </fieldset>
    </form>)}
    {error && <div role="alert" className={warning}>{error}{' '}
      {!current && <button type="button" className={button} onClick={() => setRevision(value => value + 1)}>Retry</button>}
    </div>}
  </div>;
}
