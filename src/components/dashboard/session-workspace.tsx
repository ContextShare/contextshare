'use client';

import { lazyComponent } from '@cdk/lazy';
import { Pager } from '@cdk/pager';
import { sessionActivityLight } from '@/lib/presence';
import { LiveTime, useCountdown } from '@/components/live-time';
import { useLights, PresenceLight, SessionConnectionStatus } from '@/components/presence';
import { CopyTaskId } from '@/components/tasks/copy-task-id';
import { ChatGPTResume } from '@/components/chatgpt-resume';
import { AgentTree } from './agent-tree';

import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useUiRead } from '@/components/account-snapshot';
import { getPrivateJson } from '@/lib/client-request';
import { Archive, Check, ClipboardPaste, KeyRound, RotateCcw, Settings2 } from 'lucide-react';
import { useCompactions } from './compaction-list';
import { Modal } from '@/components/modal';
import { FormField, TextField, compactControl } from '@/components/form-field';
import { IconButton } from '@/components/icon-button';
import { ImportPanel } from './import-panel';
import { FallbackTools } from './fallback-tools';
import { ModePicker } from './mode-picker';
import { SessionTranscript } from './session-transcript';
import { useReportSource } from '@features/stats/review';
import { useSessionReview } from './use-session-review';
import { ImportExportPanel } from './import-export-panel';
import { TaskDescriptionHistory } from '@/components/tasks/detail/task-description-history';
import { EventLog, Session, Topic } from './types';
import { SessionOutcomeReview } from '@/components/session-health/review';

const SessionRules=lazyComponent('rule activity',()=>import('@features/rules/widget').then(m=>m.SessionRules));

