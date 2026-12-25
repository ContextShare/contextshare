'use client';

import { useEffect, useState } from 'react';
import { Inbox, Mail, Plus, Smartphone } from 'lucide-react';
import type { NotificationEvent, NotificationSubscription, NotificationsProviders } from '@/lib/notification-types';
import { NotificationHistory } from './notification-history';
import { inboxChange, NotificationProblem, useNotificationApi, type NotificationApi } from './notifications/client';
import { EventChoices } from './notifications/events';
import { SettingsInbox } from './notifications/inbox';
import { ProviderDialog, type Editor } from './notifications/provider-dialog';
import { button, primary, muted, note, warning } from './notifications/styles';

const panel = 'min-w-0 rounded-xl border border-slate-200 bg-white p-3 sm:p-4 dark:border-slate-700 dark:bg-slate-900';
const row = 'flex min-w-0 flex-wrap items-center justify-between gap-2';
const heading = 'flex items-center gap-2 font-medium';
const editButton = button + ' aria-disabled:cursor-wait aria-disabled:opacity-50';

export function NotificationSettingsPanel() {
  const api = useNotificationApi();
  return <section aria-labelledby="notification-settings-heading" className="min-w-0 space-y-5 text-slate-950 dark:text-slate-100 [overflow-wrap:anywhere]">
    <h1 id="notification-settings-heading" className="text-xl font-semibold">Notifications</h1>
    {api ? <Settings api={api} /> : <p role="alert" className={warning}>Session changed. Reload to view notification settings.</p>}
  </section>;
}

function Subscription({ settings }: { settings: NotificationSubscription & { verified?: boolean } }) {
  const state = settings.verified === false ? 'Unverified' : !settings.enabled ? 'Paused' : !settings.subscriptions.length ? 'No events' : '';
  return <span className={note}>
    {settings.follow_defaults ? 'Defaults' : 'Custom'}
    {state && <span className="font-medium text-amber-800 dark:text-amber-300"> · {state}</span>}
  </span>;
}

