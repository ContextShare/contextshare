'use client';

import { useRef, useState } from 'react';
import { GitBranch, Plus, Star, X } from 'lucide-react';
import { touchTarget } from '@cdk/touch-card';
import type { TaskItem, TaskProjectRef } from '@/lib/task-types';
import { projectLabels, projectScope, taskAcceptsProject } from '@/components/projects/assignment-options';
import { projectInput, taskControl } from '../styles';
import { CellMenu } from './board-columns';
import type { TaskRowProps } from './types';

const DEVICE_KINDS = ['linux', 'linux-remote', 'windows', 'macos', 'openclaw-container'] as const;
const emptyForm = { remote: '', deviceId: '', deviceKind: 'linux', directory: '' };
type Save = (ids: string[], primaryId: string | null) => Promise<boolean>;

function canAdd(task: TaskItem, projects: TaskProjectRef[], ids: string[], project: TaskProjectRef) {
  return taskAcceptsProject(task, project) && (!project.maintenance_device_id ||
    !projects.some(p => p.maintenance_device_id && ids.includes(p.id)));
}

// A PATCH replaces all links. Check device scope against the growing selection
// and resolve the entire paste before writing.
export async function commitProjectTags(task: TaskItem, projects: TaskProjectRef[], value: string, save: Save) {
  const ids = [...task.project_ids];
  const remaining: string[] = [];
  let create: string | undefined;
  for (const raw of value.split(',')) {
    const name = raw.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const matches = projects.filter(p => p.display_name.toLowerCase() === key);
    if (!matches.length && !create) {
      create = name;
    } else if (matches.length !== 1) {
      remaining.push(name);
    } else {
      const project = matches[0];
      if (ids.includes(project.id)) continue;
      if (canAdd(task, projects, ids, project)) ids.push(project.id);
      else remaining.push(name);
    }
  }
  const primary = task.project?.id ?? (task.project_ids.length ? null : ids[0]);
  if (ids.length !== task.project_ids.length && !await save(ids, primary)) return null;
  return { token: remaining.join(', '), create };
}

