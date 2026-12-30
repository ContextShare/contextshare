'use client';

import { RulesLink } from '@features/rules/link';
import { OwnerTaskLinks } from '@/components/component-navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Circle } from 'lucide-react';
import { TaskDescriptionHistory } from './task-description-history';
import { useTaskHistoryHeaders } from './use-task-history-headers';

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

type Draft = { original: string; text: string; fromHistory?: boolean; conflict?: { current: string; attempted: string } };
type Props = {
  id: string;
  owned?: boolean;
  stored: string;
  onSave: (text: string, original: string) => Promise<boolean | { current: string }>;
  onDraftChange?: (busy: boolean) => void;
};

export function TaskDescription({id,owned,stored,onSave,onDraftChange}: Props) {
  const [draft,setDraft] = useState<Draft>();
  const [saving,setSaving] = useState(false);
  const headers = useTaskHistoryHeaders();
  const [changedIdentity,setChangedIdentity] = useState(false);
  const value = draft?.text ?? stored;
  const conflict = draft?.conflict;
  const fromHistory = draft?.fromHistory && !conflict;
  const overLimit = value.length > 4000;
  const {open,finished} = checklistCounts(value);
  const [expanded,setExpanded] = useState(open+finished>0);
  const [overflow,setOverflow] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const field = useId();
  const summary = field+'-actions';
  const warning = field+'-conflict';
  const instructions = field+'-history';
  const describedBy = [open+finished ? summary : '', conflict ? warning : '', fromHistory ? instructions : ''].filter(Boolean).join(' ');
  const Toggle = expanded ? ChevronUp : ChevronDown;

  useEffect(() => { onDraftChange?.(!!draft || saving); },[draft,saving,onDraftChange]);
  useEffect(() => {
    if (!fromHistory) return;
    // The editor stays inert until the history dialog closes and releases focus.
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  },[fromHistory]);

  // A refresh may confirm a write whose response was lost. Never silently
  // replace a draft's original text with a newer background read.
  useEffect(() => {
    if (!saving && draft && !draft.fromHistory && !draft.conflict && stored===draft.text) setDraft(undefined);
  },[draft,stored,saving]);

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

  async function save(reviewed = false) {
    if (saving || overLimit || !draft || ((conflict || fromHistory) && !reviewed)) return;
    if (!conflict && value===stored) return;
    try { headers(); }
    catch { setChangedIdentity(true); return; }
    setSaving(true);
    try {
      // A second writer may also change the text during reconciliation.
      // Pin each explicit save to the version the user actually reviewed.
      const result = await onSave(value, conflict?.current ?? draft.original);
      if (!result) return;
      if (result === true || result.current === value) setDraft(undefined);
      else setDraft({ ...draft, conflict: { current: result.current, attempted: value } });
    }
    finally { setSaving(false); }
  }

  async function restore(text:string) {
    if (draft || saving || text === stored || text.length > 4000) return;
    setSaving(true);
    try {
      const result = await onSave(text,stored);
      if (!result) throw Error();
      if (result && result !== true && result.current !== text) {
        setDraft({text, original:stored, conflict:{ current:result.current, attempted:text }});
      }
    } finally { setSaving(false); }
  }

  return <section aria-label="Task description" className="min-w-0 space-y-1.5 sm:col-span-3">
    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
      <label htmlFor={field} className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Description</label>
      <div className="flex flex-wrap items-center gap-x-2">
        {(expanded || overflow || open+finished>0) && <button type="button" aria-controls={field} aria-expanded={expanded}
          className={action} onClick={() => setExpanded(current => !current)}>
          <Toggle size={15} aria-hidden />{expanded ? 'Collapse description' : 'Expand description'}
        </button>}
        <RulesLink id={id} className={action} />
        {owned && <OwnerTaskLinks id={id} className={action} />}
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
    {conflict && <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
      <p role="alert" id={warning}>The task description changed elsewhere. Your draft is still here and autosave is paused.
        Compare the saved version with your draft below, then edit your draft to combine the changes.</p>
      <p className="font-semibold">Saved description</p>
      <pre aria-label="Saved description" tabIndex={0}
        className="max-h-60 overflow-auto whitespace-pre-wrap rounded bg-white/70 p-2 font-sans [overflow-wrap:anywhere] dark:bg-slate-900">
        {conflict.current || 'No description.'}
      </pre>
      <p className="font-semibold">Your draft</p>
    </div>}
    {fromHistory && <p role="status" id={instructions} className="text-sm text-slate-700 dark:text-slate-200">
      Editing a copy from history. Autosave is paused until you save or discard this draft.
    </p>}
    {changedIdentity && <p role="alert" className="text-sm text-amber-800 dark:text-amber-200">
      The task editor could not save your draft because your sign-in changed. Reload the task before continuing.
    </p>}
    <textarea ref={input} id={field} aria-label="Description" aria-describedby={describedBy || undefined}
      rows={3} value={value} readOnly={saving} aria-busy={saving}
      className={'block w-full min-w-0 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm leading-6 outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500 dark:border-slate-700 dark:bg-slate-900 ' +
        (expanded ? 'resize-none overflow-hidden' : 'resize-y')}
      onChange={event => {
        const text = event.target.value;
        setDraft(previous => ({ ...previous, original: previous?.original ?? stored, text }));
      }}
      onBlur={() => void save()}
      placeholder="No description."
    />
    {overLimit && <p role="alert" className="text-sm text-amber-800 dark:text-amber-200">
      The task editor can save up to 4,000 characters. Shorten this description by {(value.length-4000).toLocaleString()} before saving.
    </p>}
    {fromHistory && <div className="flex flex-wrap items-center gap-2">
      <button type="button" disabled={saving || overLimit || value===stored}
        className={action+' disabled:opacity-50'} onClick={()=>void save(true)}>
        Save as new description
      </button>
      <button type="button" disabled={saving} className={action+' disabled:opacity-50'}
        onClick={()=>{setDraft(undefined); input.current?.focus();}}>
        Discard description draft
      </button>
    </div>}
    {conflict && <div className="flex flex-wrap items-center gap-2">
      <button type="button" disabled={saving || overLimit || value===conflict.attempted || value===conflict.current}
        className={action+' disabled:opacity-50'} onClick={() => void save(true)}>
        Save merged description
      </button>
      <button type="button" disabled={saving} className={action+' disabled:opacity-50'}
        onClick={() => { setDraft(undefined); input.current?.focus(); }}>
        Discard draft and use saved description
      </button>
    </div>}
    <TaskDescriptionHistory taskId={id} stored={stored} disabled={saving || !!draft}
      onEdit={text=>{
        if (draft || saving) return;
        setExpanded(true);
        setDraft({text,original:stored,fromHistory:true});
      }}
      onRestore={restore} key={stored} />
  </section>;
}
