'use client';

import { CircleHelp } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';

export const group = 'divide-y divide-slate-200 rounded-2xl border border-slate-200/80 bg-white px-4 shadow-sm dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900 sm:px-5';
export const sub = 'mx-1 mb-2 mt-5 text-sm font-semibold text-slate-600 dark:text-slate-300';
export const muted = 'text-sm leading-5 text-slate-600 dark:text-slate-300';

export function SettingHelp({label,help}:{label:string;help:string}) {
  const id = useId();
  const [show,setShow] = useState(false);
  return <span className="inline-flex align-middle" onMouseEnter={()=>setShow(true)} onMouseLeave={()=>setShow(false)}>
    <button type="button" className="inline-grid size-8 place-content-center rounded-full text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
      aria-label={'About '+label} aria-describedby={id} onFocus={()=>setShow(true)} onBlur={()=>setShow(false)}
      onClick={()=>setShow(true)} onKeyDown={e=>{if(e.key==='Escape')setShow(false);}}>
      <CircleHelp size={15} aria-hidden />
    </button>
    <span id={id} role="tooltip" hidden={!show} className="absolute left-0 top-[85%] z-30 max-w-[min(19rem,78vw)] rounded-xl bg-slate-900 px-3 py-2 text-left text-xs font-normal leading-5 text-white shadow-lg dark:bg-slate-100 dark:text-slate-950">{help}</span>
  </span>;
}
export function SettingRow({label,help,children}:{label:string;help:string;children:ReactNode}) {
  return <div className="relative flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-sm">
    <span className="font-medium">{label}<SettingHelp label={label} help={help}/></span>
    {children}
  </div>;
}