function formatCountdown(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${h}h ${mm}m`;
}

type AccessLink = { url: string; expires_at: string };
type SessionEdits = Partial<Pick<Session, 'title' | 'topic_id'>>;
export type SaveSessionEdits = (changes: SessionEdits, onError: (message: string) => void) => Promise<boolean>;
type SettingsDraft = { initial: Session; title: string; topicId: string; saving?: boolean; error?: string };

interface SessionWorkspaceProps {
  error: string;
  status: string;
  hasUiToken: boolean;
  uiTokenInput: string;
  selectedSession: Session | null;
  topics: Topic[];
  sessions: Session[];
  statsEnabled: boolean;
  statsOpen: boolean;
  onStatsChange: (open: boolean) => void;
  onDenied: (id: string, status: number) => void;
  onUiTokenInputChange: (token: string) => void;
  onSaveUiToken: () => void;
  onSaveSessionEdits: SaveSessionEdits;
  onArchiveSelectedSession: () => void;
  onRestoreSelectedSession: () => void;
  onSetMode: (session: Session, mode: 'wild' | 'exact' | 'locked') => void;
  onCopyMcpPrompt: (session: Session) => void;
  onCreateAccessLink: (session: Session) => Promise<AccessLink | null>;
}

const ICON_BTN = 'inline-flex items-center justify-center rounded-md border border-slate-200 p-2 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800';

function SessionConnection({ session, createLink }: {
  session: Session; createLink: SessionWorkspaceProps['onCreateAccessLink'];
}) {
  const [connectOpen, setConnectOpen] = useState(false);
  const [linking, setLinking] = useState(false);
  const storageKey = `pcp_access_link_${session.id}`;
  const [accessLink, setAccessLink] = useState<AccessLink | null>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      const link = raw && JSON.parse(raw);
      if (link && typeof link.url === 'string' && typeof link.expires_at === 'string') return link;
    } catch { /* Storage is optional. */ }
    return null;
  });
  const linkSecondsLeft = useCountdown(accessLink ? Date.parse(accessLink.expires_at) : null, Math.floor);

  async function generateLink() {
    setLinking(true);
    const link = await createLink(session);
    setLinking(false);
    if (!link) return;
    setAccessLink(link);
    try { localStorage.setItem(storageKey, JSON.stringify(link)); }
    catch { /* The current link is still available in memory. */ }
  }

  return <>
    <IconButton label="Session connection" icon={KeyRound} onClick={() => setConnectOpen(true)}
      className={`${ICON_BTN} ${accessLink && linkSecondsLeft > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400 dark:text-slate-500'}`} />
    {accessLink && linkSecondsLeft > 0 && (
      <span className="text-xs font-medium tabular-nums text-emerald-600 dark:text-emerald-400" title="Temporary link time remaining">{formatCountdown(linkSecondsLeft)}</span>
    )}
    {/* Connection popup: recording URL + temporary access link with live expiry. */}
    {connectOpen && (
      <Modal title="Connection" onClose={() => setConnectOpen(false)} widthClass="max-w-lg">
        <div className="space-y-4 px-5 py-4">
          {session.task_id && <CopyTaskId key={session.task_id} id={session.task_id} />}
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Recording URL</p>
            <code className="block break-all rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950">{window.location.origin}/r/{session.id}</code>
          </div>
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Temporary access link</p>
            {accessLink && linkSecondsLeft > 0 ? (
              <>
                <code className="block break-all rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950">{accessLink.url}</code>
                <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">Expires in {formatCountdown(linkSecondsLeft)} (max 24h).</p>
              </>
            ) : accessLink ? (
              <p className="text-sm text-slate-500 dark:text-slate-400">The temporary link has expired. Generate a new one.</p>
            ) : (
              <p className="text-sm text-slate-500 dark:text-slate-400">No temporary link yet.</p>
            )}
            <button className="mt-2 rounded-md border border-sky-200 bg-white px-3 py-1.5 text-sm text-sky-700 hover:bg-sky-50 disabled:opacity-50 dark:border-sky-900/60 dark:bg-slate-900 dark:text-sky-300" onClick={generateLink} disabled={linking} type="button">
              {linking ? 'Generating…' : 'Generate temporary link'}
            </button>
          </div>
        </div>
      </Modal>
    )}
  </>;
}

/**
 * The right-side session view: a compact two-row header (title + live last
 * activity, then mode toggle + sync status + key/clipboard/gear actions), and
 * the message body below. Popups open in the page center.
 */
export function SessionWorkspace({
  error,
  status,
  hasUiToken,
  uiTokenInput,
  selectedSession,
  topics,
  sessions,
  statsEnabled,
  statsOpen,
  onStatsChange,
  onDenied,
  onUiTokenInputChange,
  onSaveUiToken,
  onSaveSessionEdits,
  onArchiveSelectedSession,
  onRestoreSelectedSession,
  onSetMode,
  onCopyMcpPrompt,
  onCreateAccessLink,
}: SessionWorkspaceProps) {
  const lights = useLights();
  const source = useReportSource(statsOpen);
  const { messages, report, progress, busy, error: reviewError, refresh, revision, disabled } =
    useSessionReview(selectedSession?.id, statsEnabled, source, onDenied,
      [selectedSession?.last_message_at, selectedSession?.review_generation].join('/'));
  useEffect(() => { if (disabled && statsOpen) onStatsChange(false); }, [disabled, statsOpen, onStatsChange]);
  const { data: compactions, failed: summariesFailed, refresh: reloadSummaries } = useCompactions(selectedSession?.id);
  const retryCompactions = summariesFailed ? reloadSummaries : undefined;
  const [history, setHistory] = useState<{ id: string; page: number }>();
  const [settings, setSettings] = useState<SettingsDraft | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);

  // Compare with the opening values so a live refresh cannot turn a rename into a category move.
  const changes: SessionEdits = {};
  if (settings) {
    const title = settings.title.trim();
    if (title !== settings.initial.title.trim()) changes.title = title;
    if (settings.topicId !== (settings.initial.topic_id ?? '')) changes.topic_id = settings.topicId || null;
  }
  const canSave = settings !== null && !settings.saving && !!settings.title.trim() && Object.keys(changes).length > 0;

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings || !canSave) return;
    setSettings({ ...settings, saving: true, error: '' });
    const saved = await onSaveSessionEdits(changes, error => setSettings({ ...settings, error }));
    if (saved) setSettings(null);
  }

  useEffect(() => {
    setPasteOpen(false);
    setSettings(null);
    setHistory(undefined);
  }, [selectedSession?.id]);

  const handleChanged = useCallback(() => {
    refresh();
    reloadSummaries();
  }, [refresh, reloadSummaries]);

  const siblings = selectedSession?.task_id ? sessions.filter((s) => s.task_id === selectedSession.task_id) : [];

  const target = history && (history.id === selectedSession?.id || siblings.some(s => s.id === history.id)) ? history : null;
  const operations = useUiRead(target, async ({id, page}, signal, headers) => {
    const url = `/api/v1/sessions/${encodeURIComponent(id)}/events?page=${page}`;
    const data = await getPrivateJson<{ events: EventLog[]; page: number; hasMore?: boolean }>(url, headers, signal);
    if (data.page !== page || !Array.isArray(data.events)) throw Error();
    return data;
  }, { timeoutMs: 15_000 });

  const mode = (selectedSession?.mode as 'wild' | 'exact' | 'locked') || 'wild';

  return (
    <section className="min-h-0 min-w-0 bg-white dark:bg-slate-950">
      <div className="flex h-full min-h-0 flex-col overflow-hidden">
        <header data-presence={selectedSession && sessionActivityLight(lights, selectedSession.id) || undefined}
          className={`${selectedSession ? 'max-h-[35%]' : ''} shrink-0 overflow-y-auto border-b border-slate-200 px-3 py-2 dark:border-slate-800 sm:px-5 sm:py-3`}>
          {error && <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">{error}</div>}
          {status && <div className="mb-3 flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"><Check size={16} /><span>{status}</span></div>}

          {!hasUiToken && (
            <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/60 dark:bg-amber-950/40">
              <label className="mb-2 block text-sm font-medium text-amber-900 dark:text-amber-200">UI token</label>
              <div className="flex gap-2">
                <input className="min-w-0 flex-1 rounded-md border border-amber-200 bg-white px-3 py-2 text-sm text-slate-950 outline-none focus:ring-2 focus:ring-amber-200 dark:border-amber-900/60 dark:bg-slate-950 dark:text-slate-100 dark:focus:ring-amber-950" value={uiTokenInput} onChange={(e) => onUiTokenInputChange(e.target.value)} placeholder="Paste setup token" />
                <button className="rounded-md bg-amber-700 px-3 py-2 text-sm font-medium text-white hover:bg-amber-800 dark:bg-amber-300 dark:text-slate-950" onClick={onSaveUiToken} type="button">Save</button>
              </div>
            </div>
          )}

          {selectedSession ? (
            <>
              {/* Row 1: title (left), live last activity (right). */}
              <div className="flex items-baseline justify-between gap-4">
                <h2 className="min-w-0 truncate text-xl font-semibold text-slate-950 dark:text-white" title={selectedSession.title}>
                  <PresenceLight state={sessionActivityLight(lights, selectedSession.id)} />{selectedSession.title}
                  <span className="ml-2"><SessionConnectionStatus connection={lights.connection[selectedSession.id]} /></span>
                </h2>
                <button
                  className="shrink-0 text-sm text-slate-500 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-300"
                  onClick={() => setHistory({id: selectedSession.id, page: 1})}
                  title="Session history" aria-label="Session history"
                  type="button"
                >
                  History · <LiveTime value={selectedSession.last_message_at} />
                </button>
              </div>

              <AgentTree sessions={sessions} selected={selectedSession} />

              {/* Row 2: mode toggle + sync status (left), key/clipboard/gear (right). */}
              <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                <div className="flex min-w-0 items-center gap-3">
                  <ModePicker options={['wild', 'exact', 'locked']} value={mode} choose={next => onSetMode(selectedSession, next)} />
                  <span className="hidden min-w-0 truncate text-xs text-slate-400 dark:text-slate-500 sm:inline">
                    {mode === 'locked'
                      ? 'Read-only — remote sync is locked.'
                      : selectedSession.agent_name === 'chatgpt-web' ? 'ChatGPT Web'
                      : selectedSession.device_id
                        ? `Synced from ${selectedSession.device_id}${selectedSession.agent_name ? ` · ${selectedSession.agent_name}` : ''}`
                        : 'Local session — not synced with a remote device.'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <ChatGPTResume session={selectedSession} />
                  {!selectedSession.archived && mode !== 'locked' && !busy && !reviewError &&
                    <SessionOutcomeReview key={selectedSession.id} id={selectedSession.id} messages={messages} reload={refresh} />}
                  <SessionConnection key={selectedSession.id} session={selectedSession} createLink={onCreateAccessLink} />
                  <IconButton label="Paste fallback to record" title="Paste from fallback block"
                    icon={ClipboardPaste} className={ICON_BTN} onClick={() => { reloadSummaries(); setPasteOpen(true); }} />
                  <IconButton label="Session settings" icon={Settings2} className={ICON_BTN}
                    onClick={() => setSettings({ initial: selectedSession, title: selectedSession.title, topicId: selectedSession.topic_id ?? '' })} />
                </div>
              </div>
            </>
          ) : (
            <div className="rounded-md border border-dashed border-slate-300 p-6 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">Select or create a session to view messages.</div>
          )}
        </header>

        {selectedSession && <SessionTranscript
            key={selectedSession.id} report={report} progress={progress} revision={revision}
            sessionId={selectedSession.id} messages={messages} busy={busy}
            error={reviewError} refresh={refresh} compactions={compactions} retryCompactions={retryCompactions}
            onChanged={handleChanged} enabled={statsEnabled && !disabled}
            open={statsOpen && !disabled} onOpenChange={onStatsChange}
        />}
      </div>

      {pasteOpen && selectedSession && (
        <Modal title="Paste fallback to record" onClose={() => setPasteOpen(false)} widthClass="max-w-2xl">
          <div className="px-5 pb-5"><ImportPanel key={selectedSession.id} sessionId={selectedSession.id} onImported={handleChanged} />
            <FallbackTools key={selectedSession.id} sessionId={selectedSession.id} sessionTitle={selectedSession.title}
              mode={mode} messages={messages} compactions={compactions} retryCompactions={retryCompactions}
              onCopyMcpPrompt={() => { setPasteOpen(false); onCopyMcpPrompt(selectedSession); }} />
          </div>
        </Modal>
      )}

      {/* History popup: sibling sessions of this task + per-session operations log. */}
      {target && selectedSession && (
        <Modal title="Session history" onClose={() => setHistory(undefined)} widthClass="max-w-2xl">
          {selectedSession.task_id && <div className="px-5 pt-4">
            <TaskDescriptionHistory key={selectedSession.task_id} taskId={selectedSession.task_id} />
            <SessionRules key={target.id} sessionId={target.id} taskId={selectedSession.task_id} />
          </div>}
          <div className="grid grid-cols-1 gap-4 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Sessions</p>
              <ul className="max-h-64 space-y-1 overflow-auto">
                {siblings.length === 0 && <li className="text-sm text-slate-500 dark:text-slate-400">No related sessions.</li>}
                {siblings.map((s) => (
                  <li key={s.id}>
                    <button
                      className={`flex w-full flex-col gap-0.5 rounded-md border px-2 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800 ${target.id === s.id ? 'border-sky-300 bg-sky-50 dark:border-sky-800 dark:bg-sky-950/40' : 'border-transparent'}`}
                      onClick={() => setHistory({id: s.id, page: 1})}
                      type="button"
                    >
                      <span className="truncate font-medium text-slate-800 dark:text-slate-100">{s.title}</span>
                      <span className="truncate text-xs text-slate-500 dark:text-slate-400">
                        {s.agent_name === 'chatgpt-web' ? 'ChatGPT Web'
                          : [s.device_id || 'unknown device',s.agent_name].filter(Boolean).join(' · ')} · <LiveTime value={s.last_message_at} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Operations</p>
              <div className="max-h-64 space-y-2 overflow-y-auto">
                {operations.failed ? <p role="alert">Could not load operations for page {target.page}. <button type="button" className="underline" onClick={operations.refresh}>Retry</button></p>
                  : !operations.data ? <p role="status">Loading operations…</p>
                  : operations.data.events.length === 0 ? <p className="text-sm text-slate-500 dark:text-slate-400">No operations recorded.</p>
                    : operations.data.events.map((e) => (
                      <div key={e.id} className="rounded-md border border-slate-200 bg-white p-2 text-sm shadow-sm dark:border-slate-800 dark:bg-slate-950">
                        <p className="font-medium text-slate-800 dark:text-slate-100">{e.action}</p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">{e.actor} · <LiveTime value={e.created_at || e.createdAt} /></p>
                      </div>
                    ))}
              </div>
              <div className="mt-2 text-sm">
                <Pager label="Operation" page={target.page} hasMore={operations.data?.hasMore === true} compact={false}
                  busy={operations.loading} change={page => setHistory({id: target.id, page})} />
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* Settings popup (Apple-like grouped form). */}
      {settings && selectedSession && (
        <Modal title="Session settings" onClose={() => { if (!settings.saving) setSettings(null); }} widthClass="max-w-lg">
          <div className="space-y-5 px-5 py-4">
            {!selectedSession.archived && mode !== 'locked' && (
              <a className="inline-flex min-h-10 items-center text-sm font-medium text-primary-700 underline dark:text-primary-300"
                href={'/settings?session=' + encodeURIComponent(selectedSession.id) + '#diagnostics'}>Health &amp; diagnostics</a>
            )}
            <div className="rounded-md border border-slate-200 dark:border-slate-700">
              <p className="border-b border-slate-200 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:text-slate-400">Session</p>
              <form className="space-y-3 p-3" onSubmit={saveSettings} aria-busy={!!settings.saving}>
                <TextField label="Title" variant="compact" value={settings.title} required maxLength={200}
                  readOnly={settings.saving} onValueChange={title => setSettings({ ...settings, title, error: '' })} />
                <div className="grid gap-3 sm:grid-cols-2">
                  <FormField label="Category" variant="compact">
                    <select className={compactControl} value={settings.topicId} disabled={settings.saving}
                      onChange={e => setSettings({ ...settings, topicId: e.target.value, error: '' })}>
                      <option value="">Uncategorized</option>
                      {settings.topicId && !topics.some(topic => topic.id === settings.topicId) &&
                        <option value={settings.topicId} disabled>Unavailable category</option>}
                      {topics.map(topic => <option key={topic.id} value={topic.id}>{topic.title}</option>)}
                    </select>
                  </FormField>
                  <div>
                    <span className="mb-1 block text-sm text-slate-600 dark:text-slate-300">Context mode</span>
                    <ModePicker options={['wild', 'exact', 'locked']} value={mode} choose={next => onSetMode(selectedSession, next)} />
                  </div>
                </div>
                {settings.error && <p role="alert" className="break-words text-sm text-red-700 dark:text-red-300">{settings.error}</p>}
                <div className="flex justify-end gap-2">
                  <button type="button" className="rounded-md border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                    disabled={settings.saving} onClick={() => setSettings(null)}>Cancel</button>
                  <button type="submit" className="rounded-md bg-slate-950 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-sky-400 dark:text-slate-950 dark:hover:bg-sky-300"
                    disabled={!canSave}>{settings.saving ? 'Saving…' : 'Save'}</button>
                </div>
              </form>
            </div>

            <div className="rounded-md border border-slate-200 dark:border-slate-700">
              <p className="border-b border-slate-200 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:text-slate-400">Import / Export</p>
              <ImportExportPanel key={selectedSession.id} sessionId={selectedSession.id} readOnly={mode === 'locked' || selectedSession.archived} onImported={handleChanged} />
            </div>

            <div className="flex justify-end gap-2">
              {selectedSession.archived ? (
                <button className="inline-flex items-center gap-2 rounded-md border border-emerald-200 px-3 py-1.5 text-sm text-emerald-700 hover:bg-emerald-50 dark:border-emerald-900/60 dark:text-emerald-200 dark:hover:bg-emerald-950/40" disabled={settings.saving} onClick={() => { setSettings(null); onRestoreSelectedSession(); }} type="button"><RotateCcw size={14} /> Restore</button>
              ) : (
                <button className="inline-flex items-center gap-2 rounded-md border border-red-200 px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:text-red-200 dark:hover:bg-red-950/40" disabled={settings.saving} onClick={() => { setSettings(null); onArchiveSelectedSession(); }} type="button"><Archive size={14} /> Delete session</button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
