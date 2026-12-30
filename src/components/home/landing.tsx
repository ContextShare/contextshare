'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  ArrowRight, ArrowUpRight, BookOpen, FileStack, FolderGit2, Laptop, MessageSquare, Plug, Settings, ShieldCheck,
} from 'lucide-react';
import type { SignedInUser } from '@/lib/client-auth';
import type { ComponentId } from '@/lib/component-contract';
import { useComponentSettings } from '@/lib/use-component-settings';
import { components } from '../component-navigation';
import { SiteNav } from '../site-nav';
import { SampleProject } from './sample-project';

const docs = 'https://contextshare.github.io/contextshare/';
const guides = [
  { icon: Plug, label: 'Connect an AI tool', page: 'adapter-install.html' },
  { icon: FileStack, label: 'Share task context', page: 'task-context.html' },
  { icon: Laptop, label: 'Resume on another device', page: 'session-lifecycle.html#resume-on-another-device' },
  { icon: ShieldCheck, label: 'Review security', page: 'security.html' },
];

const action: Record<ComponentId, string> = {
  contextapproval: 'Answer an agent’s question',
  contextstats: 'Compare time and token use',
  contextsearch: 'Find a session or task',
  contextartifacts: 'Browse task files and notes',
  contextrules: 'Choose when instructions apply',
};
const sessions = {
  label: 'Sessions', icon: MessageSquare, href: '/dashboard', description: 'Revisit recorded conversations',
};
const setup = [
  { label: 'Project settings', icon: FolderGit2, href: '/settings#projects', description: 'Link repositories and workspaces' },
  { label: 'Preferences', icon: Settings, href: '/settings#general', description: 'Adjust your theme and layout' },
];

const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600 dark:focus-visible:outline-primary-300';
const guide = 'inline-flex min-h-10 items-center gap-2 rounded-md text-sm font-medium text-slate-600 hover:text-primary-700 dark:text-slate-300 dark:hover:text-primary-300 ' + focus;

export function Landing({ available }: { available: ComponentId[] }) {
  const [method, setMethod] = useState<SignedInUser['method'] | null>(null);
  const settings = useComponentSettings();
  const tools = components.filter(component => {
    if (!available.includes(component.id)) return false;
    if (!method) return true;
    if (component.personal && method !== 'oidc') return false;
    return settings?.components.some(item => item.id === component.id && item.enabled);
  });
  const pages = [sessions, ...(tools.length
    ? tools.map(tool => ({ ...tool, description: action[tool.id] }))
    : setup)];
  const destination = (href: string) => method ? href : '/login?next=' + encodeURIComponent(href);

  return <main className="min-h-screen bg-white text-slate-950 dark:bg-slate-950 dark:text-slate-50">
    <SiteNav onSessionChange={setMethod} />
    <div className="mx-auto max-w-[1480px] px-4 pb-6 pt-7 sm:px-8 sm:pt-10 lg:px-12 lg:pt-12">
      <div className="grid items-center gap-7 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-12 xl:gap-20">
        <header className="min-w-0">
          <h1 className="text-[clamp(2.375rem,7vw,4.75rem)] font-semibold leading-[1.1] tracking-[-0.055em] lg:text-[clamp(3.125rem,5vw,4.75rem)]">
            Context<span className="text-primary-700 dark:text-primary-300">Share</span>
          </h1>
          <p className="mt-4 max-w-lg text-lg leading-relaxed text-slate-600 sm:text-xl dark:text-slate-300">
            Keep your AI sessions and project decisions together. Pick up a task where the last conversation ended.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2 min-[375px]:gap-x-5 sm:mt-8">
            <Link href={destination('/projects')} prefetch={false}
              className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary-700 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-primary-800 min-[375px]:px-4 dark:bg-primary-300 dark:text-slate-950 dark:hover:bg-primary-200 ${focus}`}>
              {method ? 'Open taskboard' : 'Sign in'}<ArrowRight size={17} aria-hidden />
            </Link>
            <a className={guide} href={docs} rel="noreferrer" target="_blank">
              <BookOpen size={17} className="hidden min-[375px]:block" aria-hidden />Documentation<ArrowUpRight size={15} aria-hidden />
            </a>
          </div>
        </header>
        <SampleProject enabled={tools.map(tool => tool.id)} />
      </div>

      <section className="mt-9 sm:mt-12" aria-labelledby="workspace-title">
        <h2 id="workspace-title" className="text-xl font-semibold tracking-tight">Explore the workspace</h2>
        <div className="mt-3 grid gap-x-6 divide-y divide-slate-200 border-y border-slate-200 sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-3 lg:gap-x-9 dark:divide-slate-800 dark:border-slate-800">
          {pages.map(({ href, icon: Icon, label, description }) => (
            <Link key={href} href={destination(href)} prefetch={false}
              className={`group flex min-w-0 items-center gap-3 py-4 sm:rounded-lg sm:py-5 ${focus}`}>
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary-50 text-primary-700 group-hover:bg-primary-100 dark:bg-primary-950 dark:text-primary-300 dark:group-hover:bg-primary-900">
                <Icon size={21} aria-hidden />
              </span>
              <span className="min-w-0">
                <span className="block font-semibold group-hover:text-primary-700 dark:group-hover:text-primary-300">{label}</span>
                <span className="mt-0.5 block text-sm text-slate-600 dark:text-slate-400">{description}</span>
              </span>
              <ArrowRight className="ml-auto shrink-0 text-slate-400 group-hover:text-primary-700 dark:group-hover:text-primary-300" size={17} aria-hidden />
            </Link>
          ))}
        </div>
      </section>
      <nav aria-label="Guides" className="mt-4 grid gap-x-5 sm:grid-cols-2 lg:flex lg:flex-wrap lg:justify-between">
        {guides.map(({ icon: Icon, label, page }) =>
          <a key={page} className={guide} href={docs + page} target="_blank" rel="noreferrer">
            <Icon size={16} aria-hidden />{label}<ArrowUpRight size={14} aria-hidden />
          </a>)}
      </nav>
    </div>
  </main>;
}
