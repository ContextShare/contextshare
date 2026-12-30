import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export const formCard = 'rounded-md border border-slate-200 bg-white p-5 shadow-soft dark:border-slate-800 dark:bg-slate-900';
export const formIntro = 'mb-4 text-sm leading-6 text-slate-600 dark:text-slate-300';
export const formSubmit = 'rounded-md bg-slate-950 px-4 py-2 text-sm font-medium text-white hover:-translate-y-0.5 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-400 dark:text-slate-950 dark:hover:bg-sky-300';
export const formBackLink = 'inline-flex items-center gap-2 rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800';

export function FormHeading({ icon: Icon, label, title }: { icon: LucideIcon; label: string; title: string }) {
  return <div className="mb-5 flex items-center gap-3">
    <div className="rounded-md bg-slate-950 p-3 text-white dark:bg-sky-400 dark:text-slate-950">
      <Icon size={22} />
    </div>
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</p>
      <h1 className="text-xl font-semibold text-slate-950 dark:text-white">{title}</h1>
    </div>
  </div>;
}

export function ErrorBanner({ children }: { children: ReactNode }) {
  return <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">{children}</div>;
}
