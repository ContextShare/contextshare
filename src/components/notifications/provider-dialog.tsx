import { useEffect, useRef, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { NotificationsProviders } from '@/lib/notification-types';
import { NotificationHistory } from '../notification-history';
import { NotificationProblem, type NotificationApi } from './client';
import { EventChoices } from './events';
import { button, dialog, input, muted, note, primary, warning } from './styles';

type Props = {
  api: NotificationApi;
  provider: 'web' | 'smtp';
  providers: NotificationsProviders;
  close: () => void;
  changed: (message: string) => void;
  tested: () => void;
};

function Connection({ hosts, current }: { hosts: string[]; current: NotificationsProviders['smtp'] }) {
  const [host, setHost] = useState(current.host && hosts.includes(current.host) ? current.host : '');
  return <fieldset className="min-w-0 space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
    <legend className="px-1 font-semibold">Outgoing mail server</legend>
    <label className="block font-medium">SMTP host
      <select name="host" value={host} onChange={event => setHost(event.target.value)} className={input} required>
        <option value="">Select an approved mail server</option>
        {hosts.map(item => <option key={item} value={item}>{item}</option>)}
      </select>
    </label>
    <p className={note}>Ask your administrator to allow another SMTP host.</p>
    <label className="block font-medium">Encryption and port
      <select name="port" defaultValue={current.port ?? 465} className={input}>
        <option value="465">TLS · 465</option>
        <option value="587">STARTTLS · 587</option>
      </select>
    </label>
    <label className="block font-medium">SMTP username
      <input className={input} name="username" required maxLength={512} autoComplete="off" spellCheck={false} />
    </label>
    <label className="block font-medium">SMTP password
      <input className={input} name="password" type="password" required maxLength={512} autoComplete="new-password" />
    </label>
    <p className={note}>Use an app password if your provider requires one. Saved credentials are never displayed.</p>
    <label className="block font-medium">Sender email
      <input className={input} name="sender" type="email" required maxLength={254} autoComplete="off" spellCheck={false} />
    </label>
    <p className={muted}>Saving pauses email delivery until you verify the connection and enable it. Saving does not send a message.</p>
  </fieldset>;
}

export function ProviderDialog({ api, provider, providers, close, changed, tested }: Props) {
  const smtp = providers.smtp;
  const email = provider === 'smtp';
  const [events, setEvents] = useState(providers[provider].subscriptions);
  const [enabled, setEnabled] = useState(smtp.enabled);
  const [replace, setReplace] = useState(false);
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [historyRevision, setHistoryRevision] = useState(0);
  const modal = useRef<HTMLDialogElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const configure = email && (!smtp.configured || replace);
  const usable = smtp.host && providers.smtp_hosts.includes(smtp.host);
  const allowed = !email || smtp.account_email_available;
  useEffect(() => {
    const element = modal.current!;
    const trigger = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (status || error) feedback.current?.scrollIntoView({ block: 'nearest' });
  }, [status, error]);

  async function update(action: 'save' | 'test' | 'verify' | 'remove', fields?: FormData) {
    if (busy) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      if (action === 'remove') {
        await api('providers?provider=smtp', 'DELETE');
        changed('Email provider removed.');
      } else if (action === 'verify') {
        await api('providers/verify', 'POST', { code: fields?.get('code') });
        changed('Email verified. Open email settings to enable delivery.');
      } else if (action === 'test') {
        const sent = await api<{ verification_required: boolean }>('providers/test', 'POST', { provider: 'smtp' });
        setStatus(sent.verification_required ? 'Verification code sent. Check your account email.' : 'Test email accepted by the SMTP server.');
      } else {
        const port = Number(fields?.get('port'));
        const connection = configure ? {
          host: fields?.get('host'), port, tls: port === 465 ? 'implicit' : 'starttls',
          username: fields?.get('username'), password: fields?.get('password'), sender: fields?.get('sender'),
        } : undefined;
        await api('providers', 'PUT', {
          provider, subscriptions: events,
          ...(email ? { enabled: !configure && smtp.verified && enabled, connection } : {}),
        });
        changed(configure ? 'Email saved. Open email settings to send a verification code.' :
          email ? 'Email settings saved.' : 'Inbox subscriptions saved.');
      }
    } catch (failure) {
      setError(failure instanceof NotificationProblem ? failure.message : action === 'test'
        ? 'Email could not be sent. Check the saved server, sender and credentials.'
        : action === 'verify' ? 'Verification failed. Check the code or request a new one.'
        : 'Could not save notification settings. Review your entries and try again.');
    } finally {
      if (action === 'test') {
        setHistoryRevision(value => value + 1);
        tested();
      }
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>, action: 'save' | 'verify') {
    event.preventDefault();
    void update(action, new FormData(event.currentTarget));
  }
  return <dialog ref={modal} className={dialog} aria-labelledby="pcp-provider-heading"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="mb-2 flex items-start justify-between gap-3">
      <h2 id="pcp-provider-heading" className="text-lg font-semibold">{email ? 'Email settings' : 'Inbox settings'}</h2>
      <button type="button" disabled={busy} onClick={close} aria-label="Close provider settings" className={button}><X size={16} /></button>
    </div>
    <div ref={feedback} className="space-y-2">
      {error && <p role="alert" className={warning}>{error}</p>}
      {status && <p role="status" className="text-emerald-700 dark:text-emerald-300">{status}</p>}
    </div>
    {email && <p className={muted + ' my-3'}>{allowed
      ? 'Email goes only to the address on your signed-in account.'
      : 'Your account has no email address. Add one through your sign-in provider, then sign in again.'}</p>}
    {email && smtp.configured && !replace && !remove && <div className="my-3 space-y-3">
      <p className="font-medium">{usable
        ? [smtp.host, smtp.port, smtp.verified ? 'Verified' : 'Needs verification'].join(' · ')
        : 'Saved connection unavailable. Replace the connection to resume email notifications.'}</p>
      <div className="flex flex-wrap gap-2">
        <button className={button} type="button" disabled={busy || !allowed || !usable} onClick={() => void update('test')}>
          {smtp.verified ? 'Send test email' : 'Send verification code'}
        </button>
        <button className={button} type="button" disabled={busy || !allowed} onClick={() => setReplace(true)}>Replace connection</button>
      </div>
      {!smtp.verified && allowed && usable && <form onSubmit={event => submit(event, 'verify')} className="space-y-2">
        <label className="block font-medium">Verification code
          <input name="code" className={input} required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} />
        </label>
        <p className={note}>The six-digit code expires after 10 minutes. Wait a minute before requesting another.</p>
        <button type="submit" className={button} disabled={busy}>Verify email</button>
      </form>}
    </div>}
    {!remove && <form onSubmit={event => submit(event, 'save')}>
      <fieldset disabled={busy || !allowed} className="min-w-0 space-y-4 pt-2">
        {configure && allowed && <Connection hosts={providers.smtp_hosts} current={smtp} />}
        {replace && <button type="button" className={button} onClick={() => setReplace(false)}>Keep saved connection</button>}
        {email && !configure && <label className="flex items-center gap-2 font-medium">
          <input className="h-4 w-4 accent-sky-600" type="checkbox" checked={enabled && smtp.verified}
            disabled={!smtp.verified} onChange={event => setEnabled(event.target.checked)} />Enable email delivery
        </label>}
        <EventChoices events={events} change={setEvents} />
        <div className="flex flex-wrap gap-2">
          <button className={primary} type="submit">{email ? 'Save email settings' : 'Save inbox settings'}</button>
        </div>
      </fieldset>
    </form>}
    {email && smtp.configured && !replace && <div className="mt-3 space-y-2">
      {remove ? <>
        <p>Remove the saved SMTP connection and stop email notifications?</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={busy} onClick={() => setRemove(false)}>Cancel</button>
          <button type="button" className={button + ' !text-rose-700 dark:!text-rose-300'} disabled={busy}
            onClick={() => void update('remove')}>Confirm removal</button>
        </div>
      </> : <button type="button" className={button + ' !text-rose-700 dark:!text-rose-300'} disabled={busy}
        onClick={() => setRemove(true)}>Remove email provider</button>}
      {!remove && <NotificationHistory api={api} deviceId="smtp" revision={historyRevision} />}
    </div>}
  </dialog>;
}
