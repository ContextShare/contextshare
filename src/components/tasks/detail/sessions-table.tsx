'use client';

import { Table } from '@cdk/table';
import { useLights, PresenceLight, SessionConnectionStatus } from '@/components/presence';

import { sessionActivityLight } from '@/lib/presence';
import { ExternalLink, Link2, Unlink } from 'lucide-react';
import type { TaskSession } from '@/lib/task-types';
import { LiveTime } from '@/components/live-time';
import { ChatGPTResume } from '@/components/chatgpt-resume';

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

function SessionRow({ session, onUnlink, onGenerateLink, busy }: {
  session: TaskSession;
  onUnlink: (id: string) => void;
  onGenerateLink: (id: string) => void;
  busy: boolean;
}) {
  const lights = useLights();
  const chatGPT = session.agent_name === 'chatgpt-web';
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

  return (
    <tr
      className="cursor-pointer border-t border-slate-100 first:border-t-0 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
      data-presence={activity}
      onClick={() => window.open(session.session_url, '_blank', 'noopener,noreferrer')}
      title="View session"
    >
      <td className="px-3 py-2">
        <PresenceLight state={activity} />
        {warning && <span className="mr-1 text-[10px] font-semibold uppercase tracking-wide text-rose-700 dark:text-rose-300">Sync warning</span>}
        <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${HEALTH_STYLE[session.health]}`}
          title={session.health === 'drift' ? 'This session belongs to a project outside the task’s linked projects.' : undefined}>
          {session.health === 'drift' ? 'Project mismatch' : session.health}
        </span>
        <span className="ml-2"><SessionConnectionStatus connection={lights.connection[session.id]} /></span>
        {(!chatGPT || sync.state !== 'never') && <span className={`ml-2 text-[10px] font-semibold uppercase tracking-wide ${SYNC_STYLE[sync.state]}`} title={sync.lastError || undefined}>Sync: {sync.state}</span>}
      </td>
      <td className="max-w-[12rem] truncate px-3 py-2 text-sm text-slate-700 dark:text-slate-200" title={session.hosted_machine ?? undefined}>{session.hosted_machine || '—'}</td>
      <td className="max-w-[12rem] truncate px-3 py-2 text-sm text-slate-700 dark:text-slate-200" title={session.agent_name ?? undefined}>{chatGPT ? 'ChatGPT Web' : session.agent_name || '—'}</td>
      <td className="max-w-[14rem] truncate px-3 py-2 font-mono text-xs text-slate-500 dark:text-slate-400" title={session.id}>{session.id}</td>
      <td className="max-w-[16rem] truncate px-3 py-2 text-sm text-slate-800 dark:text-slate-200" title={session.context_title || session.title}>{session.context_title || session.title}</td>
      <td className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
        <dl className="grid grid-cols-[auto_auto] gap-x-3">
          <dt>{lastActive ? 'Last active' : 'Last message'}</dt>
          <dd className="text-right"><LiveTime value={lastActive ?? session.last_updated} fallback="—" /></dd>
          {(!chatGPT || lastSync) && <>
            <dt title="Latest confirmed transcript sync">Last sync</dt>
            <dd className="text-right"><LiveTime value={lastSync} fallback="—" /></dd>
          </>}
        </dl>
      </td>
      <td className="px-3 py-2 text-right" onClick={e => e.stopPropagation()}>
        <div className="inline-flex flex-wrap items-center justify-end gap-1">
          <ChatGPTResume session={session} />
          <a
            href={session.session_url}
            target="_blank"
            rel="noreferrer"
            className="rounded-md border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
            title="View session"
            aria-label="View session"
          >
            <ExternalLink size={14} />
          </a>
          <button
            type="button"
            onClick={() => onGenerateLink(session.id)}
            disabled={busy}
            className="rounded-md border border-slate-200 p-1.5 text-slate-500 hover:text-sky-600 disabled:opacity-50 dark:border-slate-700 dark:text-slate-400 dark:hover:text-sky-300"
            title="Temporary access link"
            aria-label="Temporary access link"
          >
            <Link2 size={14} />
          </button>
          <button
            type="button"
            onClick={() => onUnlink(session.id)}
            disabled={busy}
            className="rounded-md border border-slate-200 p-1.5 text-slate-500 hover:text-rose-600 disabled:opacity-50 dark:border-slate-700 dark:text-slate-400 dark:hover:text-rose-300"
            title="Unlink session"
            aria-label="Unlink session"
          >
            <Unlink size={14} />
          </button>
        </div>
      </td>
    </tr>
  );
}

/** Sessions linked to this task, with temp-link and unlink actions. */
export function SessionsTable({ sessions, onUnlink, onGenerateLink, busy }: {
  sessions: TaskSession[];
  onUnlink: (id: string) => void;
  onGenerateLink: (id: string) => void;
  busy: boolean;
}) {
  if (sessions.length === 0) return <p className="text-sm text-slate-500 dark:text-slate-400">No sessions linked yet.</p>;
  return (
    <div className="overflow-x-auto rounded-md border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <Table label="Task sessions" storageKey="pcp_task_sessions_columns" scrollContainer="parent" busy={busy}
        className="w-full min-w-[52rem] text-left text-sm lg:min-w-0"
        rowClassName="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400"
        columns={columns.map(([header, min]) => ({
          key: header, header, min, className: 'px-3 py-2 font-semibold' + (header === 'Actions' ? ' text-right' : ''),
        }))}>
          {sessions.map((s) => <SessionRow key={s.id} session={s} onUnlink={onUnlink} onGenerateLink={onGenerateLink} busy={busy} />)}
      </Table>
    </div>
  );
}
