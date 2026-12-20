import { control, focus, quiet } from '@cdk/styles';

export { panel, button, primary, focus } from '@cdk/styles';
export const muted = 'text-sm leading-6 text-slate-600 dark:text-slate-300';
export const note = 'text-xs leading-5 ' + quiet;
export const input = control + ' block w-full py-2';
export const codeBlock = 'max-h-[55vh] overflow-auto whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-sm leading-6 [overflow-wrap:anywhere] dark:border-slate-700 dark:bg-slate-950 sm:p-4' + focus;
export const warning = 'rounded-md bg-amber-50 px-3 py-2 text-sm leading-6 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200';
