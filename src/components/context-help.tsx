'use client';

import { HelpTip } from '@cdk/help';
import { Info } from 'lucide-react';

export function ContextHelp({ label, help, text = false }: { label: string; help: string; text?: boolean }) {
  return <span onClick={event => event.stopPropagation()}
    className={'inline-flex align-middle ' + (text ? 'min-w-0 max-w-full' : 'shrink-0')}>
    <HelpTip name={text ? label : 'About ' + label} trigger={text ? label : <Info size={14} aria-hidden />}
      className={text ? 'min-w-0 rounded py-1 text-left text-sky-800 underline decoration-dotted underline-offset-4 [overflow-wrap:anywhere] dark:text-sky-300'
        : 'inline-flex size-6 [@media(pointer:coarse)]:size-9 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-sky-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-500 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-sky-200'}
      panelClassName="z-50 w-64 max-w-[calc(100vw-1rem)] rounded-lg border-0 bg-slate-900 px-3 py-2 text-left text-xs font-normal leading-5 tracking-normal text-white shadow-lg dark:bg-slate-100 dark:text-slate-950">
      {help}
    </HelpTip>
  </span>;
}
