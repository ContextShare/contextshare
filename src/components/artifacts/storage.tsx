'use client';

import { useEffect, useState } from 'react';
import { Database, FolderKey, HardDrive, RefreshCw } from 'lucide-react';
import type { ArtifactStorage, StorageMap } from '@/lib/artifacts';
import { uiAuthHeaders } from '@/lib/client-auth';
import { button, bytes, panel, subtle } from './display';

function Directory({ value, task }: { value: StorageMap; task?: boolean }) {
  const name = task ? 'Task storage' : 'Attachment storage';
  const Icon = task ? FolderKey : Database;
  const mount = !value.configured ? 'Unconfigured' : value.mounted === null ? 'Unverified'
    : value.mounted ? 'Mounted' : 'No separate mount';
  const capacity = value.capacity_bytes;
  const free = value.available_bytes;
  const entries = [
    ['Configured host directory', value.host],
    ['Container directory', value.container ?? 'Unconfigured'],
    ['Stored path', task ? 'Owner hash / Task hash / File hash' : 'First two digits / SHA-256'],
  ];
  return <section aria-label={name} className={panel + ' space-y-4 p-4 sm:p-5'}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 font-semibold"><Icon size={17} aria-hidden />{name}</h3>
      <span className={'inline-flex rounded-full px-2 py-1 text-xs font-medium ' +
        (value.mounted ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
          : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300')}>{mount}</span>
    </div>
    <dl className="space-y-3 text-sm">
      {entries.map(([label, path]) => path && <div key={label} className="grid min-w-0 gap-1 sm:grid-cols-[11rem_minmax(0,1fr)]">
        <dt className={subtle}>{label}</dt>
        <dd className="min-w-0 break-words font-mono text-xs leading-5 [overflow-wrap:anywhere]">{path}</dd>
      </div>)}
    </dl>
    {capacity !== null && capacity > 0 && free !== null && <div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="flex items-center gap-1.5"><HardDrive size={14} aria-hidden />Shared filesystem</span>
        <span className={subtle}>{bytes(free)} free of {bytes(capacity)}</span>
      </div>
      <meter className="mt-1 h-3 w-full" min="0" max={capacity} value={Math.max(0,capacity-free)} aria-label={name + ' used space'} />
    </div>}
    <p className={'text-sm leading-5 ' + subtle}>{task
      ? 'Private task files hold small notes. Keep the main project files in Git.'
      : 'Session attachments are read-only. Identical files can share a stored object.'}</p>
  </section>;
}

export function StorageSettings() {
  const [data, setData] = useState<ArtifactStorage | null>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const headers = uiAuthHeaders();
    let active = true;
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    const refresh = () => {
      active = false;
      controller.abort();
      setData(undefined);
      if (!document.hidden) setRevision(old => old+1);
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    window.addEventListener('storage', refresh);
    if (!document.hidden) void (async () => {
      try {
        const response = await fetch('/api/v1/artifacts/storage', { headers, cache:'no-store', redirect:'error', signal:controller.signal });
        if (!response.ok) throw new Error();
        const next = await response.json();
        const current = uiAuthHeaders();
        if (!next?.task || !next.attachments || current.Authorization !== headers.Authorization ||
          current['X-PCP-CSRF'] !== headers['X-PCP-CSRF']) throw new Error();
        if (active) setData(next);
      } catch { if (active) setData(null); }
      finally { window.clearTimeout(timeout); }
    })();
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timeout);
      document.removeEventListener('visibilitychange',refresh);
      window.removeEventListener('pageshow',refresh);
      window.removeEventListener('storage',refresh);
    };
  }, [revision]);
  return <section aria-labelledby="storage-heading" className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id="storage-heading" className="text-lg font-semibold">Storage map</h2>
      <button type="button" className={button} disabled={data===undefined}
        onClick={() => {setData(undefined);setRevision(old => old+1);}}>
        <RefreshCw aria-hidden size={14}/>Refresh storage
      </button>
    </div>
    {data === undefined ? <p role="status" className={subtle + ' text-sm'}>Checking storage…</p>
      : data === null ? <p role="alert" className="text-sm">Storage information is unavailable. Check your account access and refresh storage.</p>
      : <>
        <Directory value={data.task} task />
        <Directory value={data.attachments} />
        {!data.attachments.host && !data.task.host &&
          <p className={'text-xs ' + subtle}>Only signed-in administrators can see host paths and disk capacity.</p>}
      </>}
  </section>;
}
