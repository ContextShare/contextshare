import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { NotificationsProviders } from '@/lib/notification-types';
import { NotificationHistory } from '../notification-history';
import { NotificationProblem, type NotificationApi } from './client';
import { EventChoices } from './events';
import { button, dialog, input, muted, primary, warning } from './styles';

export type Editor = { provider: 'web' } | { provider: 'bark' | 'smtp'; id?: string };
type Props = {
  api: NotificationApi;
  editor: Editor;
  providers: NotificationsProviders;
  close: () => void;
  changed: (message: string, reopen?: Editor) => void;
  tested: () => void;
};

const check = 'flex min-h-9 items-center gap-2 font-medium';
const danger = button + ' !text-rose-700 dark:!text-rose-300';

export function ProviderDialog({ api, editor, providers, close, changed, tested }: Props) {
  const { provider } = editor;
  const bark = provider === 'bark';
  const email = provider === 'smtp';
  const id = editor.provider === 'web' ? 'web' : editor.id;
  const device = bark ? providers.bark.devices.find(item => item.id === id) : undefined;
  const recipient = email ? providers.smtp.subscribers.find(item => item.id === id) : undefined;
  const subscriber = device ?? recipient;
  const previous = provider === 'web' ? providers.web : subscriber;
  const [nickname, setNickname] = useState(subscriber?.nickname ?? '');
  const [target, setTarget] = useState(recipient?.target ?? '');
  const [deviceKey, setDeviceKey] = useState('');
  const [events, setEvents] = useState(previous?.subscriptions ?? providers.defaults.subscriptions);
  const [follow, setFollow] = useState(previous?.follow_defaults ?? true);
  const [enabled, setEnabled] = useState(previous?.enabled ?? !email);
  const [justVerified, setJustVerified] = useState(false);
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [history, setHistory] = useState(false);
  const verifyForm = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const enableDelivery = useRef<HTMLInputElement>(null);
  const sameTarget = email ? target.trim() === recipient?.target : !deviceKey;
  const verified = !email || (sameTarget && (justVerified || !!recipient?.verified));
  const canSend = sameTarget && (bark || providers.smtp.configured);
  const heading = provider === 'web' ? 'In-app' : subscriber ? 'Customize ' + subscriber.nickname :
    bark ? 'Add Bark device' : 'Add email recipient';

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
  useEffect(() => {
    if (justVerified) enableDelivery.current?.focus();
  }, [justVerified]);

  function dismiss() {
    if (busy) return;
    if (justVerified) changed('Email verified.');
    else close();
  }

  async function update(action: 'save' | 'test' | 'verify' | 'remove', code?: FormDataEntryValue | null) {
    if (busy) return;
    const url = device ? 'devices/' + encodeURIComponent(device.id) : 'devices';
    setBusy(true);
    setError('');
    setStatus('');
    try {
      if (action === 'remove' && subscriber) {
        await api(bark ? url : 'providers?provider=smtp&id=' + encodeURIComponent(subscriber.id), 'DELETE');
        changed(bark ? 'Bark device removed.' : 'Email recipient removed.');
      } else if (action === 'verify' && recipient) {
        await api('providers/verify', 'POST', { id: recipient.id, code });
        // Verification is independent of unsaved nickname and event edits.
        setJustVerified(true);
        setStatus('Email verified. Enable delivery when ready.');
      } else if (action === 'test') {
        if (bark) {
          await api(url + '/test', 'POST');
          setStatus('Bark accepted the test notification.');
        } else {
          const sent = await api<{ verification_required: boolean }>('providers/test', 'POST', { provider, id });
          setStatus(sent.verification_required ? 'Verification code sent. It expires in 10 minutes.' : 'Test email accepted by the server.');
        }
      } else if (action === 'save') {
        const preferences = {
          enabled: enabled && verified, follow_defaults: follow,
          subscriptions: follow ? providers.defaults.subscriptions : events,
        };
        if (bark) {
          await api(url, device ? 'PUT' : 'POST', { ...preferences, nickname: nickname.trim(), device_key: deviceKey.trim() || undefined });
          changed('Bark device saved.');
        } else if (email) {
          const result = await api<{ id: string }>('providers', 'PUT', {
            provider, id, nickname: nickname.trim(), target: target.trim(), ...preferences,
          });
          changed('Email recipient saved.', !sameTarget && providers.smtp.configured ? { provider, id: result.id } : undefined);
        } else {
          await api('providers', 'PUT', { provider, ...preferences });
          changed('In-app settings saved.');
        }
      }
    } catch (failure) {
      setError(failure instanceof NotificationProblem ? failure.message : action === 'test'
        ? 'The notification service could not confirm delivery. Check the saved target and delivery history.'
        : action === 'verify' ? 'Email verification failed. Check the code or request a new one.'
        : 'The notification settings request failed. Reload to check saved changes before retrying.');
    } finally {
      if (action === 'test') tested();
      setBusy(false);
    }
  }

  function showHistory(open: boolean) {
    setHistory(open);
    if (modal.current) modal.current.scrollTop = 0;
  }

  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void update('verify', new FormData(event.currentTarget).get('code'));
  }

  return <dialog ref={modal} className={dialog} aria-labelledby="pcp-provider-heading"
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <div className="sticky -top-4 z-10 mb-3 space-y-2 bg-white pb-1 sm:-top-5 dark:bg-slate-900">
      <div className="flex items-start justify-between gap-3">
        <h2 id="pcp-provider-heading" className="text-lg font-semibold">{heading}</h2>
        <button type="button" disabled={busy} onClick={dismiss} aria-label="Close settings" className={button + ' shrink-0'}>
          <X size={16} aria-hidden />
        </button>
      </div>
      {id && previous && <div role="group" aria-label="Subscriber view" className="flex flex-wrap gap-1">
        <button type="button" disabled={busy} className={history ? button : primary}
          aria-pressed={!history} onClick={() => showHistory(false)}>Settings</button>
        <button type="button" disabled={busy} className={history ? primary : button}
          aria-pressed={history} onClick={() => showHistory(true)}>Delivery history</button>
      </div>}
    </div>
    {history && id && <NotificationHistory api={api} deviceId={id} />}
    <div hidden={history}>
      <div ref={feedback}>
        {error && <p role="alert" className={warning + ' mb-3'}>{error}</p>}
        {status && <p role="status" className="mb-3 text-emerald-700 dark:text-emerald-300">{status}</p>}
      </div>
      {id && !previous ? <p role="alert" className={warning}>Cannot edit this subscriber. It is no longer in your delivery methods.</p> : <>
        {email && !providers.smtp.configured && <p className={muted + ' mb-3'}>An administrator must configure the sender before email can be sent.</p>}
        {/* A verification code submits separately from the recipient and event choices. */}
        {email && <form id={verifyForm} onSubmit={verify} />}
        <form onSubmit={event => { event.preventDefault(); void update('save'); }}>
          <fieldset disabled={busy || remove} className="min-w-0 space-y-3">
            {provider !== 'web' && <div className="grid gap-3 sm:grid-cols-2">
              <label className="block font-medium">{bark ? 'Device name' : 'Recipient name'}
                <input className={input} required maxLength={60} value={nickname} onChange={event => setNickname(event.target.value)} />
              </label>
              {bark && <label className="block font-medium">{device ? 'Replace Bark device key' : 'Bark device key'}
                <input className={input} type="password" autoComplete="off" required={!device} minLength={8} maxLength={128}
                  pattern="[a-zA-Z0-9_\-]{8,128}" value={deviceKey} onChange={event => setDeviceKey(event.target.value)}
                  placeholder={device?.target} />
              </label>}
              {email && <label className="block font-medium">Email address
                <input className={input} type="email" autoComplete="off" spellCheck={false} required maxLength={254}
                  value={target} onChange={event => setTarget(event.target.value)} />
              </label>}
            </div>}
            {email && recipient && !sameTarget && <p className={muted}>Changing the address pauses delivery until you verify it.</p>}
            {recipient && !verified && canSend && !remove && <div className="flex flex-wrap items-end gap-2">
              <button className={button + ' w-full sm:w-auto'} type="button" onClick={() => void update('test')}>Send verification code</button>
              <label className="min-w-0 flex-1 basis-32 font-medium">Verification code
                <input form={verifyForm} name="code" className={input} required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} />
              </label>
              <button form={verifyForm} type="submit" className={button}>Verify email</button>
            </div>}
            <div className="flex flex-wrap gap-x-5">
              <label className={check}>
                <input ref={enableDelivery} type="checkbox" className="h-4 w-4 accent-sky-600" checked={enabled && verified}
                  disabled={!verified} onChange={event => setEnabled(event.target.checked)} />
                Enable delivery
              </label>
              <label className={check}>
                <input type="checkbox" className="h-4 w-4 accent-sky-600" checked={follow} onChange={event => setFollow(event.target.checked)} />
                Follow default subscriptions
              </label>
              {!follow && <div className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-1 dark:border-slate-700">
                <EventChoices events={events} change={setEvents} />
              </div>}
            </div>
            <div className="flex flex-wrap gap-2">
              <button className={primary} type="submit">{bark ? 'Save device' : email ? 'Save recipient' : 'Save in-app settings'}</button>
              {subscriber && verified && <button className={button} type="button" disabled={!canSend} onClick={() => void update('test')}>Send test</button>}
              {subscriber && <button type="button" className={danger} onClick={() => setRemove(true)}>Remove</button>}
            </div>
          </fieldset>
        </form>
        {remove && subscriber && <div className="mt-3 space-y-2 rounded-lg border border-rose-200 p-3 dark:border-rose-900">
          <p>Remove {subscriber.nickname} and cancel its queued notifications?</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={danger} disabled={busy} onClick={() => void update('remove')}>Confirm removal</button>
            <button type="button" className={button} disabled={busy} onClick={() => setRemove(false)}>Cancel</button>
          </div>
        </div>}
      </>}
    </div>
  </dialog>;
}
