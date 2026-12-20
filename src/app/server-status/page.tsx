import { SiteNav } from '@/components/site-nav';
import { serviceDiagnosticsEnabled } from '@/lib/service-diagnostics';
import { ensureDatabaseSchema } from '@/lib/setup-schema';
import { APP_VERSION } from '@/lib/version';
import { SetupStatusPanel } from './setup-status-panel';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Server status · ContextShare', robots: { index: false } };

export default async function ServerStatusPage() {
  const diagnostics = await ensureDatabaseSchema().then(serviceDiagnosticsEnabled).catch(() => false);
  return (
    <main className="min-h-screen bg-slate-50 text-slate-950 dark:bg-slate-950 dark:text-slate-50">
      <SiteNav />
      <section className="mx-auto max-w-2xl px-4 py-10 sm:px-6 sm:py-14">
        <header className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-3xl font-semibold tracking-tight">Server status</h1>
          <span className="text-sm text-slate-500 dark:text-slate-400">ContextShare v{APP_VERSION}</span>
        </header>
        <SetupStatusPanel diagnostics={diagnostics} />
        <a href="https://contextshare.github.io/contextshare/deployment-vercel-neon.html"
          className="mt-5 inline-block text-sm text-primary-700 underline underline-offset-4 dark:text-primary-300"
          rel="noreferrer" target="_blank">Deployment guide</a>
      </section>
    </main>
  );
}
