import { Code2 } from 'lucide-react';
import Link from 'next/link';
import { APP_VERSION } from '@/lib/version';

const docs = 'https://contextshare.github.io/contextshare/';
const link = 'inline-flex min-h-9 items-center gap-1 rounded underline-offset-4 hover:text-sky-700 hover:underline focus-visible:outline-sky-500 dark:hover:text-sky-300';

export function SiteFooter() {
  return (
    <footer aria-label="Site footer"
      className="flex min-h-[var(--pcp-footer-height)] shrink-0 items-center justify-center gap-3 whitespace-nowrap border-t border-slate-200 bg-white px-2 text-xs text-slate-600 sm:gap-5 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
      <span className="truncate"><span className="hidden sm:inline">ContextShare </span>v{APP_VERSION}</span>
      <a href={docs} className={link} rel="noopener noreferrer" target="_blank">
        <span className="sm:hidden">Docs</span><span className="hidden sm:inline">Documentation</span>
      </a>
      <Link href="/server-status" className={link} prefetch={false}>Server status</Link>
      <span className="hidden items-center gap-5 lg:flex">
        <a href={docs + 'protocol.html'} className={link} rel="noopener noreferrer" target="_blank">API reference</a>
        <a href={docs + 'deployment-vercel-neon.html'} className={link} rel="noopener noreferrer" target="_blank">Deployment guide</a>
        <a href={docs + 'plans/minimal-core-roadmap.html'} className={link} rel="noopener noreferrer" target="_blank">Roadmap</a>
      </span>
      <a href="https://github.com/ContextShare/contextshare" className={link} rel="noopener noreferrer" target="_blank">
        <Code2 size={15} aria-hidden />Source<span className="hidden sm:inline">code</span>
      </a>
    </footer>
  );
}
