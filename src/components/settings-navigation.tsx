'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Palette, Shield, Timer, Server, Activity, Bell, ChevronDown, KeyRound, LayoutGrid, Plug,
  FolderGit2, Mail, MessageSquarePlus, Settings2, SlidersHorizontal, type LucideIcon,
} from 'lucide-react';
import { components } from './component-navigation';
import type { ComponentId } from '@/lib/component-contract';

type Entry = { key: string; label: string; icon: LucideIcon; component?: ComponentId };
type Group = { label: string; items: Entry[] };

function sections(personal: boolean, admin: boolean, recovery: boolean): Group[] {
  return [
    { label: 'Application Settings', items: [
      {key: 'general', label: 'General', icon: Settings2},
      {key: 'projects', label: 'Projects', icon: FolderGit2},
      ...personal ? [
        {key: 'notifications', label: 'Notifications', icon: Bell},
        {key: 'installed-plugins', label: 'Connections', icon: Plug},
        {key: 'chatgpt-import', label: 'ChatGPT import', icon: MessageSquarePlus},
      ] : [],
    ]},
    ...components.length && !recovery ? [{ label: 'Component Settings', items: [
      {key: 'components', label: 'Overview', icon: LayoutGrid},
      ...components.map(({href, id, label, icon}) => ({key: href.slice(1), component: id, label, icon})),
    ]}] : [],
    { label: 'Developer Settings', items: [
      ...personal ? [{key:'credentials', label: 'Integration credentials', icon: KeyRound}] : [],
      {key: 'diagnostics', label: 'Health & diagnostics', icon: Activity},
    ]},
    ...admin ? [{ label: 'Admin Settings', items: [
      {key:'site-colors', label:'Site colors', icon:Palette},
      {key:'refresh', label:'Live sessions & refresh', icon:Timer},
      ...recovery ? [] : [{key:'access', label:'Access', icon:Shield}],
      ...recovery ? [] : [{key:'smtp', label:'Outgoing email', icon:Mail}],
      {key:'deployment', label:'Deployment', icon:Server},
      ...personal || recovery ? [] : [{key:'admin-token', label:'Admin token', icon:KeyRound}],
    ]}] : [],
  ];
}

const aliases = new Map([
  ['components-heading','components'],['connections','installed-plugins'],['notification','notifications'],
  ['approval','approvals'],['preferences','general'],['event-log-heading','diagnostics'],
  ['storage','artifacts'],['bark','notifications'],['health','diagnostics'],
]);
function sectionKey(hash: string) {
  const key = hash.slice(1);
  return aliases.get(key) ?? (key.startsWith('plugin-') ? 'installed-plugins' : key);
}

export function SettingsLayout({ personal, admin, recovery = false, children }: {
  personal: boolean;
  admin: boolean;
  recovery?: boolean;
  children: (page: string, component?: ComponentId) => ReactNode;
}) {
  const groups = sections(personal, admin, recovery);
  const [hash, setHash] = useState(() => typeof window === 'undefined' ? '' : window.location.hash);
  const [expanded, setExpanded] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const fallback = personal || !admin || recovery ? 'general' : 'admin-token';
  const entries = groups.flatMap(group => group.items);
  const selected = entries.find(item => item.key === sectionKey(hash)) ?? entries.find(item => item.key === fallback)!;
  useEffect(() => {
    let frame: number | undefined;
    const change = (value: string) => {
      setHash(value);
      setExpanded(false);
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (!value || value.startsWith('#plugin-')) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        // Click, popstate and hashchange may describe the same navigation.
        // Keep focus on any control the user has already reached in the panel.
        const panel = main.current;
        if (!panel || panel.contains(document.activeElement)) return;
        panel.focus({ preventScroll: true });
        window.scrollTo({top:0,behavior:'instant'});
      });
    };
    const changed = () => change(window.location.hash);
    // Next's top navigation can push a same-page fragment without dispatching
    // hashchange. Keep Connections and the bell usable from an open panel.
    const follow = (event: MouseEvent) => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target || anchor.hasAttribute('download')) return;
      const url = new URL(anchor.href);
      if (url.origin === location.origin && url.pathname === location.pathname &&
          url.search === location.search && url.hash) change(url.hash);
    };
    window.addEventListener('hashchange',changed);
    window.addEventListener('popstate',changed);
    document.addEventListener('click',follow,true);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      window.removeEventListener('hashchange',changed);
      window.removeEventListener('popstate',changed);
      document.removeEventListener('click',follow,true);
    };
  }, []);
  return <div className="mx-auto grid w-full max-w-7xl min-w-0 items-start gap-5 px-3 py-5 sm:px-6 md:grid-cols-[14.5rem_minmax(0,1fr)] md:gap-7 md:py-8 lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-10">
    <aside className="min-w-0 md:sticky md:top-20 md:max-h-[calc(100dvh-6rem)] md:overflow-y-auto md:pr-2"
      onKeyDown={e => {if (e.key === 'Escape' && expanded) {setExpanded(false);menu.current?.focus();}}}>
      <div className="hidden items-center gap-2 pb-4 text-xl font-semibold md:flex">
        <SlidersHorizontal size={19} aria-hidden />Settings
      </div>
      <button ref={menu} type="button" aria-label="Settings menu" aria-expanded={expanded}
        aria-controls="settings-navigation" onClick={() => setExpanded(old => !old)}
        className="flex min-h-11 w-full items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-900 md:hidden">
        <SlidersHorizontal size={16} aria-hidden /><span className="text-slate-500 dark:text-slate-400">Settings</span>
        <span aria-hidden>/</span><span className="min-w-0 truncate font-medium">{selected.label}</span>
        <ChevronDown aria-hidden size={16} className={'ml-auto shrink-0 ' + (expanded?'rotate-180':'')} />
      </button>
      <nav aria-label="Settings" id="settings-navigation"
        className={(expanded ? 'block ' : 'hidden ') + 'mt-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white px-3 dark:divide-slate-800 dark:border-slate-700 dark:bg-slate-900 md:mt-0 md:block md:shadow-sm'}>
        {groups.map(group => <div key={group.label} className="py-3 md:first:pt-0">
          <p className="px-3 pb-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400">{group.label}</p>
          <ul className="space-y-0.5">
            {group.items.map(({key,label,icon:Icon}) => <li key={key}>
              <a href={'#'+key} aria-current={key===selected.key ? 'page' : undefined}
                className={'relative flex min-h-11 items-center gap-2.5 rounded-lg px-3 text-sm outline-offset-0 focus-visible:ring-2 focus-visible:ring-sky-500 md:min-h-9 ' +
                  (key===selected.key ? 'bg-sky-100/75 font-semibold text-sky-900 dark:bg-sky-950 dark:text-sky-200' :
                    'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800')}>
                {key === selected.key && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-sky-600 dark:bg-sky-400" />}
                <Icon size={16} aria-hidden className="shrink-0"/>{label}
              </a>
            </li>)}
          </ul>
        </div>)}
      </nav>
    </aside>
    <div ref={main} role="region" aria-label="Selected settings" tabIndex={-1}
      className="min-w-0 scroll-mt-20 space-y-5 focus:outline-none [overflow-wrap:anywhere]">
      <div key={selected.key} id={selected.key==='installed-plugins'?undefined:selected.key} className="min-w-0 scroll-mt-20 space-y-5">
        {children(selected.key,selected.component)}
      </div>
    </div>
  </div>;
}
