import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { RuleEntry, RuleHistory, RuleRevision } from '@/lib/rules/library-contract';
import { byteLength, editable, relativeFiles, sourceKind, type RuleScope } from './library-model';
import { button, codeBlock, input, muted, note, primary, warning } from './styles';
import { libraryPath, useRules, type RuleWriter } from './use-rules';

export type Edit = { mode: 'save'; row?: RuleEntry; restore?: RuleRevision } |
  { mode: 'publish' | 'retire' | 'history'; row: RuleEntry };

export function ShortDigest({ value }: {value: RuleRevision}) {
  return <span>SHA-256 <code title={value.digest}>{value.digest.slice(0, 12)}</code></span>;
}

export function Revision({ value }: {value: RuleRevision}) {
  const { source } = value;
  return <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
    <p className="font-medium">{value.title} · rev {value.revision} · {value.state}</p>
    <p className={note}>{sourceKind(value)} · {new Date(value.createdAt).toLocaleString()}</p>
    {source && <div className={note}>
      <p>Source <code>{source.repository}</code></p>
      <p>File <code>{source.path}</code></p>
      <p>Commit <code>{source.commit}</code></p>
      {source.parentCommit !== source.commit && <p>Parent commit <code>{source.parentCommit}</code></p>}
    </div>}
    <p className={note}>{value.paths.length ? 'Matches ' + value.paths.join(' or ') : 'No path restrictions'}</p>
    <p className="whitespace-pre-wrap"><strong>Rationale</strong> · {value.rationale}</p>
    <pre tabIndex={0} className={codeBlock}>{value.text}</pre>
    <p className={note}>SHA-256 · <code>{value.digest}</code></p>
  </div>;
}

function History({ scope, row, restore }: {scope: RuleScope; row: RuleEntry; restore: (item: RuleRevision) => void}) {
  const query = new URLSearchParams({project_id: scope.projectId, rule_id: row.latest.id});
  if (scope.taskId) query.set('task_id', scope.taskId);
  const {state, refresh} = useRules<RuleHistory>(libraryPath + '?' + query);
  if (state.status === 'loading') return <p role="status" className={muted}>Checking revision history…</p>;
  if (state.status !== 'ready') return <div role="alert" className={warning}>
    Unable to read history. <button className={button} onClick={refresh} type="button">Retry history</button>
  </div>;
  const latest = state.data.revisions[0];
  if (latest?.id !== row.latest.id || latest.revision !== row.latest.revision) {
    return <p role="alert" className={warning}>This rule changed. Close this dialog and refresh the library before editing.</p>;
  }
  return <div className="space-y-3">
    <p className={muted}>Up to 64 revisions, most recent first. Restoring creates a new draft.</p>
    {state.data.revisions.map(item => <details key={item.revision} className="rounded-md border border-slate-200 px-3 dark:border-slate-700">
      <summary className="cursor-pointer py-3 font-medium">Revision {item.revision} · {item.state} · {item.title}</summary>
      <div className="space-y-2 pb-3">
        <Revision value={item} />
        {item.id === latest.id && item.revision < latest.revision && editable(latest, scope.taskId) && editable(item, scope.taskId) &&
          <button type="button" className={button} onClick={() => restore(item)}>Restore revision {item.revision} as draft</button>}
      </div>
    </details>)}
  </div>;
}

