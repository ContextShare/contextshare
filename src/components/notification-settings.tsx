'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Bell, Inbox, Mail, Plus, Smartphone, X } from 'lucide-react';
import type { BarkDevice, NotificationEvent, NotificationsProviders } from '@/lib/notification-types';
import { NotificationHistory } from './notification-history';
import { inboxChange, NotificationProblem, useNotificationApi, type NotificationApi } from './notifications/client';
import { EventChoices, SubscriptionSummary } from './notifications/events';
import { SettingsInbox } from './notifications/inbox';
import { ProviderDialog } from './notifications/provider-dialog';
import { button as BUTTON, primary as PRIMARY, input as INPUT, dialog as DIALOG, muted, note, warning } from './notifications/styles';

const card = 'min-w-0 space-y-3 rounded-lg border border-slate-200 bg-white p-3 sm:p-4 dark:border-slate-700 dark:bg-slate-900';
const heading = 'flex flex-wrap items-center gap-2 font-semibold text-slate-950 dark:text-white';

export function NotificationSettingsPanel() {
  const api = useNotificationApi();
  return <section aria-labelledby="notification-settings-heading" className="min-w-0 space-y-5 text-slate-950 dark:text-slate-100 [overflow-wrap:anywhere]">
    <div>
      <h1 id="notification-settings-heading" className="flex items-center gap-2 text-xl font-semibold">
        <Bell aria-hidden size={20} />Notifications
      </h1>
      <p className={muted + ' mt-1'}>Choose events separately for your inbox, email and each Bark device.</p>
    </div>
    {api ? <Settings api={api} /> : <p role="alert" className={warning}>Session changed. Reload to view notification settings.</p>}
  </section>;
}