export function ProjectTagInput({ task, projects, onSave, onCreate }: {
  task: TaskItem;
  projects: TaskProjectRef[];
  onSave: Save;
  onCreate: TaskRowProps['onCreateProject'];
}) {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState('');
  const [creating, setCreating] = useState<{ name: string; project?: TaskProjectRef } | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const selected = task.project_ids;
  const primaryId = task.project?.id ?? null;
  const labels = projectLabels(projects);
  const nameOf = (id: string) => labels.get(id) ?? id;

  function closeEditor(restoreFocus = true) {
    if (pending.current) return;
    setOpen(false);
    setToken('');
    setCreating(null);
    setForm(emptyForm);
    setError('');
    if (restoreFocus) trigger.current?.focus();
  }

  async function change(action: () => Promise<unknown>) {
    if (pending.current) return;
    pending.current = true;
    input.current?.focus();
    setBusy(true);
    setError('');
    try {
      await action();
    } catch {
      setError('The board could not confirm the project change. Check the task before retrying.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function save(ids: string[], primary: string | null) {
    const ok = await onSave(ids, primary && ids.includes(primary) ? primary : null);
    if (!ok) setError('The board did not confirm the project assignment. Check the selected projects and retry.');
    return ok;
  }

  function commit(value: string) {
    if (creating || !value.trim()) return;
    void change(async () => {
      const result = await commitProjectTags(task, projects, value, save);
      if (!result) return;
      setToken(result.token);
      if (result.create) setCreating({ name: result.create });
    });
  }

  async function add(project: TaskProjectRef) {
    if (selected.includes(project.id)) return true;
    if (!canAdd(task, projects, selected, project)) {
      setError('The board cannot assign this project because it is archived or outside the task’s device scope.');
      return false;
    }
    return save([...selected, project.id], selected.length ? primaryId : project.id);
  }

  function submitCreate() {
    if (!creating) return;
    void change(async () => {
      const project = creating.project ?? await onCreate({
        name: creating.name,
        remote: form.remote.trim() || undefined,
        deviceId: form.deviceId.trim() || undefined,
        deviceKind: form.deviceKind,
        directory: form.directory.trim() || undefined,
      });
      if (!project) {
        setError('The board did not confirm project creation. Check the project details and retry.');
        return;
      }
      // If assignment fails, retry only the link to the confirmed project.
      setCreating({ ...creating, project });
      if (!await add(project)) return;
      setCreating(null);
      setForm(emptyForm);
    });
  }

  const [name, ...rest] = token.split(',').map(part => part.trim());
  const q = name.toLowerCase();
  const exactMatch = q && projects.some(p => p.display_name.toLowerCase() === q);
  const suggestions = open && !creating ? projects.filter(p => !selected.includes(p.id) &&
    (!q || nameOf(p.id).toLowerCase().includes(q)) && canAdd(task, projects, selected, p)).slice(0, 8) : [];
  const label = selected.length ? selected.map(nameOf).join(', ') : 'No project';

  return (
    <div className="relative shrink-0" data-project-editor={open ? '' : undefined} aria-busy={busy}
      onBlur={event => {
        if (open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) closeEditor(false);
      }}
      onKeyDown={event => {
        if (!open || event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        closeEditor();
      }}>
      <button
        ref={trigger}
        disabled={busy}
        type="button"
        className={touchTarget + ' inline-flex w-full items-center gap-1 rounded-md border border-transparent px-2 py-1 text-left text-xs text-slate-500 hover:border-slate-200 hover:text-slate-700 max-lg:px-1 max-lg:text-sm max-lg:text-sky-800 max-lg:dark:text-sky-300 dark:text-slate-400 dark:hover:border-slate-700 dark:hover:text-slate-200'}
        onClick={(e) => {
          e.stopPropagation();
          if (open) closeEditor();
          else setOpen(true);
        }}
        title={label} aria-expanded={open}
      >
        <GitBranch size={12} className="shrink-0 max-lg:size-4" />
        <span className="min-w-0 max-lg:line-clamp-2 max-lg:[overflow-wrap:anywhere] lg:truncate">{label}</span>
      </button>

      {open && (
        <>
          <button className="fixed inset-0 z-10 cursor-default" onClick={() => closeEditor()} disabled={busy} aria-label="Close project editor" tabIndex={-1} type="button" />
          <CellMenu className="w-80 p-2">
            {error && <p role="alert" className="mb-2 text-xs text-rose-700 dark:text-rose-300">{error}</p>}
            {selected.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1">
                {selected.map((id) => (
                  <span key={id} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${id === primaryId ? 'border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200' : 'border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'}`}>
                    <button type="button" aria-pressed={id === primaryId} aria-label={`Make ${nameOf(id)} primary`}
                      className="flex size-6 items-center justify-center rounded hover:text-sky-500" disabled={busy}
                      onClick={() => change(() => save(selected, id))}>
                      <Star size={12} className={id === primaryId ? '' : 'text-slate-400'} />
                    </button>
                    <span className="max-w-[12rem] [overflow-wrap:anywhere]">{nameOf(id)}</span>
                    <button type="button" aria-label={`Remove ${nameOf(id)}`} disabled={busy}
                      onClick={() => change(() => save(selected.filter(x => x !== id), primaryId))}
                      className="flex size-6 items-center justify-center rounded hover:text-rose-500"><X size={12} /></button>
                  </span>
                ))}
              </div>
            )}

            <input
              ref={input}
              autoFocus
              readOnly={busy || !!creating}
              value={token}
              onChange={event => {
                const value = event.target.value;
                setToken(value);
                const native = event.nativeEvent as InputEvent;
                if (!native.isComposing && value.includes(',') && (!token.includes(',') || native.inputType === 'insertFromPaste')) {
                  commit(value);
                }
              }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || busy || creating) return;
                if (event.key === 'Enter' || event.key === ',') {
                  event.preventDefault();
                  event.stopPropagation();
                  commit(token);
                }
              }}
              placeholder="Type project, comma to add…"
              className={projectInput}
              aria-label="Project tags"
            />

            {creating ? (
              <div className="mt-2 space-y-2 border-t border-slate-200 pt-2 dark:border-slate-800">
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">{creating.project ? 'Add' : 'Create'} project “{creating.name}”</p>
                {!creating.project && <fieldset disabled={busy} className="space-y-2">
                  <input autoFocus value={form.remote} onChange={(e) => setForm({ ...form, remote: e.target.value })} aria-label="Git remote" placeholder="Git remote (optional, e.g. https://github.com/o/r.git)" className={projectInput} />
                  <div className="grid grid-cols-2 gap-2">
                    <input value={form.deviceId} onChange={(e) => setForm({ ...form, deviceId: e.target.value })} aria-label="Device id" placeholder="Device id" className={projectInput} />
                    <select aria-label="Device kind" value={form.deviceKind} onChange={(e) => setForm({ ...form, deviceKind: e.target.value })} className={taskControl + ' w-full'}>
                      {DEVICE_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
                    </select>
                  </div>
                  <input value={form.directory} onChange={(e) => setForm({ ...form, directory: e.target.value })} aria-label="Working directory" placeholder="Working directory on device (optional)" className={projectInput} />
                </fieldset>}
                <div className="flex gap-2">
                  <button type="button" onClick={submitCreate} disabled={busy} className="rounded-md border border-sky-200 bg-white px-3 py-1.5 text-xs text-sky-700 hover:bg-sky-50 disabled:opacity-50 dark:border-sky-900/60 dark:bg-slate-900 dark:text-sky-300">{creating.project ? 'Retry add' : 'Create & add'}</button>
                  <button type="button" disabled={busy} onClick={() => {
                    setToken([creating.name, token].filter(Boolean).join(', '));
                    setCreating(null);
                    setForm(emptyForm);
                    setError('');
                    input.current?.focus();
                  }} className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">Cancel</button>
                </div>
              </div>
            ) : (
              <div className="mt-1 max-h-48 overflow-auto">
                {q && !exactMatch && (
                  <button type="button" disabled={busy} onClick={() => { setCreating({ name }); setToken(rest.join(', ')); }} className="flex w-full items-center gap-1 rounded-md px-2 py-1.5 text-left text-sm text-sky-700 hover:bg-sky-50 dark:text-sky-300 dark:hover:bg-sky-950/40">
                    <Plus size={13} /> Create “{name}”
                  </button>
                )}
                {suggestions.map((p) => (
                  <button key={p.id} type="button" disabled={busy} onClick={() => change(async () => {
                    if (await add(p)) setToken(rest.join(', '));
                  })} className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800">
                    <span className="min-w-0 [overflow-wrap:anywhere]">{nameOf(p.id)}</span>
                    {(p.maintenance_device_id || nameOf(p.id)===p.display_name) &&
                      <span className="truncate text-xs text-slate-400">{projectScope(p) ?? p.canonical_key}</span>}
                  </button>
                ))}
                {!q && suggestions.length === 0 && <p className="px-2 py-1.5 text-xs text-slate-400">No projects yet — type a name to create one.</p>}
              </div>
            )}
          </CellMenu>
        </>
      )}
    </div>
  );
}
