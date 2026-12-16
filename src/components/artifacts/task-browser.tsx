import { useState } from 'react';
import Link from 'next/link';
import { ChevronDown, Database, Download, FilePlus2, FileText, Folder, Paperclip, Search } from 'lucide-react';
import type { StorageMap } from '@/lib/artifacts';
import { assetLimits, type AssetFolder, type AssetTaskListing } from '@/lib/task-assets/contract';
import { button, bytes, control, divider, hover, Pager, panel, primary, subtle } from './display';

export function TaskStorage({storage}: {storage: StorageMap}) {
  return <details className={panel + ' text-sm'}>
    <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-2 px-4 py-2 font-medium">
      <Database size={15} aria-hidden />Task storage
      <span className={'text-xs ' + subtle}>{storage.mounted ? 'Mounted' : 'Unavailable'}</span>
      <ChevronDown size={15} aria-hidden className="ml-auto" />
    </summary>
    <dl className="flex flex-wrap gap-x-8 gap-y-3 px-4 pb-3">
      {storage.host && <div className="min-w-0"><dt className={subtle}>Configured host directory</dt>
        <dd className="break-all font-mono text-xs">{storage.host}</dd></div>}
      <div className="min-w-0"><dt className={subtle}>Container directory</dt>
        <dd className="break-all font-mono text-xs">{storage.container ?? 'Unconfigured'}</dd></div>
      <div><dt className={subtle}>Stored path</dt><dd className="text-xs">Owner hash / Task hash / File hash</dd></div>
      {storage.available_bytes !== null && storage.capacity_bytes !== null &&
        <div><dt className={subtle}>Shared filesystem</dt><dd className="text-xs">
          {bytes(storage.available_bytes)} free of {bytes(storage.capacity_bytes)}</dd></div>}
    </dl>
    <p className={'px-4 pb-3 text-xs ' + subtle}>Task files use private storage. Message attachments stay in the session store.</p>
  </details>;
}

export function TaskFolders({data, q, search, open}: {
  data: AssetTaskListing; q: string; search: (q: string, page: number) => void; open: (task: string) => void;
}) {
  const [value, setValue] = useState(q);
  return <section aria-label="Task folders" className={panel}>
    <header className="flex flex-wrap items-center justify-between gap-3 p-4">
      <h3 className="font-semibold">My tasks <span className={'text-sm font-normal ' + subtle}>({data.total})</span></h3>
      <form role="search" aria-label="Filter task folders" className="flex min-w-0 flex-wrap gap-2"
        onSubmit={event => { event.preventDefault(); search(value.trim(),1); }}>
        <div className="flex min-w-0 flex-1 gap-2">
          <input className={control + ' w-full sm:w-64'} aria-label="Find a task folder" placeholder="Find a task by title"
            type="search" maxLength={160} value={value} onChange={e => setValue(e.target.value)} />
          <button type="submit" className={button} aria-label="Search tasks"><Search size={16} aria-hidden /></button>
        </div>
        {q && <button className={button} type="button" onClick={() => search('',1)}>Clear filter</button>}
      </form>
    </header>
    {!data.tasks.length && <p className={'px-4 pb-5 text-sm ' + subtle}>
      {q ? 'No matching tasks.' : 'Your tasks will appear here. Create a task on the board to get started.'}</p>}
    <ul>{data.tasks.map(task => <li key={task.id} className={'border-t ' + divider}>
      <button type="button" aria-label={'Open task ' + task.title} onClick={() => open(task.id)}
        className={'flex w-full min-w-0 items-start gap-3 px-4 py-3 text-left text-sm ' + hover}>
        <Folder size={18} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
        <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
          <span className="min-w-0 break-words font-medium [overflow-wrap:anywhere]">{task.title}
            {task.completed && <span className={'ml-2 text-xs font-normal ' + subtle}>Completed</span>}</span>
          <span className={'shrink-0 text-xs tabular-nums ' + subtle}>
            {task.file_count} {task.file_count === 1 ? 'file' : 'files'} · {task.attachment_count} {task.attachment_count === 1 ? 'attachment' : 'attachments'}
          </span>
        </span>
      </button>
    </li>)}</ul>
    {data.total > data.limit && <div className={'border-t p-3 ' + divider}>
      <Pager label="task folders" page={data.page} limit={data.limit} total={data.total} change={page => search(q,page)} />
    </div>}
  </section>;
}

