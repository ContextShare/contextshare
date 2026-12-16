'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ClipboardCheck, RefreshCw } from 'lucide-react';
import { Modal } from '@/components/modal';
import { sessionOutcomes, type SessionHealth, type SessionOutcome } from '@/lib/session-health/contract';
import type { Message } from '../dashboard/types';
import { HealthSummary, outcomes } from './summary';
import { submitOutcome, useHealth } from './use-health';

type Props = {id:string; messages:Message[]; reload:() => void};
const text = 'text-sm leading-6 text-slate-600 dark:text-slate-300';
const action = 'inline-flex min-h-9 items-center gap-1 rounded-md px-2 font-medium text-sky-800 hover:bg-sky-50 focus-visible:ring-2 focus-visible:ring-sky-500 dark:text-sky-300 dark:hover:bg-sky-950';

function OutcomeDialog({data, close, reload}: {data:SessionHealth; close:()=>void; reload:()=>void}) {
  const [choice,setChoice] = useState<SessionOutcome | null | undefined>();
  const [state,setState] = useState<'select'|'saving'|'changed'|'failed'>('select');
  const active = useRef<AbortController>();
  useEffect(() => () => { active.current?.abort(); active.current = undefined; }, []);
  async function save() {
    if (choice === undefined || !data.revision || active.current || state !== 'select') return;
    const controller = new AbortController();
    active.current = controller;
    setState('saving');
    const result = await submitOutcome(controller,data.session_id,{revision:data.revision,outcome:choice});
    if (active.current !== controller) return;
    active.current = undefined;
    if (result.status === 'ready' || result.status === 'hidden') close();
    else setState(result.status === 'changed' ? 'changed' : 'failed');
  }
  return <Modal title="Session outcome" icon={<ClipboardCheck size={18} aria-hidden />} onClose={close}>
    <div className="space-y-4 p-4 sm:p-5">
      <HealthSummary data={data} />
      {data.owner_at && <p className={text}>Last marked {new Date(data.owner_at).toLocaleString()}.</p>}
      {data.agent && <p className={text}>The agent suggested an outcome in its final message. You decide which outcome to record.</p>}
      <p className={text}>
        {data.task_completed === null ? 'This recording has no linked task.' :
          data.task_completed ? 'The linked task is complete.' : 'The linked task is open.'}
        {' '}Saving an outcome applies to this recording only. It leaves task status and agent activity unchanged.
      </p>
      {state === 'failed' || state === 'changed' ? <div role="alert" className="space-y-2">
        <p className="text-sm text-amber-800 dark:text-amber-300">
          {state === 'changed' ? 'The recording or its outcome changed. Review the latest version before saving.'
            : 'PCP could not confirm the save. Refresh to check the current outcome.'}
        </p>
        <button type="button" className={action} onClick={reload}>Refresh session</button>
      </div> : <>
        <fieldset disabled={state === 'saving'} className="space-y-2">
          <legend className="mb-1 text-sm font-medium">Your assessment</legend>
          {sessionOutcomes.map(value => <label key={value} className={option(choice === value)}>
            <input type="radio" name="session-outcome" value={value} checked={choice === value}
              onChange={() => setChoice(value)} />{outcomes[value]}
          </label>)}
          {data.owner && <label className={option(choice === null)}>
            <input type="radio" name="session-outcome" value="clear" checked={choice === null}
              onChange={() => setChoice(null)} />Clear my outcome
          </label>}
        </fieldset>
        <button type="button" disabled={choice === undefined || choice === data.owner || state === 'saving'}
          className="min-h-11 w-full rounded-lg bg-sky-800 px-3 text-sm font-medium text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
          onClick={() => void save()}>{state === 'saving' ? 'Saving…' : 'Save outcome'}</button>
      </>}
    </div>
  </Modal>;
}
function option(active:boolean) {
  return 'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ' +
    (active ? 'border-sky-500 bg-sky-50 dark:bg-sky-950' : 'border-slate-200 dark:border-slate-700');
}

export function SessionOutcomeReview({id,messages,reload}:Props) {
  const health = useHealth([id],messages);
  const [open,setOpen] = useState(false);
  const data = health.items?.get(id);
  useEffect(() => { if (!data) setOpen(false); }, [data]);
  // Let expiring activity and board leases clear. Never replace the version
  // under an open review, even when the transcript remains unchanged.
  useEffect(() => {
    if (open || (data?.activity !== 'working' && data?.activity !== 'waiting_approval')) return;
    const timer = window.setTimeout(health.refresh, 30_000);
    return () => window.clearTimeout(timer);
  }, [open,data,health.refresh]);
  function close() { setOpen(false); health.refresh(); }
  function update() { close(); reload(); }
  if (health.status === 'failed' || health.status === 'changed') return <div className="flex flex-wrap items-center gap-1 text-xs">
    <span role="status">{health.status === 'changed' ? 'The session changed.' : 'Session health is unavailable.'}</span>
    <button className={action} type="button" onClick={update}>Refresh session</button>
  </div>;
  if (!data) return null;
  return <section aria-label="Session health" className="mt-1 flex flex-wrap items-center justify-between gap-x-2 text-xs">
    <HealthSummary data={data} />
    <div className="flex items-center gap-1">
      {data.activity === 'waiting_approval' && <Link href="/approvals" className={action}>Open Approval</Link>}
      {data.verified && <button type="button" className={action} onClick={() => setOpen(true)}>
        <ClipboardCheck size={14} aria-hidden />Session outcome
      </button>}
      <button type="button" className={action} onClick={update} aria-label="Refresh session health" title="Refresh session health">
        <RefreshCw size={14} aria-hidden />
      </button>
    </div>
    {open && data.verified && <OutcomeDialog data={data} close={close} reload={update} />}
  </section>;
}
