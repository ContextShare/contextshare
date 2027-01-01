'use client';

import { Table } from '@cdk/table';
import { panel } from '@cdk/styles';
import { TouchDetail, touchCard, touchHeading, touchTarget, useCards } from '@cdk/touch-card';
import { useLights, PresenceLight, SessionConnectionStatus } from '@/components/presence';

import { sessionActivityLight } from '@/lib/presence';
import { ExternalLink, Link2, Unlink } from 'lucide-react';
import type { TaskSession } from '@/lib/task-types';
import { LiveTime } from '@/components/live-time';
import { ChatGPTResume } from '@/components/chatgpt-resume';
import { IconButton } from '@/components/icon-button';
import { ContextHelp } from '@/components/context-help';

const HEALTH_STYLE: Record<TaskSession['health'], string> = {
  healthy: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  stale: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  drift: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
};
const SYNC_STYLE = {
  synced: 'text-emerald-700 dark:text-emerald-300',
  queued: 'text-amber-700 dark:text-amber-300',
  failed: 'text-rose-700 dark:text-rose-300',
  conflict: 'text-rose-700 dark:text-rose-300',
  never: 'text-slate-500 dark:text-slate-400',
} as const;

const columns = [
  ['Health', 172], ['Hosted machine', 104], ['Agent', 74], ['Session id', 92],
  ['Name', 92], ['Activity and sync', 172], ['Actions', 116],
] as const;

