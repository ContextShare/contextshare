import { useEffect, useId, useRef, useState } from 'react';
import { useDialog } from '../use-dialog';
import { X } from 'lucide-react';
import { button, control, divider, focus, link, panel, primary, quiet } from '@cdk/styles';
import { SettingHelp, SettingRow } from '../setting-row';
import { canConfigure, connectionStatus, when, type Change, type Connection, type Instance, type Session } from './connection';

function Heading({ label, help }: { label: string; help: string }) {
  return <h3 className="relative flex items-center font-semibold">{label}<SettingHelp label={label} help={help} /></h3>;
}

function Details({ row, sessions }: { row: Instance; sessions: Session[] }) {
  const scope = row.session_id ? sessions.find(s => s.id === row.session_id)?.title || row.session_id : null;
  const permission = row.purpose === 'resume' ? 'Read selected transcript' : scope ? 'Upload transcripts' :
    'Resume your sessions and upload to sessions registered on this device';
  return <section>
    <Heading label="Connection details" help="The connection and device IDs stay fixed when you change a name. Last contact records a check-in. Last sync requires a confirmed upload." />
    <dl className="mt-1 grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
      <div><dt className={quiet}>Instance ID</dt><dd className="font-mono text-xs">{row.id}</dd></div>
      <div><dt className={quiet}>Device ID</dt><dd className="font-mono text-xs">{row.device_id}</dd></div>
      <div><dt className={quiet}>Status</dt><dd>{connectionStatus(row)}</dd></div>
      <div><dt className={quiet}>Expires</dt><dd>{when(row.expires_at)}</dd></div>
      <div><dt className={quiet}>Last contact</dt><dd>{when(row.last_seen_at)}</dd></div>
      <div><dt className={quiet}>Last confirmed sync</dt><dd>{when(row.last_confirmed_sync_at)}</dd></div>
      <div><dt className={quiet}>Client</dt><dd>{[row.client_type, row.report.plugin_version, row.report.agent_version].filter(Boolean).join(' · ')}</dd></div>
      <div><dt className={quiet}>Pending sync failures</dt><dd>{row.report.sync_pending ?? 0}</dd></div>
      {!row.revoked && <div className="sm:col-span-2"><dt className={quiet}>Access</dt><dd>{permission}{scope && <> · {scope}</>}</dd></div>}
    </dl>
  </section>;
}

type Props = {
  row: Connection;
  disconnect: boolean;
  busy: boolean;
  error: string;
  sessions: Session[];
  close: () => void;
  save: (change: Change) => void;
  authorize: (sessionId: string, nativeId: string) => void;
};

