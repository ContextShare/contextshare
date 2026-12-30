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
    setError('');
    setSnapshot(undefined);
    choose('');
    refresh(v => v + 1);
  }

  return {
    snapshot, busy, setBusy, setNotice, reload, target, choose, term: query.trim().toLowerCase(),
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
