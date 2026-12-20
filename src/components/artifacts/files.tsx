import { Table } from '@cdk/table';
import { File, FileAudio, FileImage, FileVideo, FolderOpen, Folder, FolderTree, Paperclip, Search } from 'lucide-react';
import { useState } from 'react';
import { filePageSize, folderPageSize, type ArtifactListing, type ArtifactSort, type AttachmentFile } from '@/lib/artifacts';
import { bytes, button, control, divider, hover, Pager, panel, selected, subtle } from './display';

export type Filter = {folder: string | null; q: string; order: ArtifactSort; page: number; folder_page: number; refresh: number};
type Browse = { data: ArtifactListing; filter: Filter; change: (patch: Partial<Filter>) => void };

export function Folders({data, filter, change}: Browse) {
  const row = 'flex w-full min-w-0 items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm';
  const current = data.selected_folder?.id;
  return <nav aria-label="Session folders" className={panel + ' self-start p-2'}>
    <button type="button" aria-pressed={!filter.folder} onClick={() => change({folder: null, page: 1, q: ''})}
      className={row + ' font-medium ' + (!filter.folder ? selected : hover)}>
      <FolderTree size={17} aria-hidden />All attachments
      <span className="ml-auto text-xs tabular-nums">{data.references}</span>
    </button>
    {data.sessions > 0 && <>
      <h2 className={'mb-1 mt-3 px-3 text-xs font-medium ' + subtle}>By session</h2>
      <div className="max-h-44 space-y-0.5 overflow-y-auto lg:max-h-[56vh]">
        {data.folders.map(folder => {
          const active = current === folder.id;
          const Icon = active ? FolderOpen : Folder;
          return <button key={folder.id} type="button" aria-pressed={active}
            title={folder.title} onClick={() => change({folder: folder.id, page: 1, q: ''})}
            className={row + ' ' + (active ? selected : hover)}>
            <Icon size={16} className="shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
            <span className="truncate">{folder.title}</span>
            <span className={'ml-auto text-xs tabular-nums ' + subtle}>{folder.count}</span>
          </button>;
        })}
      </div>
      <Pager page={data.folder_page} total={data.folder_total} limit={folderPageSize} label="session folders"
        change={folder_page => change({folder_page, page: data.page})} />
    </>}
  </nav>;
}

function SearchFiles({filter, change}: Omit<Browse,'data'>) {
  const [term, setTerm] = useState(filter.q);
  return <form role="search" aria-label="Filter attachments" className="flex min-w-0 flex-wrap gap-2"
    onSubmit={event => { event.preventDefault(); change({q: term.trim(), page: 1}); }}>
    <div className="flex min-w-0 flex-1 basis-52 gap-2">
      <input type="search" maxLength={160} value={term} onChange={e => setTerm(e.target.value)}
        aria-label="Find a file or session" placeholder="Find a file or session" className={control + ' flex-1'} />
      <button type="submit" className={button} aria-label="Search files"><Search size={16} aria-hidden /></button>
    </div>
    <select aria-label="Sort files" value={filter.order} className={control}
      onChange={e => change({order: e.target.value as ArtifactSort, page: 1})}>
      <option value="recent">Newest first</option><option value="name">Name A–Z</option><option value="size">Largest first</option>
    </select>
    {filter.q && <button type="button" className={button} onClick={() => change({q: '', page: 1})}>Clear filter</button>}
  </form>;
}

export function Files({ data, filter, change, open, current }: Browse & {open: (file: AttachmentFile) => void; current?: string}) {
  const unavailable = !!filter.folder && !data.selected_folder;
  return <section aria-label="Session attachments" className={panel + ' self-start'}>
    <div className="space-y-3 p-4">
      <nav className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium" aria-label="Current folder">
        <button type="button" className="inline-flex items-center gap-2 text-sky-700 hover:underline dark:text-sky-300"
          onClick={() => change({folder: null, page: 1, q: ''})}>
          <Paperclip size={15} aria-hidden />Attachments
        </button>
        {filter.folder && <><span aria-hidden>/</span><span className="break-all">{data.selected_folder?.title ?? 'Folder unavailable'}</span></>}
        <span className={'ml-auto text-xs font-normal ' + subtle}>{data.total} {data.total === 1 ? 'file' : 'files'}</span>
      </nav>
      {!unavailable && <SearchFiles key={filter.q} filter={filter} change={change} />}
    </div>
    {unavailable ? <p role="status" className={'border-t px-4 py-8 text-center text-sm ' + divider}>
      This folder is empty or no longer available. Choose another folder or open All attachments.
    </p> : !data.total ? <div className={'border-t px-4 py-12 text-center text-sm ' + divider}>
      <FolderOpen aria-hidden size={32} className="mx-auto mb-3 text-slate-400" />
      <p className="font-medium">{data.references ? 'No files match this view.' : 'No session attachments yet.'}</p>
      <p className={'mt-2 ' + subtle}>{data.references ? 'Clear the filter or choose a different folder.' :
        'Media attached to visible session messages will appear here.'}</p>
    </div> : <>
      <Table label="Files" className="w-full table-fixed text-left text-sm"
        headClassName={'border-y bg-slate-50 text-xs dark:bg-slate-800 ' + divider + ' ' + subtle}
        bodyClassName="divide-y divide-slate-100 dark:divide-slate-800"
        columns={[
          { key: 'name', header: 'Name', className: 'px-4 py-2 font-medium' },
          { key: 'size', header: 'Size', className: 'w-[5.75rem] py-2 pr-3 text-right font-medium' },
          { key: 'added', header: 'Added', className: 'hidden w-28 py-2 pr-4 text-right font-medium sm:table-cell' },
        ]}>
          {data.files.map(file => {
            const Icon = file.mime.startsWith('image/') ? FileImage : file.mime.startsWith('audio/') ? FileAudio :
              file.mime.startsWith('video/') ? FileVideo : File;
            return <tr key={file.id} className={current === file.id ? selected : hover}>
              <td className="px-4">
                <button type="button" className="flex w-full items-center gap-2.5 py-3 text-left"
                  onClick={() => open(file)} aria-pressed={current === file.id} title={file.name}>
                  <Icon size={18} aria-hidden className="shrink-0 text-sky-700 dark:text-sky-300" />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{file.name}</span>
                    <span className={'block truncate text-xs ' + subtle}>{file.session_title}</span>
                  </span>
                </button>
              </td>
              <td className="pr-3 text-right text-xs tabular-nums">{bytes(file.size)}</td>
              <td className={'hidden pr-4 text-right text-xs sm:table-cell ' + subtle}>
                <time dateTime={file.created_at}>{new Date(file.created_at).toLocaleDateString()}</time>
              </td>
            </tr>;
          })}
      </Table>
      {data.total > filePageSize && <div className={'border-t px-4 py-3 ' + divider}>
        <Pager label="files" page={data.page} limit={data.limit} total={data.total} change={page => change({page})} />
      </div>}
    </>}
  </section>;
}