function Settings({ api }: { api: NotificationApi }) {
  const [snapshot, setSnapshot] = useState<{ revision: number; data: NotificationsProviders }>();
  const [provider, setProvider] = useState<'smtp' | 'web'>();
  const [selected, setSelected] = useState<BarkDevice | 'new'>();
  const [revision, setRevision] = useState(0);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [error, setError] = useState(false);
  const [status, setStatus] = useState('');
  const [showInbox, setShowInbox] = useState(false);
  const providers = snapshot?.data;
  const refreshing = !!snapshot && snapshot.revision !== revision;

  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    api<NotificationsProviders>('providers', 'GET', undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setSnapshot({ revision, data });
    }).catch(() => {
      if (controller.signal.aborted) return;
      setSnapshot(undefined);
      setProvider(undefined);
      setSelected(undefined);
      setError(true);
    });
    return () => controller.abort();
  }, [api, revision]);

  function saved(message: string) {
    setProvider(undefined);
    setStatus(message);
    setRevision(value => value + 1);
    setHistoryRevision(value => value + 1);
    window.dispatchEvent(new Event(inboxChange));
  }
  function tested() { setHistoryRevision(value => value + 1); }
  // A dialog copies its initial selections once. Keep its trigger focusable
  // when it closes, but wait for the saved revision before opening another.
  function editor(open: () => void) {
    return {
      'aria-disabled': refreshing,
      onClick: () => {
        if (refreshing) return;
        setStatus('');
        open();
      },
    };
  }
  const editButton = BUTTON + ' aria-disabled:cursor-wait aria-disabled:opacity-50';
  const smtp = providers?.smtp;
  const devices = providers?.bark.devices;
  return <>
    {status && providers && <p role="status" className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
      {refreshing ? 'Refreshing saved notification settings…' : status}
    </p>}
    {error ? <div className={warning} role="alert">{status
      ? 'Your changes were saved, but the updated provider list could not be loaded.'
      : 'Notification settings are unavailable because the provider list could not be loaded.'}{' '}
      <button className={BUTTON} onClick={() => setRevision(value => value + 1)} type="button">Retry providers</button>
    </div> : !providers && <p role="status" className={muted}>Loading providers…</p>}
    {providers && smtp && devices && <div className="grid min-w-0 gap-3 lg:grid-cols-2">
      <section className={card + ' lg:col-span-2'} aria-label="Bark">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className={heading}><Smartphone aria-hidden size={18} />Bark</h2>
            <p className={note}>{devices.length ? devices.length + (devices.length === 1 ? ' device' : ' devices') : 'Not configured'}</p>
          </div>
          <button type="button" {...editor(() => setSelected('new'))} className={editButton}>
            <Plus aria-hidden size={15} />Add device
          </button>
        </div>
        {!devices.length && <p className={muted}>Add a device with its Bark key to receive push notifications.</p>}
        {!!devices.length && <ul className="divide-y divide-slate-200 dark:divide-slate-700">
          {devices.map(device => <li key={device.id} className="flex items-start justify-between gap-2 py-3 last:pb-0">
            <div className="min-w-0">
              <p className="font-semibold">{device.nickname}</p>
              {!device.subscriptions.length && <p className={note}>Disabled</p>}
              <SubscriptionSummary events={device.subscriptions} />
            </div>
            <button type="button" aria-label={`Edit ${device.nickname}`} {...editor(() => setSelected(device))}
              className={editButton + ' shrink-0'}>Edit</button>
          </li>)}
        </ul>}
      </section>
      <section className={card + ' flex flex-col items-start'} aria-label="In-app inbox">
        <h2 className={heading}><Inbox aria-hidden size={18} />In-app inbox</h2>
        <p className={muted}>{providers.web.subscriptions.length ? 'View new notifications from the bell beside your account.' :
          'Disabled. Select events to receive them in the bell menu.'}</p>
        <div className="grow"><SubscriptionSummary events={providers.web.subscriptions} /></div>
        <button type="button" className={editButton} {...editor(() => setProvider('web'))}>Inbox settings</button>
      </section>
      <section className={card + ' flex flex-col items-start'} aria-label="Email (SMTP)">
        <h2 className={heading}><Mail aria-hidden size={18} />Email (SMTP)</h2>
        <div className={muted}>
          <p>{!smtp.account_email_available ? 'Disabled. Add an email to your sign-in account.' :
            !smtp.configured ? 'Not configured. Connect an outgoing mail server.' :
              !smtp.host || !providers.smtp_hosts.includes(smtp.host) ? 'Disabled. Replace the saved connection in Email settings.' :
              !smtp.verified ? 'Disabled. Verify your account email before enabling delivery.' :
                smtp.enabled ? 'Enabled · Verified' : 'Disabled · Verified'}</p>
          {smtp.host && <p className={note}>{smtp.host} · {smtp.port} · {smtp.tls === 'implicit' ? 'TLS' : 'STARTTLS'}</p>}
        </div>
        <div className="grow"><SubscriptionSummary events={smtp.subscriptions}
          enabled={smtp.enabled && smtp.account_email_available && smtp.verified} /></div>
        <button type="button" className={editButton} {...editor(() => setProvider('smtp'))}>Email settings</button>
      </section>
      {provider && <ProviderDialog api={api} provider={provider} providers={providers} close={() => setProvider(undefined)}
        changed={saved} tested={tested} />}
      {selected && <DeviceDialog api={api} device={selected === 'new' ? undefined : selected}
        onSave={device => { setSelected(device); saved('Bark device saved.'); }}
        onRemove={() => { setSelected(undefined); saved('Bark device removed.'); }}
        onClose={() => setSelected(undefined)} onTest={tested} />}
    </div>}
    <section aria-labelledby="recent-notifications-heading" className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="recent-notifications-heading" className="font-semibold">Recent notifications</h2>
        <div role="group" aria-label="Notification activity" className="flex flex-wrap gap-1">
          <button className={showInbox ? BUTTON : PRIMARY} type="button" aria-pressed={!showInbox}
            onClick={() => setShowInbox(false)}>Deliveries</button>
          <button className={showInbox ? PRIMARY : BUTTON} type="button" aria-pressed={showInbox}
            onClick={() => setShowInbox(true)}>Inbox</button>
        </div>
      </div>
      {showInbox ? <SettingsInbox api={api} /> : <NotificationHistory api={api} revision={historyRevision} />}
    </section>
  </>;
}

type DialogProps = {
  api: NotificationApi;
  device?: BarkDevice;
  onSave: (device: BarkDevice) => void;
  onRemove: (device: BarkDevice) => void;
  onClose: () => void;
  onTest: () => void;
};