function SessionRow({ session, onUnlink, onGenerateLink, busy, card }: {
  session: TaskSession;
  onUnlink: (id: string) => void;
  onGenerateLink: (id: string) => void;
  busy: boolean;
  card: boolean;
}) {
  const lights = useLights();
  const chatGPT = session.agent_name === 'chatgpt-web';
  const mismatch = session.health === 'drift' ? 'This session belongs to a project outside the task’s linked projects.' : undefined;
  const activity = sessionActivityLight(lights, session.id);
  const warning = lights.sessions[session.id] === 'problem' && lights.connection[session.id] !== 'lost';
  const sync = lights.sync[session.id] ?? {
    state: session.sync_state,
    confirmedAt: session.sync_confirmed_at ? Date.parse(session.sync_confirmed_at) : null,
    lastError: session.sync_last_error,
  };
  // The task snapshot includes a message time. The lightweight presence
  // poll can advance activity and verified transcript delivery independently.
  const seenAt = lights.sessionSeenAt[session.id];
  const lastActive = Number.isFinite(seenAt) ? new Date(seenAt).toISOString() : null;
  const lastSync = sync.confirmedAt !== null && Number.isFinite(sync.confirmedAt)
    ? new Date(sync.confirmedAt).toISOString() : null;
  const title = session.context_title || session.title;
  const agent = chatGPT ? 'ChatGPT Web' : session.agent_name || '—';
  const activityLabel = lastActive ? 'Last active' : 'Last message';
  const activityTime = <LiveTime value={lastActive ?? session.last_updated} fallback="—" />;
  const syncTime = (!chatGPT || lastSync) && <>
    <dt title="Latest confirmed transcript sync">Last sync</dt>
    <dd className="text-right"><LiveTime value={lastSync} fallback="—" /></dd>
  </>;
  const health = <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
    <PresenceLight state={activity} />
    {warning && <span className="text-[10px] font-semibold uppercase tracking-wide text-rose-700 dark:text-rose-300">Sync warning</span>}
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${HEALTH_STYLE[session.health]}`} title={mismatch}>
      {mismatch ? 'Project mismatch' : session.health}
    </span>
    {mismatch && <ContextHelp label="Project mismatch" help={mismatch} />}
    <SessionConnectionStatus connection={lights.connection[session.id]} />
    {(!chatGPT || sync.state !== 'never') && <>
      <span className={`text-[10px] font-semibold uppercase tracking-wide ${SYNC_STYLE[sync.state]}`}>Sync: {sync.state}</span>
      {sync.lastError && <ContextHelp label="Sync error" help={sync.lastError} />}
    </>}
  </div>;
  const target = 'inline-flex items-center justify-center rounded-md border border-slate-200 p-1.5 text-slate-500 disabled:opacity-50 dark:border-slate-700 dark:text-slate-400 ' +
    (card ? touchTarget + ' lg:min-h-11 lg:min-w-11' : '');
  const size = card ? 18 : 14;
  const actions = <div className={card ? 'flex flex-wrap items-center justify-end gap-2 [&>a]:min-h-11' : 'inline-flex flex-wrap items-center justify-end gap-1'}>
    <ChatGPTResume session={session} />
    <a href={session.session_url} target="_blank" rel="noreferrer" title="View session" aria-label="View session"
      className={target + ' hover:bg-slate-100 dark:hover:bg-slate-800'}>
      <ExternalLink size={size} aria-hidden />
    </a>
    <IconButton label="Temporary access link" icon={Link2} size={size} disabled={busy}
      onClick={() => onGenerateLink(session.id)}
      className={target + ' hover:text-sky-600 dark:hover:text-sky-300'} />
    <IconButton label="Unlink session" icon={Unlink} size={size} disabled={busy}
      onClick={() => onUnlink(session.id)}
      className={target + ' hover:text-rose-600 dark:hover:text-rose-300'} />
  </div>;

  if (card) return (
    <li data-presence={activity} className={`${panel} ${touchCard} space-y-2 lg:p-3.5 [overflow-wrap:anywhere]`}>
      <h3 className={touchHeading + ' text-base font-semibold'}>{title}</h3>
      <div className="flex flex-wrap items-center gap-2 text-sm [&_button]:min-h-11 [&_button]:min-w-11">
        {agent !== '—' && <span>{agent}</span>}
        {health}
      </div>
      <TouchDetail label={activityLabel} value={activityTime} className="border-y border-slate-200 dark:border-slate-700">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
          {syncTime}
          <dt>Hosted machine</dt>
          <dd className="text-right">{session.hosted_machine || '—'}</dd>
          <dt className="col-span-full">Session ID</dt>
          <dd className="col-span-full font-mono text-xs">{session.id}</dd>
        </dl>
      </TouchDetail>
      {actions}
    </li>
  );

  return (
    <tr
      className="cursor-pointer border-t border-slate-100 first:border-t-0 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
      data-presence={activity}
      onClick={() => window.open(session.session_url, '_blank', 'noopener,noreferrer')}
      title="View session"
    >
      <td className="px-3 py-2">{health}</td>
      <td className="max-w-[12rem] truncate px-3 py-2 text-sm text-slate-700 dark:text-slate-200" title={session.hosted_machine ?? undefined}>{session.hosted_machine || '—'}</td>
      <td className="max-w-[12rem] truncate px-3 py-2 text-sm text-slate-700 dark:text-slate-200" title={session.agent_name ?? undefined}>{agent}</td>
      <td className="max-w-[14rem] px-3 py-2 font-mono text-xs text-slate-500 dark:text-slate-400">
        <div className="flex items-center">
          <span className="truncate">{session.id}</span><ContextHelp label="Session ID" help={session.id} />
        </div>
      </td>
      <th scope="row" className="max-w-[16rem] truncate px-3 py-2 text-left text-sm font-medium text-slate-800 dark:text-slate-200"
        title={title}>{title}</th>
      <td className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
        <dl className="grid grid-cols-[auto_auto] gap-x-3">
          <dt>{activityLabel}</dt>
          <dd className="text-right">{activityTime}</dd>
          {syncTime}
        </dl>
      </td>
      <td className="px-3 py-2 text-right" onClick={e => e.stopPropagation()}>{actions}</td>
    </tr>
  );
}

/** Sessions linked to this task, with temp-link and unlink actions. */
export function SessionsTable({ sessions, onUnlink, onGenerateLink, busy, compact = false }: {
  sessions: TaskSession[];
  onUnlink: (id: string) => void;
  onGenerateLink: (id: string) => void;
  busy: boolean;
  compact?: boolean;
}) {
  const touch = useCards();
  const cards = compact || touch;
  if (sessions.length === 0) return <p className="text-sm text-slate-500 dark:text-slate-400">No sessions linked yet.</p>;
  const rows = sessions.map(session => <SessionRow key={session.id} session={session} card={cards}
    onUnlink={onUnlink} onGenerateLink={onGenerateLink} busy={busy} />);
  if (cards) return <ul aria-label="Task sessions" aria-busy={busy} className="min-w-0 space-y-3">{rows}</ul>;
  return (
    <div role="region" aria-label="Scrollable task sessions" tabIndex={0}
      className="overflow-x-auto rounded-md border border-slate-200 bg-white focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-slate-800 dark:bg-slate-900">
      <Table label="Task sessions" storageKey="pcp_task_sessions_columns" scrollContainer="parent" busy={busy}
        className="w-full min-w-[52rem] text-left text-sm lg:min-w-0"
        rowClassName="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400"
        columns={columns.map(([header, min]) => ({
          key: header, header, min, className: 'px-3 py-2 font-semibold' + (header === 'Actions' ? ' text-right' : ''),
        }))}>
        {rows}
      </Table>
    </div>
  );
}