function Form({ scope, edit, writer, close }: {
  scope: RuleScope; edit: Edit; writer: RuleWriter; close: () => void;
}) {
  const {mode, row} = edit;
  const latest = row?.latest;
  const revision = mode === 'save' ? edit.restore ?? latest : latest;
  const [title, setTitle] = useState(revision?.title ?? '');
  const [text, setText] = useState(revision?.text ?? '');
  const [paths, setPaths] = useState(revision?.paths.join('\n') ?? '');
  const [reason, setReason] = useState('');
  const titleField = useRef<HTMLInputElement>(null);
  const reasonField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { (titleField.current ?? reasonField.current)?.focus(); }, []);
  const patterns = relativeFiles(paths, true);
  const bytes = byteLength(text);
  const valid = !writer.busy && !!reason.trim() && reason.trim().length <= 500 &&
    (mode !== 'save' || (!!title.trim() && title.trim().length <= 100 && !!text.trim() && bytes <= 65536 && patterns !== null));
  const action = mode === 'save' ? 'Save draft' : mode === 'publish' ? 'Confirm publish' : 'Confirm retirement';
  return <form className="space-y-3" onSubmit={event => {
    event.preventDefault();
    if (!valid || (latest && !editable(latest, scope.taskId))) return;
    const common = {...scope, revision: latest?.revision ?? 0, rationale: reason.trim()};
    if (mode === 'save' && patterns) {
      void writer.change({...common, action: mode, id: latest?.id ?? null, title: title.trim(), text, paths: patterns});
    } else if ((mode === 'publish' || mode === 'retire') && latest) {
      void writer.change({...common, action: mode, id: latest.id});
    }
  }}>
    {mode === 'save' ? <>
      {revision && <div className={note + ' rounded-md bg-slate-50 p-3 [overflow-wrap:anywhere] dark:bg-slate-950/50'}>
        <p className="font-medium">{edit.restore ? 'Restoring' : 'Based on'} {revision.title} · rev {revision.revision} · <ShortDigest value={revision} /></p>
        <p className="whitespace-pre-wrap">Revision rationale · {revision.rationale}</p>
      </div>}
      <p className={muted}>Saving a draft leaves any published revision active.</p>
      <label className="block space-y-1 font-medium">Rule title
        <input type="text" ref={titleField} required autoComplete="off" className={input} value={title} disabled={writer.busy}
          aria-invalid={title.trim().length > 100} onChange={event => setTitle(event.target.value)} />
      </label>
      {title.trim().length > 100 && <p role="alert" className={warning}>Use up to 100 characters for the title.</p>}
      <label className="block space-y-1 font-medium">Markdown
        <textarea required rows={7} autoComplete="off" spellCheck={false} disabled={writer.busy}
          className={input + ' font-mono'} value={text} aria-invalid={bytes > 65536}
          onChange={event => setText(event.target.value)} />
      </label>
      <p className={bytes > 65536 ? warning : note}>{bytes.toLocaleString()} of 65,536 UTF-8 bytes. Keep credentials out of rules.</p>
      <label className="block space-y-1 font-medium">Path conditions
        <textarea rows={2} autoComplete="off" spellCheck={false} disabled={writer.busy}
          className={input + ' font-mono'} value={paths} aria-invalid={!patterns} onChange={event => setPaths(event.target.value)} />
      </label>
      <p className={patterns ? note : warning}>Optional. Enter up to 16 repository paths, one per line, such as
        {' '}<code>README.md</code> or <code>src/**</code>. Leave blank to apply throughout this scope.</p>
    </> : latest && <>
      <div className={mode === 'publish' ? muted : warning}>
        {mode === 'publish' ? 'Publishing activates this draft for matching work.' :
          'Retiring withdraws the rule, including any previously published revision. Its history is retained.'}
      </div>
      <Revision value={latest} />
    </>}
    <label className="block space-y-1 font-medium">Rationale
      <textarea rows={2} ref={reasonField} required value={reason} autoComplete="off" className={input} disabled={writer.busy}
        aria-invalid={reason.trim().length > 500} onChange={event => setReason(event.target.value)} />
    </label>
    <p className={reason.trim().length > 500 ? warning : note}>Explain this change in up to 500 characters.</p>
    {writer.error && <p role="alert" className={warning}>{writer.error}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="submit" className={primary} disabled={!valid}>{writer.busy ? 'Saving…' : action}</button>
      <button type="button" className={button} disabled={writer.busy} onClick={close}>Cancel</button>
    </div>
  </form>;
}

export function Editor({ initial, scope, source, writer, close }: {
  initial: Edit; scope: RuleScope; source: string; writer: RuleWriter; close: () => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [edit, setEdit] = useState(initial);
  useEffect(() => {
    const element = modal.current!;
    const trigger = document.activeElement;
    element.showModal();
    element.querySelector<HTMLElement>('input, textarea')?.focus();
    return () => {
      element.close();
      if (!document.hidden && trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);
  const label = edit.mode === 'history' ? 'Revision history' : edit.mode === 'publish' ? 'Publish rule' :
    edit.mode === 'retire' ? 'Retire rule' : edit.row ? 'Edit draft' : scope.taskId ? 'New task rule' : 'New project rule';
  return <dialog ref={modal} aria-labelledby="rule-editor-label"
    aria-describedby={edit.mode === 'save' ? 'rule-editor-privacy' : undefined}
    className="m-auto max-h-[90dvh] w-[calc(100%-1rem)] max-w-2xl overflow-y-auto rounded-xl bg-white p-4 text-sm text-slate-950 shadow-xl backdrop:bg-slate-950/60 dark:bg-slate-900 dark:text-slate-50 sm:p-6"
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => {event.preventDefault(); if (!writer.busy) close();}}>
    <div className="mb-4 flex items-start justify-between gap-2">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <h2 id="rule-editor-label" className="text-lg font-semibold">{label}</h2>
        <p className={note}>{source}</p>
        {edit.mode === 'save' && <p className={note + ' mt-1'} id="rule-editor-privacy">
          Save before switching tabs. For privacy, hiding this tab clears unsaved edits.
        </p>}
      </div>
      <button type="button" aria-label="Close rule dialog" className={button} disabled={writer.busy} onClick={close}>
        <X size={16} aria-hidden />
      </button>
    </div>
    {edit.mode === 'history' ? <History scope={scope} row={edit.row}
      restore={restore => setEdit({mode: 'save', row: edit.row, restore})} /> :
      <Form scope={scope} edit={edit} writer={writer} close={close} />}
  </dialog>;
}
