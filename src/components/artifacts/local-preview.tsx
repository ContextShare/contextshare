import { useEffect, useState } from 'react';
import { FileText, X } from 'lucide-react';
import { readLocalText, type LocalFile, type TextSnapshot } from '@/lib/local-artifacts';
import { button, bytes, divider, panel, subtle } from './display';

export function TextPreview({document, close}: {document: {file: LocalFile; location: string}; close: () => void}) {
  const [state, setState] = useState<{document: typeof document; result: TextSnapshot | string}>();
  useEffect(() => {
    let active = true;
    readLocalText(document.file).then(result => {
      if (active) setState({document, result});
    }).catch(error => {
      if (active) setState({document, result: error instanceof Error ? error.message : 'Unable to read this file.'});
    });
    return () => {active = false;};
  }, [document]);

  const result = state?.document === document ? state.result : undefined;
  return <section className={panel} aria-label="Local file">
    <header className={'flex items-start justify-between gap-3 border-b p-4 ' + divider}>
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 break-all font-semibold">
          <FileText size={17} className="shrink-0 text-sky-700 dark:text-sky-300" aria-hidden />{document.file.name}
        </h2>
        <p className={'mt-1 break-all text-xs ' + subtle}>{document.location}</p>
      </div>
      <button type="button" className={button} aria-label="Close local file" onClick={close}>
        <X size={15} aria-hidden />
      </button>
    </header>
    {result === undefined ? <p role="status" className="p-4 text-sm">Opening file…</p> :
      typeof result === 'string' ? <p role="alert" className="p-4 text-sm">{result}</p> : <>
        <div className={'flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-xs ' + subtle}>
          <span>{bytes(result.bytes.byteLength)}</span><span>UTF-8{result.bom && ' with BOM'}</span>
          <span>{result.endings === 'mixed' ? 'Mixed line endings' : result.endings}</span>
          <span>{new Date(result.lastModified).toLocaleString()}</span>
        </div>
        <pre aria-label="File contents" role="region" tabIndex={0} dir="ltr" translate="no"
          className="block min-h-80 w-full resize-y overflow-auto whitespace-pre bg-slate-950 p-4 font-mono text-sm leading-6 text-slate-100 focus:outline-sky-500"
          style={{height:'52vh',tabSize:2}}>{result.text}</pre>
        <p className={'p-3 text-xs ' + subtle}>Read-only · Use Find on page to search this file on your device.</p>
      </>}
  </section>;
}
