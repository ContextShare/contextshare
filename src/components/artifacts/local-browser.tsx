import { ArrowUp, ChevronRight, File, Folder, RefreshCw, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { listDirectory, type LocalDirectory, type LocalEntry, type LocalFile } from '@/lib/local-artifacts';
import { button, control, divider, hover, Pager, panel, selected, subtle } from './display';

const size = 50;
type Listing = Awaited<ReturnType<typeof listDirectory>>;

export function Directory({path, active, enter, open}: {
  path: LocalDirectory[];
  active?: LocalFile;
  enter: (path: LocalDirectory[]) => void;
  open: (file: LocalFile) => void;
}) {
  const [rows, setRows] = useState<Listing | null>();
  const [version, setVersion] = useState(0);
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const folder = path[path.length-1];
  useEffect(() => {
    const controller = new AbortController();
    setRows(undefined);
    setTerm('');
    setPage(1);
    listDirectory(folder, controller.signal).then(list => {
      if (!controller.signal.aborted) setRows(list);
    }).catch(() => { if (!controller.signal.aborted) setRows(null); });
    return () => controller.abort();
  }, [folder, version]);

  const q = term.trim().toLowerCase();
  const entries = rows?.entries.filter(item => item.name.toLowerCase().includes(q)) ?? [];

  function choose(item: LocalEntry) {
    if (item.kind === 'directory') enter([...path, item]);
    else open(item);
  }
  return <section aria-label="Local directory" className={panel + ' self-start'}>
    <nav aria-label="Local path" className={'flex flex-wrap items-center gap-1 border-b p-3 ' + divider}>
      <button type="button" aria-label="Parent directory" className={button} disabled={path.length === 1}
        onClick={() => enter(path.slice(0,-1))}><ArrowUp size={15} aria-hidden /></button>
      {path.map((folder,i) => <span key={i} className="inline-flex min-w-0 items-center gap-1">
        {i !== 0 && <ChevronRight size={14} className="shrink-0" aria-hidden />}
        <button type="button" aria-current={i === path.length-1 ? 'location' : undefined}
          onClick={() => { if (i < path.length-1) enter(path.slice(0,i+1)); }}
          className="min-h-9 break-all px-1 text-sm font-medium text-sky-700 hover:underline dark:text-sky-300">
          {folder.name}
        </button>
      </span>)}
    </nav>
    <div className="flex gap-2 p-3">
      <label className="relative min-w-0 flex-1">
        <Search size={15} aria-hidden className={'absolute left-3 top-3 ' + subtle} />
        <input className={control + ' w-full pl-9'} aria-label="Filter this folder" placeholder="Filter this folder"
          type="search" value={term} onChange={e => {setTerm(e.target.value); setPage(1);}} autoComplete="off" spellCheck={false} />
      </label>
      <button type="button" className={button} aria-label="Refresh directory" onClick={() => setVersion(n => n+1)}>
        <RefreshCw size={15} aria-hidden />
      </button>
    </div>
    {rows === undefined ? <p role="status" className="p-4 text-sm">Reading folder…</p> :
      !rows ? <p role="alert" className="p-4 text-sm">Unable to read this folder. Check access or open the folder again.</p> :
        <>
          {rows.limited && <p role="status" className="px-4 pb-3 text-xs">Showing the first 10,000 entries supplied by your browser.</p>}
          <div className={'flex items-center justify-between border-y bg-slate-50 px-4 py-2 text-xs dark:bg-slate-800 ' + subtle + ' ' + divider}>
            <span>Name</span><span>{entries.length.toLocaleString()} {entries.length === 1 ? 'item' : 'items'}</span>
          </div>
          {entries.length ? <ul className="max-h-[57vh] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800" key={page}>
            {entries.slice((page-1)*size,page*size).map(item => {
              const current = item.kind === 'file' && active?.name === item.name;
              const directory = item.kind === 'directory';
              const Icon = directory ? Folder : File;
              return <li key={item.name}>
                <button type="button" title={item.name} onClick={() => choose(item)}
                  aria-pressed={directory ? undefined : current}
                  className={'flex min-h-11 w-full items-center gap-2.5 px-4 py-2 text-left text-sm ' + (current ? selected : hover)}>
                  <Icon size={16} aria-hidden className={'shrink-0 ' + (directory ? 'text-amber-600 dark:text-amber-400' : subtle)} />
                  <span className="truncate">{item.name}</span>
                  {directory && <ChevronRight size={14} className="ml-auto shrink-0" aria-hidden />}
                </button>
              </li>;
            })}
          </ul> : <p className={'p-5 text-center text-sm ' + subtle}>{q ? 'No matching names.' : 'This folder is empty.'}</p>}
          {entries.length > size && <div className="p-3"><Pager page={page} label="local entries"
            limit={size} total={entries.length} change={setPage} /></div>}
        </>}
  </section>;
}
