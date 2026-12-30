'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { RotateCw } from 'lucide-react';
import { button, control } from '@cdk/styles';
import { watchAccount } from '@/components/account-snapshot';

type Notice = { message: string; error: boolean };
type Source<T> = {
  endpoint: string;
  changed: string;
  failed: string;
  read: (response: Response) => Promise<T | string>;
};
type Row = { id: string };
type Assignment<R> = {
  kind: 'tasks' | 'sessions';
  batchSize: number;
  save: (batch: readonly R[]) => Promise<{ assigned: string[]; skipped: string[] } | string>;
};

// BulkTable treats a bare return as success for every selected row.
export function reviewFailure(rows: readonly Row[], message: string) {
  return { failedIds: rows.map(row => row.id), keepSelection: true, message };
}

/** Only remove verified assignments. Skipped and unattempted rows stay in the result. */
export async function saveAssignmentBatches<R extends Row>(
  rows: readonly R[], { kind, batchSize, save }: Assignment<R>, active: () => boolean,
) {
  const sessions = kind === 'sessions';
  const remaining = new Set(rows.map(row => row.id));
  let skipped = 0;
  let problem = '';
  try {
    if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new Error();
    for (let i = 0; i < rows.length; i += batchSize) {
      if (!active()) return;
      const batch = rows.slice(i, i + batchSize);
      const result = await save(batch);
      if (typeof result === 'string') { problem = result; break; }
      // Validate the entire batch before counting any of its rows.
      if (!Array.isArray(result.assigned) || !Array.isArray(result.skipped)) throw new Error();
      const pending = new Set(batch.map(row => row.id));
      for (const id of [...result.assigned, ...result.skipped]) if (!pending.delete(id)) throw new Error();
      if (pending.size) throw new Error();
      for (const id of result.assigned) remaining.delete(id);
      skipped += result.skipped.length;
    }
  } catch {
    problem = sessions
      ? 'Could not verify the last batch. Review the refreshed sessions before retrying.'
      : 'Could not verify the last assignment. Review the refreshed tasks before retrying.';
  }
  if (!active()) return;
  const assigned = rows.length - remaining.size;
  const summary = sessions
    ? assigned+' assigned'+(skipped ? ', '+skipped+' skipped. Review the remaining sessions.' : '.')
    : assigned+' assigned.'+(skipped ? ' '+skipped+' changed or unavailable. Review the remaining tasks.' : '');
  const message = !problem ? summary : sessions && !assigned && !skipped ? problem : summary+' '+problem;
  return { failedIds: [...remaining], message };
}

/** A selection belongs to the signed-in account that loaded the review. */
export function useAssignmentReview<T extends object>(source: Source<T>) {
  const [snapshot, setSnapshot] = useState<T & { current: () => boolean }>();
  const [version, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [query, search] = useState('');
  const [target, choose] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const { current, headers, signal, close } = watchAccount(() => {
      setSnapshot(undefined);
      setBusy(false);
      setNotice(undefined);
      choose('');
      setError(source.changed);
    });
    fetch(source.endpoint, { headers, cache: 'no-store', redirect: 'error', signal })
      .then(source.read)
      .then(result => {
        if (!current()) return;
        if (typeof result === 'string') setError(result);
        else setSnapshot({ ...result, current });
      })
      .catch(() => {
        if (current()) setError(source.failed);
      });
    return close;
  }, [source, version]);

  function reload(result?: Notice) {
    setNotice(result);
    setBusy(false);
    setError('');
    setSnapshot(undefined);
    choose('');
    refresh(v => v + 1);
  }

  async function assign<R extends Row>(rows: readonly R[], signal: AbortSignal, options: Assignment<R> & { valid: boolean }) {
    if (signal.aborted) return;
    if (!snapshot?.current()) return reviewFailure(rows, source.changed);
    if (busy || !options.valid) return reviewFailure(rows, options.kind === 'sessions'
      ? 'Review the selected sessions and destinations before assigning.'
      : 'Review the selected tasks and project before assigning.');
    setBusy(true);
    setNotice(undefined);
    const result = await saveAssignmentBatches(rows, options, () => !signal.aborted && snapshot.current());
    if (signal.aborted) {
      if (snapshot.current()) setBusy(false);
      return;
    }
    if (!result || !snapshot.current()) return reviewFailure(rows, source.changed);
    reload({ error: !!result.failedIds.length, message: result.message });
    return result;
  }

  return {
    snapshot, busy, assign, target, choose, term: query.trim().toLowerCase(),
    toolbar: { query, search, choose, busy, reload, notice, error },
  };
}

export function AssignmentToolbar({ toolbar, kind, placeholder, total, children }: {
  toolbar: ReturnType<typeof useAssignmentReview>['toolbar'];
  kind: 'tasks' | 'sessions' | 'projects';
  placeholder: string;
  total?: number;
  children?: ReactNode;
}) {
  const { notice, error, busy, query, search, choose, reload } = toolbar;
  const definitions = kind === 'projects';
  const label = definitions ? 'Filter project definitions' : 'Search unassigned ' + kind;
  return <>
    {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.message}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <input type="search" className={control + ' min-w-0 flex-1 basis-52'} aria-label={label}
        placeholder={placeholder} value={query} disabled={busy} onChange={e => { search(e.target.value); choose(''); }} />
      {children}
      <button type="button" className={button} disabled={busy} onClick={() => reload()}>
        <RotateCw aria-hidden size={15}/> Refresh
      </button>
    </div>
    {error ? <p role="alert">{error}</p>
      : total === undefined ? <p role="status">Loading {definitions ? kind : 'unassigned ' + kind}…</p>
      : !definitions && total === 0 && <p role="status">No unassigned {kind}.</p>}
  </>;
}
