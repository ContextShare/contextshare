'use client';

import { useId, useState } from 'react';
import { FolderGit2, Link2, RefreshCw, Unlink } from 'lucide-react';
import type { RuleCatalog, RuleChange, RuleProject } from '@/lib/rules/library-contract';
import { FullPrompt } from './full-prompt';
import { Help } from './help';
import type { TaskContext } from './library-model';
import { Resolution } from './resolution';
import { button, focus, input, muted, note, panel, primary, warning } from './styles';
import { libraryPath, useRuleChange, useRules, type RuleWriter } from './use-rules';

const notices: Record<RuleChange['action'], string> = {
  save: 'Draft saved. Review and publish when ready.',
  publish: 'Rule published.',
  retire: 'Rule retired.',
  bind: 'Project linked to this task.',
  unbind: 'Direct project link removed.',
};

function Counts({ project }: {project: RuleProject}) {
  return <span className={'block ' + note}>{project.mirrors} mirrored · {project.published} published · {project.drafts} drafts</span>;
}

function Projects({ catalog, project, choose }: {
  catalog: RuleCatalog; project: RuleProject; choose: (id: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const shown = catalog.projects.filter(p => (p.name + ' ' + p.repository + ' ' + (p.sourceRepository ?? '')).toLowerCase().includes(filter.trim().toLowerCase()));
  return <section className={panel} aria-label="Your projects">
    <div className="space-y-2 p-3">
      <h2 className="font-semibold">Projects · {catalog.projects.length}</h2>
      <input type="search" className={input} placeholder="Find a project or repository" aria-label="Filter projects"
        value={filter} onChange={event => setFilter(event.target.value)} />
    </div>
    <div className="max-h-[30vh] overflow-y-auto border-t border-slate-200 p-2 lg:max-h-[65vh] dark:border-slate-700">
      {!shown.length && <p role="status" className={muted + ' p-2'}>No matching projects.</p>}
      {shown.map(p => <button key={p.id} type="button" aria-pressed={project.id === p.id}
        className={'flex w-full items-start gap-2 rounded-md p-2 text-left text-sm focus-visible:ring-inset' + focus +
          (project.id === p.id ? ' bg-sky-50 text-sky-950 dark:bg-sky-950 dark:text-sky-100' :
            ' hover:bg-slate-100 dark:hover:bg-slate-800')}
        onClick={() => choose(p.id)}>
        <FolderGit2 size={16} aria-hidden className="mt-0.5 shrink-0 text-sky-700 dark:text-sky-300" />
        <span className="min-w-0">
          <span className="block font-medium">{p.name}</span>
          <span className={'block ' + note}>{p.sourceRepository ?? p.repository}</span>
          <Counts project={p} />
        </span>
      </button>)}
    </div>
  </section>;
}

function Binding({ task, project, writer }: {task: TaskContext; project: RuleProject; writer: RuleWriter}) {
  const [confirm, setConfirm] = useState(false);
  const source = task.sources.find(row => row.id === project.boundBy);
  const bound = !!project.boundBy;
  const direct = project.boundBy === task.taskId;
  const unlink = direct && project.removable;
  const action = unlink ? 'unbind' : 'bind';
  return <div className="space-y-2">
    <p className={muted}>{!bound ? 'Link this project to preview its rules for this task.'
      : unlink ? 'This task has a private Rules link.'
      : direct ? 'The project is already in the preview. Add a private Rules link to include eligible sessions without a project.'
      : 'Inherited from ' + (source?.title || 'an ancestor task') + '.'}</p>
    {!confirm ?
      <button className={button} type="button" onClick={() => {writer.clear(); setConfirm(true);}}>
        {unlink ? <Unlink size={15} aria-hidden /> : <Link2 size={15} aria-hidden />}
        {unlink ? 'Unlink project' : direct ? 'Add private Rules link' : bound ? 'Link directly' : 'Link project'}
      </button> : <div className={warning + ' space-y-2'}>
        <p>{unlink ? 'Remove this direct Rules link? Inherited links may still apply.' :
          'Apply this project’s rules to this task and eligible descendants? A direct link supersedes higher-level project links on this branch.'}
          {' '}This private link leaves Git and sharing permissions unchanged.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary} disabled={writer.busy}
            onClick={() => void writer.change({action, projectId: project.id, taskId: task.taskId})}>
            {unlink ? 'Confirm unlink' : 'Confirm link'}
          </button>
          <button type="button" className={button} disabled={writer.busy}
            onClick={() => {writer.clear(); setConfirm(false);}}>Cancel</button>
        </div>
        {writer.error && <p role="alert">{writer.error}</p>}
      </div>}
  </div>;
}

export function RuleLibrary({ task }: {task?: TaskContext}) {
  const projectInput = useId();
  const [choice, setChoice] = useState<string>();
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<{projectId: string; files: string[] | null}>();
  const taskId = task?.taskId ?? null;
  const {state, refresh} = useRules<RuleCatalog>(libraryPath + (taskId ? '?task_id=' + encodeURIComponent(taskId) : ''));
  const writer = useRuleChange((action, projectId) => {
    setChoice(projectId);
    setNotice(notices[action]);
    refresh();
  });
  function choose(id: string) {
    if (writer.busy) return;
    writer.clear();
    setPreview(undefined);
    setChoice(id);
    setNotice('');
  }
  if (state.status === 'loading') return <p role="status" className={muted}>Loading project rules…</p>;
  if (state.status !== 'ready' || state.data.taskId !== taskId) return <div className={warning} role="alert">
    <p>Could not verify the available projects.</p>
    <button className={button} type="button" onClick={refresh}>Retry library</button>
  </div>;
  const catalog = state.data;
  const bound = catalog.projects.filter(p => p.boundBy);
  const project = catalog.projects.find(p => p.id === choice) ?? (task && bound.length > 1 ? undefined :
    catalog.projects.find(p => p.id === catalog.selected && (!task || p.boundBy)) ?? bound[0] ?? catalog.projects[0]);
  const ready = !task || !!project?.boundBy;
  const otherBinding = bound.length > 0;
  const reload = <button type="button" className={button} disabled={writer.busy} aria-label="Refresh library"
    onClick={() => {setNotice(''); refresh();}}><RefreshCw size={15} aria-hidden />Refresh</button>;
  return <div className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className="font-semibold">{task ? 'Project and task rules' : 'Project library'}</h2>
        <p className={note}>{catalog.delivery ? 'Published additions are available to eligible agents.' :
          'Preview only. Agent delivery is disabled.'} Git mirrors are read-only references.</p>
      </div>
      {reload}
    </div>
    {notice && <p role="status" className="rounded-md bg-emerald-50 p-3 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">{notice}</p>}
    {task && catalog.projects.length > 0 && <div className="space-y-1">
      <div className="flex items-center gap-1">
        <label htmlFor={projectInput} className="font-medium">Project</label>
        <Help name="About project selection">
          <p>Choose one linked project to include its matching rules before the task briefs.</p>
          <p>Choosing another project only changes this view. Linking it requires confirmation.</p>
        </Help>
      </div>
      <select id={projectInput} aria-label="Project for task" title="Choose a linked project for this prompt"
        className={input} value={project?.id ?? ''} disabled={writer.busy}
        onChange={event => choose(event.target.value)}>
        {!project && <option disabled value="">Choose a linked project</option>}
        {catalog.projects.map(p => <option key={p.id} value={p.id}>
          {p.name} · {p.sourceRepository ?? p.repository}{p.boundBy ? ' · linked' : ''}
        </option>)}
      </select>
    </div>}
    {!catalog.projects.length ? <div className={panel + ' p-4'}>
      <p className={muted}>{task ? 'No eligible private project is available for this task.' :
        'No eligible projects yet. Your own repository projects appear here even before you create a task.'}</p>
    </div> : project && <div className={task ? 'space-y-3' : 'grid items-start gap-4 lg:grid-cols-[minmax(17rem,0.73fr)_minmax(0,1.65fr)]'}>
      {!task && <Projects catalog={catalog} project={project} choose={choose} />}
      <div key={project.id} className={task ? 'min-w-0 space-y-4' : panel + ' space-y-4 p-3 sm:p-5'}>
        <div>
          {!task && <h2 className="text-lg font-semibold">{project.name}</h2>}
          <code className="text-xs">{project.sourceRepository ?? project.repository}</code>
          {project.sourceRepository && <p className={note}>Registered as <code>{project.repository}</code></p>}
          <Counts project={project} />
        </div>
        {task && <Binding task={task} project={project} writer={writer} />}
        {ready && <Resolution project={project} task={task} writer={writer}
          files={preview?.projectId === project.id ? preview.files : []}
          apply={files => setPreview({projectId: project.id, files})} />}
      </div>
    </div>}
    {task && !ready && <>
      {otherBinding && <p className={note}>Choose a linked project to view the full prompt.</p>}
      <FullPrompt task={task} blocked={otherBinding} />
    </>}
  </div>;
}