function Settings({ api }: { api: NotificationApi }) {
  const [snapshot, setSnapshot] = useState<{ revision: number; data: NotificationsProviders }>();
  const [editing, setEditing] = useState<Editor>();
  const [draft, setDraft] = useState<NotificationEvent[]>();
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<{ message: string; section: 'defaults' | 'methods' }>();
  const [showInbox, setShowInbox] = useState(false);
  const providers = snapshot?.data;
  const refreshing = !!snapshot && snapshot.revision !== revision;
  const locked = refreshing || saving;
  const feedback = status && <span role="status" className="text-sm text-emerald-700 dark:text-emerald-300">
    {refreshing ? 'Refreshing saved notification settings…' : status.message}
  </span>;

  useEffect(() => {
    if (!status || !providers || refreshing) return;
    const timer = window.setTimeout(() => setStatus(undefined), 5000);
    return () => window.clearTimeout(timer);
  }, [status, providers, refreshing]);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api<NotificationsProviders>('providers', 'GET', undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setSnapshot({ revision, data });
    }).catch(() => {
      if (controller.signal.aborted) return;
      setSnapshot(undefined);
      setEditing(undefined);
      setError('The notification provider list could not be loaded.');
    });
    return () => controller.abort();
  }, [api, revision]);

  function saved(message: string, reopen?: Editor) {
    setEditing(reopen);
    setStatus({ message, section: editing ? 'methods' : 'defaults' });
    setRevision(value => value + 1);
    setHistoryRevision(value => value + 1);
    window.dispatchEvent(new Event(inboxChange));
  }

  async function saveDefaults() {
    if (!draft || locked) return;
    setSaving(true);
    setError('');
    setStatus(undefined);
    try {
      await api('providers', 'PUT', { provider: 'defaults', subscriptions: draft });
      setSnapshot(current => current && {
        ...current, data: { ...current.data, defaults: { subscriptions: draft } },
      });
      setDraft(undefined);
      saved('Subscriptions saved.');
    } catch (failure) {
      setError(failure instanceof NotificationProblem ? failure.message :
        'The notification settings request failed. Reload to check your subscriptions before retrying.');
    } finally { setSaving(false); }
  }

  // Keep the trigger focusable during the refresh, but never open a dialog
  // with stale settings copied from the previous revision.
  function edit(selection: Editor) {
    return {
      'aria-disabled': locked,
      onClick: () => {
        if (locked) return;
        setStatus(undefined);
        setEditing(selection);
      },
    };
  }

  return <>
    {!providers && (error ? <div className={warning} role="alert">
      {status && 'Your changes were saved, but the updated settings are unavailable. '}{error}{' '}
      <button className={button} onClick={() => setRevision(value => value + 1)} type="button">Retry providers</button>
    </div> : <p role="status" className={muted}>Loading notification settings…</p>)}
    {providers && <>
      <section className={panel} aria-labelledby="subscriptions-heading">
        <div className={row + ' mb-2'}>
          <h2 id="subscriptions-heading" className="font-semibold">Subscriptions</h2>
          <div className="flex flex-wrap items-center gap-2">
            {status?.section === 'defaults' && feedback}
            {draft && <button type="button" className={button} disabled={locked}
              onClick={() => { setDraft(undefined); setError(''); }}>Reset</button>}
            <button type="button" className={primary} disabled={locked || !draft} onClick={saveDefaults}>
              {saving ? 'Saving…' : 'Save defaults'}
            </button>
          </div>
        </div>
        <EventChoices disabled={locked} events={draft ?? providers.defaults.subscriptions} change={events => {
          const original = providers.defaults.subscriptions;
          setDraft(original.length === events.length && original.every(event => events.includes(event)) ? undefined : events);
          setStatus(undefined);
          setError('');
        }} />
        {error && <p role="alert" className={warning}>{error}</p>}
      </section>

      <section aria-labelledby="delivery-methods-heading" className={panel}>
        <div className={row + ' mb-1'}>
          <h2 id="delivery-methods-heading" className="font-semibold">Delivery methods</h2>
          {status?.section === 'methods' && feedback}
        </div>
        <div className="divide-y divide-slate-200 text-sm dark:divide-slate-700">
          <section aria-label="In-app" className="space-y-3 py-3">
            <div className={row}>
              <h3 className={heading}><Inbox aria-hidden size={17} />In-app</h3>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-2 sm:gap-4">
                <Subscription settings={providers.web} />
                <button type="button" aria-expanded={showInbox} className={button} onClick={() => setShowInbox(!showInbox)}>Inbox</button>
                <button type="button" className={editButton} aria-label="Customize in-app" {...edit({ provider: 'web' })}>Customize</button>
              </div>
            </div>
            {showInbox && <SettingsInbox api={api} />}
          </section>

          {(['bark', 'smtp'] as const).map(provider => {
            const bark = provider === 'bark';
            const Icon = bark ? Smartphone : Mail;
            const title = bark ? 'Bark' : 'Email';
            const subscribers = bark ? providers.bark.devices : providers.smtp.subscribers;
            return <section key={provider} aria-label={title} className="py-3 last:pb-0">
              <div className={row}>
                <h3 className={heading}><Icon aria-hidden size={17} />{title}</h3>
                <button type="button" {...edit({ provider })} className={editButton}>
                  <Plus aria-hidden size={15} />{bark ? 'Add device' : 'Add recipient'}
                </button>
              </div>
              {!bark && !providers.smtp.configured && <p className={muted + ' mt-2'}>Email delivery is waiting for an administrator to configure the sender.</p>}
              {subscribers.length > 0 && <ul className="mt-1 divide-y divide-slate-100 dark:divide-slate-800">
                {subscribers.map(item => <li key={item.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2 last:pb-0 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(6rem,auto)_auto]">
                  <span className="font-medium">{item.nickname}</span>
                  <span id={'target-' + item.id} className={muted + ' col-start-1 lg:col-auto'}>{item.target}</span>
                  <span className="col-start-1 lg:col-auto"><Subscription settings={item} /></span>
                  <button type="button" className={editButton + ' col-start-2 row-span-3 row-start-1 lg:col-auto lg:row-auto'}
                    aria-label={'Customize ' + item.nickname} aria-describedby={'target-' + item.id}
                    {...edit({ provider, id: item.id })}>Customize</button>
                </li>)}
              </ul>}
            </section>;
          })}
        </div>
      </section>
      {editing && !refreshing && <ProviderDialog api={api} editor={editing} providers={providers}
        close={() => setEditing(undefined)} changed={saved} tested={() => setHistoryRevision(value => value + 1)} />}
    </>}
    <div className={panel}>
      <NotificationHistory api={api} revision={historyRevision} />
    </div>
  </>;
}
