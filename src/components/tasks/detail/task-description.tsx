'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUpRight, CheckCircle2, ChevronDown, ChevronUp, Circle } from 'lucide-react';
import { uiAuthHeaders } from '@/lib/client-auth';
import { useComponentSettings } from '@/lib/use-component-settings';

export function checklistCounts(description: string) {
  let open = 0, finished = 0;
  for (const line of description.split(/\r\n?|\n/)) {
    const match = /^[ \t]*(?:[-+*][ \t]+)?\[([ xX])\](?:[ \t]|$)/.exec(line);
    if (!match) continue;
    if (match[1] === ' ') open++;
    else finished++;
  }
  return {open, finished};
}

const action = 'inline-flex min-h-10 items-center gap-1.5 rounded px-1.5 text-sm font-medium text-sky-800 hover:underline focus-visible:outline-2 focus-visible:outline-sky-600 dark:text-sky-300';

function RulesLink({id}: {id: string}) {
  const settings = useComponentSettings();
  const enabled = settings?.editable && settings.components.some(c => c.id==='contextrules' && c.enabled);
  const [grant, setGrant] = useState<{id: string; settings: typeof settings}>();
  useEffect(() => {
    if (!enabled) return;
    const headers = uiAuthHeaders();
    if (!headers['X-PCP-CSRF'] || headers.Authorization) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(),10_000);
    // A linked session can grant board visibility without any right to see
    // task rules. Check the owner's scope without fetching prompt content.
    void fetch('/api/v1/rules/library?task_id='+encodeURIComponent(id), {
      method: 'HEAD', signal: controller.signal, headers, cache: 'no-store', redirect: 'error',
    }).then(response => {
      const next = uiAuthHeaders();
      if (response.ok && !controller.signal.aborted && !next.Authorization &&
        next['X-PCP-CSRF'] === headers['X-PCP-CSRF']) setGrant({id, settings});
    }).catch(() => {}).finally(() => window.clearTimeout(timeout));
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
    };
  },[enabled,id,settings]);
  if (!enabled || !grant || grant.id!==id || grant.settings!==settings) return null;
  return <Link className={action} href={'/rules?task_id='+encodeURIComponent(id)} prefetch={false}>
    View task rules <ArrowUpRight aria-hidden size={15} />
  </Link>;
}

type Props = { id: string; stored: string; onSave: (text: string) => Promise<void> };

export function TaskDescription({id,stored,onSave}: Props) {
  const [draft,setDraft] = useState<string>();
  const [saving,setSaving] = useState(false);
  const value = draft ?? stored;
  const {open,finished} = checklistCounts(value);
  const [expanded,setExpanded] = useState(open+finished>0);
  const [overflow,setOverflow] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const field = useId();
  const summary = field+'-actions';
  const Toggle = expanded ? ChevronUp : ChevronDown;

  // A refresh can arrive while the owner is typing. Keep a draft until
  // the server has returned the same text, including after a failed save.
  useEffect(() => {
    if (stored===draft) setDraft(undefined);
  },[draft,stored]);

  useEffect(() => {
    const element = input.current;
    if (!element) return;
    function resize(box: HTMLTextAreaElement) {
      if (expanded) {
        box.style.height = 'auto';
        const border = box.offsetHeight-box.clientHeight;
        box.style.height = (box.scrollHeight+border)+'px';
      } else {
        setOverflow(box.scrollHeight>box.clientHeight+1);
      }
    }
    resize(element);
    const observer = new ResizeObserver(() => resize(element));
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (expanded) element.style.removeProperty('height');
    };
  },[value,expanded]);

  async function save() {
    if (saving || value===stored) return;
    setSaving(true);
    try { await onSave(value); }
    finally { setSaving(false); }
  }

  return <section aria-label="Task description" className="min-w-0 space-y-1.5 sm:col-span-3">
    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
      <label htmlFor={field} className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Description</label>
      <div className="flex flex-wrap items-center gap-x-2">
        {(expanded || overflow || open+finished>0) && <button type="button" aria-controls={field} aria-expanded={expanded}
          className={action} onClick={() => setExpanded(current => !current)}>
          <Toggle size={15} aria-hidden />{expanded ? 'Collapse description' : 'Expand description'}
        </button>}
        <RulesLink id={id} />
      </div>
    </div>
    {open+finished>0 && <p id={summary} role="status" aria-label="Action items" aria-atomic="true"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium tabular-nums">
      <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2.5 py-1 text-sky-800 dark:bg-sky-950 dark:text-sky-200">
        <Circle size={13} aria-hidden />{open} open
      </span>
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
        <CheckCircle2 size={13} aria-hidden />{finished} finished
      </span>
    </p>}
    <textarea ref={input} id={field} aria-label="Description" aria-describedby={open+finished ? summary : undefined}
      rows={3} value={value} readOnly={saving} aria-busy={saving}
      className={'block w-full min-w-0 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm leading-6 outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500 dark:border-slate-700 dark:bg-slate-900 ' +
        (expanded ? 'resize-none overflow-hidden' : 'resize-y')}
      onChange={event => setDraft(event.target.value)}
      onBlur={() => void save()}
      placeholder="No description."
    />
  </section>;
}
