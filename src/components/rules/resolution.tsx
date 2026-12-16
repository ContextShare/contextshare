import { useId, useState } from 'react';
import { Plus } from 'lucide-react';
import type { RuleEntry, RuleProject, RuleResolution } from '@/lib/rules/library-contract';
import { Editor, Revision, ShortDigest, type Edit } from './editor';
import { FullPrompt } from './full-prompt';
import { Help } from './help';
import { blockedReason, decision, editable, fullPrompt, relativeFiles, sourceKind, type PreviewMode, type TaskContext } from './library-model';
import { button, input, muted, note, panel, primary, warning } from './styles';
import { libraryPath, useRules, type RuleWriter } from './use-rules';

type Props = {
  project: RuleProject;
  task?: TaskContext;
  writer: RuleWriter;
  files: string[] | null;
};
const matches = (row: RuleEntry) => !['inactive', 'miss', 'unresolved'].includes(row.match);

function Instructions({ row, task, open }: {row: RuleEntry; task?: TaskContext; open: (edit: Edit) => void}) {
  const [expanded, setExpanded] = useState(false);
  const {latest, active} = row;
  const previous = active?.revision !== latest.revision ? active : null;
  const shown = active ?? latest;
  const allowed = editable(latest, task?.taskId ?? null);
  const from = task?.sources.find(t => t.id === latest.taskId);
  return <details className={panel + ' px-3'} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary className="cursor-pointer py-3">
      <span className="font-semibold">{shown.title}</span>
      <span className={'ml-2 text-xs font-medium ' + (matches(row) ? 'text-emerald-700 dark:text-emerald-300' :
        row.match === 'unresolved' ? 'text-amber-800 dark:text-amber-300' : 'text-slate-600 dark:text-slate-300')}>
        {matches(row) ? 'Matched' : row.match === 'unresolved' ? 'Needs files' : row.match === 'miss' ? 'Skipped' : 'Inactive'}
      </span>
      <span className={'mt-1 block ' + note}>
        {sourceKind(shown)}{from && ' · ' + from.title} · rev {shown.revision} · {shown.state}
        {previous && ' · draft rev ' + latest.revision}
      </span>
      {shown.source && <code className={'block ' + note}>{shown.source.path} @ {shown.source.commit.slice(0, 12)}</code>}
      {latest.state === 'draft' && <span className={'block ' + note}>
        {previous && 'Draft · ' + (latest.title !== shown.title ? latest.title + ' · ' : '')}
        <ShortDigest value={latest} />
      </span>}
      <span className="mt-1 block">{decision(row)}</span>
    </summary>
    {expanded && <div className="space-y-3 border-t border-slate-200 py-3 dark:border-slate-700">
      {previous && <p className={note}>Revision {previous.revision} remains active while the newer draft is under review.</p>}
      {previous && <Revision value={previous} />}
      <Revision value={latest} />
      {!allowed && <p className={note}>{latest.kind !== 'addition' ? 'Read-only Git mirror.' :
        latest.taskId ? 'Edit this addition on the task that defines it.' : 'Edit this addition in the project library.'}</p>}
      <div className="flex flex-wrap gap-2">
        {allowed && latest.state === 'draft' &&
          <button type="button" className={primary} onClick={() => open({mode: 'publish', row})}>Publish</button>}
        {allowed && <button type="button" className={button} onClick={() => open({mode: 'save', row})}>
          {latest.state === 'draft' ? 'Edit draft' : 'Create draft'}
        </button>}
        <button type="button" className={button} onClick={() => open({mode: 'history', row})}>History</button>
        {allowed && latest.state !== 'retired' &&
          <button type="button" className={button} onClick={() => open({mode: 'retire', row})}>Retire</button>}
      </div>
    </div>}
  </details>;
}