export function ConnectionDialog({ row, disconnect, sessions, busy, error, close, save, authorize }: Props) {
  const dialog = useDialog(close, busy);
  const alert = useRef<HTMLParagraphElement>(null);
  const title = useId();
  const [reporting, setReporting] = useState(false);
  const browser = 'provider' in row;
  const [enabled, setEnabled] = useState(!browser && row.desired_config.sync_enabled);
  const [interval, setIntervalText] = useState(browser ? '' : String(row.desired_config.poll_seconds));
  const editable = canConfigure(row);
  const heading = disconnect ? 'Disconnect' : reporting ? 'Activity reports' : editable ? 'Edit connection' : 'Connection details';

  useEffect(() => { if (error) alert.current?.scrollIntoView({ block: 'nearest' }); }, [error]);

  return <dialog {...dialog} aria-labelledby={title}
    className={panel + ' !m-auto max-h-[90dvh] w-[min(36rem,94vw)] space-y-4 overflow-y-auto overscroll-contain p-4 text-sm text-slate-950 shadow-xl backdrop:bg-slate-950/50 [overflow-wrap:anywhere] sm:p-6 dark:text-slate-50'}>
    <header className="flex items-start justify-between gap-2">
      <div><h2 id={title} className="text-lg font-semibold">{heading} <span className="sr-only">for {row.label}</span></h2>
        <p className={quiet}>{row.label}</p></div>
      <button type="button" aria-label="Close" className={button} disabled={busy} onClick={close}><X size={16} aria-hidden /></button>
    </header>
    {error && <p ref={alert} role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
    {disconnect ? <>
      {browser ? <>
        <p>Stop imports from this {row.name} connection? Imported conversations will stay in ContextShare.</p>
        <p className={quiet}>Created {when(row.created)} · Last used {when(row.last_seen_at)}</p>
      </> : <>
        <p>Disconnect this device? It will lose access to its sessions. Existing transcripts will stay in ContextShare.</p>
        <p className={quiet}>Device ID <code>{row.device_id}</code></p>
      </>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={button} disabled={busy} onClick={close}>Cancel</button>
        <button type="button" disabled={busy} className={'min-h-10 rounded-lg bg-red-700 px-3 font-medium text-white hover:bg-red-800 disabled:opacity-50' + focus}
          onClick={() => save({ revoke: true })}>Confirm disconnect</button>
      </div>
    </> : browser ? <section>
      <Heading label={row.name + ' · Web plugin'} help="Last used records an accepted import request. Open Sync in the chat to check individual conversation receipts." />
      <dl className="mt-2 grid gap-3 sm:grid-cols-2">
        <div><dt className={quiet}>Access</dt><dd>Import only</dd></div>
        <div><dt className={quiet}>Status</dt><dd>{connectionStatus(row)}</dd></div>
        <div><dt className={quiet}>Created</dt><dd>{when(row.created)}</dd></div>
        <div><dt className={quiet}>Expires</dt><dd>{when(row.expires_at)}</dd></div>
        <div><dt className={quiet}>Last used</dt><dd>{when(row.last_seen_at)}</dd></div>
        <div><dt className={quiet}>Connection ID</dt><dd className="font-mono text-xs">{row.id}</dd></div>
      </dl>
    </section> : reporting ? <form className="space-y-4" onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      authorize(String(fields.get('session')), String(fields.get('uuid')).trim());
    }}>
      <Heading label="Codex activity reports" help="Use a dedicated UUID for reporting. Register a new recording session with a different UUID." />
      <p>This connection can report activity and completed turns for up to 24 hours. The original device keeps control of uploads and Approval. To continue work elsewhere, resume in a new session.</p>
      <label className="block">Session
        <select required name="session" className={control + ' mt-1 w-full'} disabled={busy}>
          <option value="">Select session</option>
          {sessions.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
      </label>
      <label className="block">Reporting Codex session UUID
        <input required name="uuid" className={control + ' mt-1 w-full'} disabled={busy} autoComplete="off" spellCheck={false} />
      </label>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={button} disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" className={primary} disabled={busy}>Allow activity reports</button>
      </div>
    </form> : <>
      <Details row={row} sessions={sessions} />
      {editable && <form className={'space-y-2 border-t pt-3 ' + divider} onSubmit={event => {
        event.preventDefault();
        save({ config: { ...row.desired_config, poll_seconds: Number(interval), sync_enabled: enabled } });
      }}>
        <Heading label="Sync settings" help="The client applies these settings at its next check-in. Model and reasoning preferences stay on the device." />
        <SettingRow label="Check interval (seconds)" help="How often the client checks for settings. Choose a whole number from 30 to 300 seconds.">
          <input aria-label="Check interval (seconds)" type="number" required min={30} max={300} step={1} disabled={busy}
            className={control + ' w-24'} value={interval} onChange={event => setIntervalText(event.target.value)} />
        </SettingRow>
        <SettingRow label="Sync transcripts" help="Pause or resume uploads from this connection. Already uploaded transcripts remain available.">
          <input aria-label="Sync transcripts" type="checkbox" className="size-5 accent-sky-700" disabled={busy}
            checked={enabled} onChange={event => setEnabled(event.target.checked)} />
        </SettingRow>
        {!row.session_id && row.purpose === 'upload' && <button type="button" className={link + ' min-h-10' + focus} disabled={busy}
          onClick={() => setReporting(true)}>Allow Codex activity reports</button>}
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button type="button" className={button} disabled={busy} onClick={close}>Cancel</button>
          <button type="submit" className={primary} disabled={busy}>Save settings</button>
        </div>
      </form>}
    </>}
  </dialog>;
}
