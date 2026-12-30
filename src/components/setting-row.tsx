'use client';

import type { ReactNode } from 'react';
import { ContextHelp as SettingHelp } from './context-help';

export { SettingHelp };

export const group = 'divide-y divide-slate-200 rounded-2xl border border-slate-200/80 bg-white px-4 shadow-sm dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900 sm:px-5';
export const sub = 'mx-1 mb-2 mt-5 text-sm font-semibold text-slate-600 dark:text-slate-300';
export const muted = 'text-sm leading-5 text-slate-600 dark:text-slate-300';

export function SettingRow({label,help,children}:{label:string;help:string;children:ReactNode}) {
  return <div className="relative flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-sm">
    <span className="font-medium">{label}<SettingHelp label={label} help={help}/></span>
    {children}
  </div>;
}