export function FolderContents({folder, path, open, page}: {
  folder: AssetFolder; path: string; open: (id?: string) => void; page: (value: number) => void;
}) {
  const {task,storage} = folder;
  const full = task.changes >= assetLimits.changes || task.written_bytes >= assetLimits.writtenBytes;
  return <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
    <section aria-label="Private files" className={panel}>
      <header className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Private files</h3>
          <button type="button" className={primary} disabled={!storage.mounted || full || task.file_count >= assetLimits.files}
            onClick={() => open()}><FilePlus2 size={16} aria-hidden />New file</button>
        </div>
        <div className={'space-y-1 text-xs tabular-nums ' + subtle}>
          <p>{task.file_count} of {assetLimits.files} files · {bytes(task.bytes)} in current versions</p>
          <p>{bytes(task.written_bytes)} of {bytes(assetLimits.writtenBytes)} written · {task.changes} of {assetLimits.changes} saves</p>
        </div>
        {(full || task.file_count >= assetLimits.files) && <p role="status" className="text-sm">
          {full ? 'This task has reached its save limit.' : 'This task has reached its file limit.'}</p>}
      </header>
      {!folder.files.length && <p className={'px-4 pb-5 text-sm ' + subtle}>No private files yet.</p>}
      <ul>{folder.files.map(file => <li key={file.id} className={'flex min-w-0 items-center gap-2 border-t pr-3 ' + divider}>
        <button type="button" className={'flex min-w-0 flex-1 items-start gap-3 p-4 text-left disabled:opacity-60 ' + hover}
          aria-label={'Open file ' + file.name} disabled={!storage.mounted} onClick={() => open(file.id)}>
          <FileText size={17} aria-hidden className="mt-0.5 shrink-0 text-sky-700 dark:text-sky-300" />
          <span className="min-w-0">
            <span className="block break-all text-sm font-medium">{file.name}</span>
            <span className={'mt-1 block text-xs ' + subtle}>
              Version {file.version} · {bytes(file.size)} · {new Date(file.updated_at).toLocaleString()}
            </span>
          </span>
        </button>
        {storage.mounted && <a className={button} download href={path+'/'+file.id+'?download=1'}
          aria-label={'Download ' + file.name} title="Download"><Download size={15} aria-hidden /></a>}
      </li>)}</ul>
    </section>
    <section aria-label="Task attachments" className={panel}>
      <header className="space-y-2 p-4">
        <h3 className="font-semibold">Task attachments <span className={'text-sm font-normal ' + subtle}>({folder.attachment_total})</span></h3>
        <p className={'text-xs ' + subtle}>Read-only files from your private sessions on this task.</p>
      </header>
      {!folder.attachment_total && <p className={'px-4 pb-5 text-sm ' + subtle}>No attachments on this task.</p>}
      <ul>{folder.attachments.map(file => <li key={file.id}
        className={'flex min-w-0 items-center gap-3 border-t py-3 pl-4 pr-3 text-sm ' + divider}>
        <Paperclip size={16} className="shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="break-all font-medium">{file.name}</p>
          <p className={'mt-1 break-words text-xs [overflow-wrap:anywhere] ' + subtle}>{bytes(file.size)} · {file.session_title}</p>
          <Link href={'/dashboard?session='+encodeURIComponent(file.session_id)} prefetch={false}
            className="text-xs text-sky-700 underline dark:text-sky-300">Open session · Message {file.ordinal}</Link>
        </div>
        <a className={button} download href={path+'/attachments/'+encodeURIComponent(file.id)}
          aria-label={'Download attachment ' + file.name} title="Download attachment"><Download size={15} aria-hidden /></a>
      </li>)}</ul>
      {folder.attachment_total > folder.attachment_limit && <div className={'border-t p-3 ' + divider}>
        <Pager label="task attachments" page={folder.attachment_page}
          limit={folder.attachment_limit} total={folder.attachment_total} change={page} />
      </div>}
    </section>
  </div>;
}
