'use client';

import { ExternalLink, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { button, control, link, panel, quiet } from '@cdk/styles';
import { uiAuthHeaders } from '@/lib/client-auth';
import type { Session } from '../dashboard/types';
import { HealthSummary } from './summary';
import { useHealth } from './use-health';

type Recording = Pick<Session, 'id' | 'title' | 'device_id' | 'agent_name'>;
type Candidate = Recording & Pick<Session, 'archived' | 'mode'> & {owner_user_id: string | null; class: string};

// The sessions list can include shared recordings and other accounts for
// administrators. The private health endpoint checks ownership again.
export function personalRecordings(sessions: Candidate[], owner: string): Recording[] {
  return sessions.filter(row => row.owner_user_id === owner && !row.archived &&
    row.mode !== 'locked' && row.class !== 'group')
    .map(({id,title,device_id,agent_name}) => ({id,title,device_id,agent_name}));
}

function RecordingHealth({ session }: {session: Recording}) {
  const health = useHealth([session.id]);
  const current = health.items?.get(session.id);
  useEffect(() => {
    if (current?.activity !== 'working' && current?.activity !== 'waiting_approval') return;
    const timer = window.setTimeout(health.refresh, 30_000);
    return () => window.clearTimeout(timer);
  }, [current, health.refresh]);

  if (health.status === 'loading') return <p className={quiet} role="status">Checking session…</p>;
  if (!current) return <p className={quiet} role="status">
    Could not verify this recording. Refresh to check access and try again.
  </p>;
  return <div className="space-y-2 rounded-lg bg-slate-50 p-3 dark:bg-slate-950">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <p className="font-medium">{session.title}</p>
        <p className={quiet + ' text-xs'}>{[session.agent_name,session.device_id].filter(Boolean).join(' · ')}</p>
      </div>
      <Link href={'/dashboard?session=' + encodeURIComponent(session.id)} className={link + ' inline-flex items-center gap-1'}>
        Open recording <ExternalLink size={14} aria-hidden />
      </Link>
    </div>
    <HealthSummary data={current} />
    <p className={quiet + ' text-xs'}>
      {current.verified && 'Recording verified. '}
      {current.task_completed === null ? 'No linked task.' : current.task_completed ? 'Linked task complete.' : 'Linked task open.'}
    </p>
    {current.activity === 'waiting_approval' && <Link href="/approvals" className={link}>Open Approval</Link>}
  </div>;
}

/** Show one selected recording. Never fetch transcripts or submit outcomes here. */
export function SessionDiagnostics({ owner, visible }: {owner: string; visible: boolean}) {
  const [sessions, setSessions] = useState<Recording[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState(() => typeof window === 'undefined' ? '' :
    new URLSearchParams(window.location.search).get('session') ?? '');
  const [query, setQuery] = useState('');
  useEffect(() => {
    setFailed(false);
    setSessions(null);
    if (!visible) return;
    const controller = new AbortController();
    const auth = uiAuthHeaders();
    if (!auth['X-PCP-CSRF'] || auth.Authorization) {
      setFailed(true);
      return;
    }
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    let active = true;
    async function load() {
      const res = await fetch('/api/v1/sessions', {
        cache:'no-store', redirect:'error', headers:auth, signal:controller.signal,
      });
      if (!res.ok) throw new Error();
      const data = await res.json();
      const current = uiAuthHeaders();
      if (current.Authorization || current['X-PCP-CSRF'] !== auth['X-PCP-CSRF']) throw new Error();
      if (active) setSessions(personalRecordings(data.sessions, owner));
    }
    void load().catch(() => { if (active) setFailed(true); }).finally(() => window.clearTimeout(timeout));
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); };
  }, [owner, attempt, visible]);

  const needle = query.trim().toLowerCase();
  const matches = sessions?.filter(s => [s.title, s.device_id, s.agent_name, s.id].join(' ').toLowerCase().includes(needle));
  const recording = matches?.find(s => s.id === selected);
  return <section aria-labelledby="session-health-heading" className={panel + ' space-y-3 p-4 text-sm sm:p-5'}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="session-health-heading" className="text-base font-semibold">Session health</h2>
      <button className={button} type="button" aria-label="Refresh session health"
        disabled={!sessions && !failed} onClick={() => setAttempt(value => value + 1)}>
        <RefreshCw size={14} aria-hidden /> Refresh
      </button>
    </div>
    {failed ? <p role="alert">Unable to load your recordings. Check your connection and refresh.</p>
      : !sessions ? <p role="status" className={quiet}>Loading recordings…</p>
      : !sessions.length ? <p className={quiet}>No personal recordings available for review.</p>
      : <>
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <input type="search" className={control} aria-label="Filter recordings" placeholder="Title, device or ID"
            value={query} onChange={event => setQuery(event.target.value)} />
          <select className={control + ' w-full'} aria-label="Recording" value={recording?.id ?? ''}
            onChange={event => setSelected(event.target.value)}>
            <option value="">{matches?.length ? 'Select a recording' : 'No matching recordings'}</option>
            {matches?.map(row => <option key={row.id} value={row.id}>
              {[row.title, row.device_id, row.id.slice(-8)].filter(Boolean).join(' · ')}
            </option>)}
          </select>
        </div>
        {!!selected && !recording && !needle && <p role="status" className={quiet}>Recording unavailable for review.</p>}
        {recording && <RecordingHealth key={recording.id} session={recording} />}
      </>}
  </section>;
}
