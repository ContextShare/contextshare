import { button } from '@cdk/styles';
import { touchTarget } from '@cdk/touch-card';

export const taskPageButton = button + ' ' + touchTarget;
const field = 'min-w-0 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-sm outline-none focus:border-sky-500 dark:border-slate-700';
export const taskControl = field + ' dark:bg-slate-900';
export const projectInput = field + ' w-full dark:bg-slate-950';
export const taskSubmit = 'inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';
export const propertyLabel = 'text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400';
