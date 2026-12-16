import { useRef, useState } from 'react';
import { FileText, FolderOpen, HardDrive, X } from 'lucide-react';
import { canChooseDirectory, canChooseFile, chooseDirectory, chooseFile, fromFile,
  type LocalDirectory, type LocalFile } from '@/lib/local-artifacts';
import { button, panel, primary, subtle } from './display';
import { Directory } from './local-browser';
import { TextPreview } from './local-preview';

type OpenFile = {file: LocalFile; location: string};

export function LocalFiles() {
  const [path, setPath] = useState<LocalDirectory[]>([]);
  const [item, setItem] = useState<OpenFile>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const prior = useRef<HTMLElement | null>(null);
  const supported = canChooseDirectory();
  function open(file: LocalFile, single = false) {
    setError('');
    if (single) setPath([]);
    prior.current = document.activeElement as HTMLElement;
    setItem({file, location: single ? 'This device / ' + file.name : [...path.map(folder => folder.name),file.name].join(' / ')});
    requestAnimationFrame(() => {
      preview.current?.focus({preventScroll: true});
      preview.current?.scrollIntoView({block:'nearest'});
    });
  }
  function enter(folders: LocalDirectory[]) {
    setItem(undefined);
    setPath(folders);
    setError('');
  }
  async function pick(directory: boolean) {
    setError('');
    if (!directory && !canChooseFile()) {
      input.current?.click();
      return;
    }
    setBusy(true);
    try {
      if (directory) enter([await chooseDirectory()]);
      else open(await chooseFile(), true);
    } catch (e) {
      if (!(e instanceof Error && e.name === 'AbortError')) {
        setError('The browser could not open that location. Check permissions or use the single-file picker.');
      }
    } finally { setBusy(false); }
  }
  const root = path[0];
  return <section aria-label="This device" className="space-y-4">
    <div className={panel + ' flex flex-wrap items-center justify-between gap-3 p-4'}>
      <div className="min-w-0 max-w-2xl">
        <h2 className="flex items-center gap-2 break-all font-semibold">
          <HardDrive size={17} aria-hidden className="shrink-0 text-sky-700 dark:text-sky-300" />
          {root ? 'Local folder · ' + root.name : 'Local files'}
        </h2>
        <p className={'mt-1 text-sm leading-6 ' + subtle}>
          Files and folder searches stay on this device. PCP keeps no copy or remembered folder access.
          {!supported && ' This browser can open one file at a time.'}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {supported && <button type="button" disabled={busy} className={primary} onClick={() => void pick(true)}>
          <FolderOpen size={16} aria-hidden />Open folder</button>}
        <button type="button" disabled={busy} className={supported ? button : primary} onClick={() => void pick(false)}>
          <FileText size={16} aria-hidden />Open file</button>
        {canChooseFile() && <button className={button} type="button" disabled={busy}
          onClick={() => input.current?.click()}>Open a copy</button>}
        <input aria-label="Choose a local file" type="file" hidden ref={input} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) open(fromFile(file), true);
        }} />
        {root && <button type="button" className={button} disabled={busy} onClick={() => enter([])}>
          <X size={15} aria-hidden />Close folder</button>}
      </div>
    </div>
    {error && <p role="alert" className="text-sm text-amber-800 dark:text-amber-300">{error}</p>}
    <div className={'grid items-start gap-4 ' + (root ? 'lg:grid-cols-[minmax(16rem,1fr)_minmax(0,2fr)]' : '')}>
      {root && <Directory path={path} active={item?.file} enter={enter} open={open} />}
      {item ? <div className="min-w-0 scroll-mt-20 rounded-xl outline-offset-2" tabIndex={-1} ref={preview}>
        <TextPreview document={item} close={() => {setItem(undefined); prior.current?.focus();}} />
      </div> : <div className={panel + ' px-5 py-16 text-center'}>
        <FileText size={32} aria-hidden className="mx-auto mb-3 text-slate-400" />
        <p className="font-medium">{root ? 'Choose a file in the folder' : 'Choose what to open on this device'}</p>
        <p className={'mx-auto mt-2 max-w-md text-sm leading-6 ' + subtle}>Open UTF-8 text files up to 2 MiB.
          The browser shows paths relative to your selection. Local files have no server mount.</p>
      </div>}
    </div>
  </section>;
}