function DeviceDialog({ api, device, onSave, onRemove, onClose, onTest }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const [nickname, setNickname] = useState(device?.nickname ?? '');
  const [subscriptions, setSubscriptions] = useState<NotificationEvent[]>(device?.subscriptions ?? []);
  const [deviceKey, setDeviceKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [historyRevision, setHistoryRevision] = useState(0);
  const url = device ? `devices/${encodeURIComponent(device.id)}` : 'devices';

  useEffect(() => {
    const element = dialog.current!;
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

  async function update(action: 'save' | 'test' | 'remove') {
    if (busy) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const result = await api<{ device: BarkDevice }>(action === 'test' ? `${url}/test` : url,
        action === 'remove' ? 'DELETE' : action === 'save' && device ? 'PUT' : 'POST',
        action === 'save' ? { nickname, subscriptions, device_key: deviceKey.trim() || undefined } : undefined);
      if (action === 'save') {
        setDeviceKey('');
        setNickname(result.device.nickname);
        setSubscriptions(result.device.subscriptions);
        onSave(result.device);
        setStatus('Bark device saved.');
      } else if (action === 'remove' && device) {
        onRemove(device);
      } else if (action === 'test') {
        setStatus('Test notification sent. Bark accepted the request.');
      }
    } catch (failure) {
      setError(failure instanceof NotificationProblem ? failure.message : action === 'test'
        ? 'Bark did not confirm the test. Check the saved key and delivery history.'
        : 'Bark settings could not confirm the change. Refresh the device list before retrying.');
    } finally {
      if (action === 'test') {
        setHistoryRevision(value => value + 1);
        onTest();
      }
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void update('save');
  }

  return <dialog ref={dialog} aria-labelledby="bark-device-heading"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
    className={DIALOG}>
    <div className="mb-4 flex items-start justify-between gap-3">
      <h2 id="bark-device-heading" className="break-words text-lg font-semibold">{device ? `Edit ${device.nickname}` : 'Add Bark device'}</h2>
      <button type="button" disabled={busy} onClick={onClose} aria-label="Close Bark device settings" className={`${BUTTON} shrink-0`}>
        <X size={16} />
      </button>
    </div>
    <div ref={feedback}>
      {error && <p role="alert" className="mb-3 text-sm text-rose-700 dark:text-rose-300">{error}</p>}
      {status && <p role="status" className="mb-3 text-sm text-emerald-700 dark:text-emerald-300">{status}</p>}
    </div>
    <form onSubmit={save}>
      <fieldset disabled={busy || confirmRemove} className="min-w-0 space-y-4">
        <label className="block text-sm font-medium">
          Device nickname
          <input required maxLength={60} value={nickname} onChange={event => setNickname(event.target.value)} placeholder="e.g. Work iPhone" className={INPUT} />
        </label>
        <label className="block text-sm font-medium">
          {device ? 'Replace Bark device key' : 'Bark device key'}
          <input type="password" autoComplete="off" required={!device} minLength={8} maxLength={128} pattern="[a-zA-Z0-9_\-]{8,128}" value={deviceKey} onChange={event => setDeviceKey(event.target.value)}
            placeholder={device ? 'Leave blank to keep the saved key' : 'Copy the key from the Bark app'} className={INPUT} />
        </label>
        <EventChoices events={subscriptions} change={setSubscriptions} />
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={PRIMARY}>Save device</button>
          {device && <>
            <button type="button" onClick={() => void update('test')} className={BUTTON}>Send test to saved key</button>
            <button type="button" onClick={() => setConfirmRemove(true)} className="rounded-md px-3 py-1.5 text-sm font-medium text-rose-700 disabled:opacity-50 dark:text-rose-300">Remove device</button>
          </>}
        </div>
      </fieldset>
    </form>
    {confirmRemove && <div className="mt-3 rounded-md border border-rose-200 p-3 text-sm dark:border-rose-900">
      <p>Remove {device?.nickname} and cancel its queued notifications?</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => void update('remove')} className="rounded-md bg-rose-700 px-3 py-1.5 font-medium text-white disabled:opacity-50">Confirm removal</button>
        <button type="button" disabled={busy} onClick={() => setConfirmRemove(false)} className={BUTTON}>Cancel</button>
      </div>
    </div>}
    {device && <NotificationHistory api={api} deviceId={device.id} revision={historyRevision} />}
  </dialog>;
}
