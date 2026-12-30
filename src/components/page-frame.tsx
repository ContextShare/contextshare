import { Suspense, type ReactNode } from 'react';
import { SiteNav } from './site-nav';

export function PageFrame({ children }: { children: ReactNode }) {
  return <main className="min-h-screen bg-slate-50 text-slate-950 dark:bg-slate-950 dark:text-slate-50">
    <SiteNav />
    {children}
  </main>;
}

export function FormPageFrame({ loading, children }: { loading: string; children: ReactNode }) {
  return <PageFrame>
    <section className="mx-auto flex max-w-xl px-4 py-12 sm:px-6">
      <Suspense fallback={<div className="text-sm text-slate-500 dark:text-slate-400">{loading}</div>}>
        {children}
      </Suspense>
    </section>
  </PageFrame>;
}