function Result({ project, task, files, writer }: Props) {
  const scope = { projectId: project.id, taskId: task?.taskId ?? null };
  const {state, refresh} = useRules<RuleResolution>(libraryPath, JSON.stringify({...scope, paths: files}));
  const [edit, setEdit] = useState<Edit>();
  const open = (value?: Edit) => { writer.clear(); setEdit(value); };
  if (state.status === 'loading') return <p className={muted} role="status">Resolving rules…</p>;
  if (state.status !== 'ready' || state.data.projectId !== scope.projectId || state.data.taskId !== scope.taskId) {
    return <div className={warning} role="alert">Could not verify this preview.{' '}
      <button type="button" className={button} onClick={refresh}>Retry preview</button>
    </div>;
  }
  const data = state.data;
  const combined = fullPrompt(data, task);
  const n = data.rules.filter(matches).length;
  return <>
    <section aria-label="Rules in scope" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Rules in scope · {data.rules.length}</h3>
        <button type="button" className={primary} onClick={() => open({mode: 'save'})} disabled={writer.busy}>
          <Plus size={15} aria-hidden />{task ? 'New task rule' : 'New project rule'}
        </button>
      </div>
      {combined === null ? <div role="alert" className={warning}>
        <p className="font-medium">Rule preview blocked</p>
        {(data.issues.length ? data.issues : ['unavailable']).map(issue => <p key={issue}>{blockedReason(issue)}</p>)}
      </div> : <p role="status" className={muted}>
        {n} of {data.rules.length} matched · {data.bytes.toLocaleString()} rule bytes.
        {n > 1 && ' Identical instructions appear once.'}
      </p>}
      {!data.rules.length && <p className={note}>There are no rules in this scope yet. Create a draft to get started.</p>}
      <div className="max-h-[65vh] space-y-2 overflow-y-auto">
        {data.rules.map(row => <Instructions key={row.latest.id} row={row} task={task} open={open} />)}
      </div>
    </section>
    {combined !== null ? <FullPrompt report={data} project={project} task={task} /> :
      task && <FullPrompt task={task} blocked />}
    {edit && <Editor initial={edit} scope={scope} writer={writer} close={() => open()}
      source={project.repository + (task ? ' · ' + task.sources.at(-1)?.title : ' · Project library')} />}
  </>;
}

const modes = {
  defaults: 'Preview rules without file conditions. Use this when no files changed.',
  files: 'Check rules against up to 256 paths from the repository root, one per line.',
  unknown: 'If a rule depends on a path, the full preview waits until you specify the files.',
};
const previewHint = 'Recheck the rules and rebuild this preview without saving any changes.';

export function Resolution({ apply, ...props }: Props & {apply: (paths: string[] | null) => void}) {
  const control = useId();
  const {files} = props;
  const [mode, setMode] = useState<PreviewMode>(files === null ? 'unknown' : files.length ? 'files' : 'defaults');
  const [raw, setRaw] = useState(files?.join('\n') ?? '');
  const paths = mode === 'unknown' ? null : mode === 'defaults' ? [] : relativeFiles(raw, false);
  const invalid = mode === 'files' && !paths?.length;
  const changed = invalid || JSON.stringify(files) !== JSON.stringify(paths);
  return <>
    <section aria-label="Path preview" className="space-y-2 rounded-lg bg-slate-50 p-3 dark:bg-slate-950/50">
      <div className="flex items-center gap-1">
        <label htmlFor={control} className="font-medium" title="Check which rules match paths without reading files">Path preview</label>
        <Help name="About path preview">
          <p>Check which rules would apply. PCP uses paths only and never reads or uploads the files.</p>
          <p><strong>No changed files</strong> — {modes.defaults}</p>
          <p><strong>Specific files</strong> — {modes.files} For example, <code>docs/setup.md</code> matches <code>docs/**</code>.</p>
          <p><strong>Files unknown</strong> — {modes.unknown}</p>
        </Help>
      </div>
      <select id={control} className={input} value={mode} title={modes[mode]} aria-describedby={control + '-hint'}
        onChange={event => setMode(event.target.value as PreviewMode)}>
        <option value="defaults" title={modes.defaults}>No changed files</option>
        <option value="files" title={modes.files}>Specific files</option>
        <option value="unknown" title={modes.unknown}>Files unknown</option>
      </select>
      <p className={note} id={control + '-hint'}>{modes[mode]} Only paths go to PCP. Files are never read or uploaded.</p>
      {mode === 'files' && <label className="block space-y-1 font-medium">Changed file paths
        <textarea className={input + ' font-mono'} rows={3} autoComplete="off" spellCheck={false} value={raw} aria-describedby={control + '-hint'}
          onChange={event => setRaw(event.target.value)} aria-invalid={!!raw && invalid} placeholder="src/ui/Cart.tsx" />
      </label>}
      {invalid && raw && <p role="alert" className={warning}>Use exact relative paths up to 512 characters, without wildcards or parent folders.</p>}
      {changed && <div className="flex items-center gap-1">
        <button type="button" className={button} title={previewHint} onClick={() => apply(paths)} disabled={invalid}>Preview selection</button>
        <Help name="About preview selection">
          <p>{previewHint} Review which rules match and why before copying the prompt.</p>
          <p>Only the selected paths are checked. Your files stay on your device.</p>
        </Help>
      </div>}
    </section>
    {changed ? <p role="status" className={muted}>Apply the selection to update the prompt.</p> :
      <Result {...props} />}
  </>;
}
