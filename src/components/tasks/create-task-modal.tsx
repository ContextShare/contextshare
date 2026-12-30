'use client';

import Link from 'next/link';
import { useId, useRef, useState, type FormEvent } from 'react';
import { button, control, link, primary, quiet } from '@cdk/styles';
import { Modal } from '@/components/modal';
import { uiAuthHeaders } from '@/lib/client-auth';
import { readJsonResponse } from '@/lib/http';
import type { BoardView } from '@/lib/task-types';

type Destination = { kind: 'root' } | { kind: 'task' | 'category'; id: string; title: string };
type Created = { id: string; title: string; parent_id: string | null };
export type TaskCreation = { open: (target: Destination) => void; created?: Created };

export function useTaskCreation(onCreated?: (task: Created) => void, board?: BoardView | null) {
  const [target, setTarget] = useState<Destination>();
  const [created, setCreated] = useState<Created>();
  const creation: TaskCreation = { open: setTarget, created };
  // Keep the destination fixed even if a live refresh moves or removes a row.
  const available = board === undefined || !!board && (!target || target.kind === 'root' ||
    (target.kind === 'task' ? board.tasks : board.categories).some(row => row.id === target.id));
  const dialog = target && <CreateTaskModal target={target} available={available} onClose={() => setTarget(undefined)}
    onCreated={task => {
      setTarget(undefined);
      setCreated(task);
      onCreated?.(task);
    }} />;
  return { creation, dialog };
}

export function CreatedTaskNotice({ task }: { task: Created }) {
  return <p role="status" className="text-sm [overflow-wrap:anywhere]">
    {task.parent_id ? 'Subtask' : 'Task'} created. <Link className={link} href={'/tasks/' + encodeURIComponent(task.id)}>{task.title}</Link>
  </p>;
}

function CreateTaskModal({ target, available, onClose, onCreated }: {
  target: Destination; available: boolean; onClose: () => void; onCreated: (task: Created) => void;
}) {
  const destination = useId();
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const [state, setState] = useState<'idle' | 'saving' | 'uncertain'>('idle');
  const pending = useRef(false);
  const [identity] = useState(uiAuthHeaders);
  const parentId = target.kind === 'task' ? target.id : null;
  const topicId = target.kind === 'category' ? target.id : null;
  const kind = parentId ? 'subtask' : 'task';
  const busy = state === 'saving';
  const valid = state === 'idle' && available && !!title.trim();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !valid) return;
    const headers = uiAuthHeaders();
    if ((!headers.Authorization && !headers['X-PCP-CSRF']) ||
        headers.Authorization !== identity.Authorization || headers['X-PCP-CSRF'] !== identity['X-PCP-CSRF']) {
      setError('Unable to create this task on the board because your sign-in changed. Reload the page.');
      return;
    }
    pending.current = true;
    setState('saving');
    setError('');
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    let task: Created;
    try {
      const res = await fetch('/api/v1/tasks', {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(), description: description.trim() ? description : undefined,
          priority: priority === '' ? undefined : Number(priority),
          parent_id: parentId ?? undefined, topic_id: topicId ?? undefined,
        }),
      });
      const data = await readJsonResponse(res, {
        consequence: 'Unable to create task', moduleProcess: 'task board', fallbackCause: 'invalid response',
      });
      if (res.status >= 400 && res.status < 500) {
        setError(typeof data?.error === 'string' ? data.error : 'Unable to create this task. The board rejected the request.');
        pending.current = false;
        setState('idle');
        return;
      }
      if (!res.ok || data?.success !== true || typeof data.id !== 'string' || !data.id ||
          typeof data.title !== 'string' || !data.title || data.parent_id !== parentId ||
          (!parentId && data.topic_id !== topicId)) throw new Error();
      task = data;
    } catch {
      // An interrupted response may follow a committed insert. Don't replay it.
      setError('The board did not confirm task creation. Check the task list before starting another task.');
      pending.current = false;
      setState('uncertain');
      return;
    } finally {
      window.clearTimeout(timeout);
    }
    // A failed list refresh must never resubmit a confirmed creation.
    onCreated(task);
  }

  return <Modal title={'Add ' + kind} onClose={() => { if (!pending.current) onClose(); }}>
    <form className="space-y-4 p-4 text-sm text-slate-900 dark:text-slate-100 sm:p-5" onSubmit={submit} aria-busy={busy}>
      <p id={destination} className={quiet + ' [overflow-wrap:anywhere]'}>
        {target.kind === 'root' ? 'Top-level task · Unassigned' : <>
          {target.kind === 'task' ? 'Parent task' : 'Top-level task in category'} · <strong>{target.title}</strong>
        </>}
      </p>
      <label className="flex min-w-0 flex-col gap-1 font-medium">Title
        <input data-autofocus required maxLength={200} aria-describedby={destination} className={control}
          value={title} readOnly={busy} onChange={event => setTitle(event.target.value)} />
      </label>
      <label className="flex min-w-0 flex-col gap-1 font-medium">Priority
        <select className={control} value={priority} disabled={busy} onChange={event => setPriority(event.target.value)}>
          <option value="">No priority</option>
          <option value="0">0 · highest</option>
          <option value="1">1</option>
          <option value="2">2</option>
          <option value="3">3 · lowest</option>
        </select>
      </label>
      <label className="flex min-w-0 flex-col gap-1 font-medium">Description
        <textarea rows={3} maxLength={4000} className={control + ' py-2'} placeholder="Optional"
          value={description} readOnly={busy} onChange={event => setDescription(event.target.value)} />
      </label>
      {(!available || error) && <p role="alert" className="text-sm text-red-700 [overflow-wrap:anywhere] dark:text-red-300">
        {available ? error : 'Unable to create this task on the board. The selected destination is no longer available.'}
      </p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={button} disabled={busy} onClick={onClose}>Cancel</button>
        <button type="submit" className={primary} disabled={!valid}>{busy ? 'Creating…' : 'Create ' + kind}</button>
      </div>
    </form>
  </Modal>;
}
