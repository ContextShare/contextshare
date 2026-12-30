import { standalone } from '@/lib/component-mode';
import Link from 'next/link';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentId } from '@/lib/component-contract';
import { useComponentSettingsState } from '@/lib/use-component-settings';
import { ChartColumn, ListChecks, ListFilter, FolderOpen, Search, FolderGit2, LayoutGrid, MessageSquare, Settings, type LucideIcon } from 'lucide-react';

type ComponentEntry = {
  id: ComponentId;
  label: string;
  icon: LucideIcon;
  description: string;
  href: string;
  personal?: boolean;
  ownerTaskLink?: string;
};

// Keep the catalog in docs/components/index.md in sync with this registration.
export const components: readonly ComponentEntry[] = standalone ? [] : [
  { id: 'contextapproval', label: 'Approvals', icon: ListChecks, href: '/approvals', personal: true,
    description: 'Review questions from waiting agents' },
  { id: 'contextstats', label: 'Stats', icon: ChartColumn, href: '/stats', personal: true,
    description: 'Explore task branches, time and token use' },
  { id: 'contextsearch', label: 'Search', icon: Search, href: '/search',
    description: 'Explore the OpenSearch index and find sessions' },
  { id: 'contextartifacts', label: 'Artifacts', icon: FolderOpen, href: '/artifacts',
    ownerTaskLink: 'View task files',
    description: 'Edit task notes and browse session attachments' },
  { id: 'contextrules', label: 'Conditional Rules', icon: ListFilter, href: '/rules',
    description: 'Write Markdown conditions and actions, then review where agents applied them' },
];

// A direct link keeps private notes reachable even when a folder has no
// message attachments. Never preload private files or abandon a task draft.
export function OwnerTaskLinks({id, className}: {id: string; className: string}) {
  const { settings } = useComponentSettingsState();
  if (!settings?.editable) return null;
  return <>{components.map(entry => {
    if (!entry.ownerTaskLink || !settings.components.some(c => c.id === entry.id && c.enabled)) return null;
    const Icon = entry.icon;
    return <a key={entry.id} className={className} target="_blank" rel="noopener noreferrer"
      href={entry.href+'?task_id='+encodeURIComponent(id)} title="Opens in a new tab">
      <Icon size={15} aria-hidden />{entry.ownerTaskLink}
    </a>;
  })}</>;
}

type Page = {
  href: string;
  label: string;
  icon: LucideIcon;
  description: string;
  status?: 'Off in Settings' | 'Disabled by server';
};

const workspace: Page[] = [
  { href: '/dashboard', label: 'Sessions', icon: MessageSquare, description: 'Browse recorded sessions' },
  { href: '/projects', label: 'Projects', icon: FolderGit2, description: 'Open projects and task boards' },
];
const settingsPage: Page = { href: '/settings', label: 'Settings', icon: Settings, description: 'Manage preferences and components' };
const pinned = ['/dashboard', '/projects', '/approvals', '/rules'];
const linkStyle = 'rounded-lg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500';
const activeStyle = 'bg-sky-50 text-sky-900 dark:bg-sky-950 dark:text-sky-100';
const defaultStyle = 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800';

function isCurrent(entry: Page, pathname: string) {
  return pathname === entry.href || pathname.startsWith(entry.href + '/') ||
    (entry.href === '/dashboard' && pathname.startsWith('/sessions/')) ||
    (entry.href === '/projects' && pathname.startsWith('/tasks/'));
}

// Keep just the catalog destinations, never task IDs, session URLs or search terms.
function useRecentPages(owner: string, current?: string) {
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    const key = 'pcp-recent-pages:' + owner;
    try {
      const stored: unknown = JSON.parse(sessionStorage.getItem(key) || '[]');
      const known = [...workspace, ...components, settingsPage].map(page => page.href);
      const previous = Array.isArray(stored) ? stored.filter(href => known.includes(href)) : [];
      const pages = [...new Set([...(current ? [current] : []), ...previous])].slice(0, 4);
      setRecent(pages);
      if (current) sessionStorage.setItem(key, JSON.stringify(pages));
    } catch { /* Browsers can disable storage. Navigation still works. */ }
  }, [owner, current]);
  return recent;
}

function PageShortcuts({ pages, pathname }: { pages: Page[]; pathname: string }) {
  const row = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(0);
  // Measure the real items, including zoom, font size, and account-specific pages.
  // Keep overflowing items in the layout but remove them from focus and hit testing.
  useLayoutEffect(() => {
    const container = row.current!;
    const items = Array.from(container.children);
    const measure = () => {
      const right = container.getBoundingClientRect().right;
      setVisible(items.filter(item => item.getBoundingClientRect().right <= right + 0.5).length);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    items.forEach(item => observer.observe(item));
    return () => observer.disconnect();
  }, [pages]);

  return <div ref={row} role="group" aria-label="Page shortcuts"
    className="contents md:flex md:min-w-0 md:items-center md:gap-0.5 md:overflow-clip">
    {pages.map(({href, label, icon: Icon, description}, index) => {
      const active = isCurrent(pages[index], pathname);
      return <Link key={href} href={href} title={description} aria-label={label}
        aria-current={active ? 'page' : undefined}
        className={`${linkStyle} ${active ? activeStyle : defaultStyle}
          ${pinned.includes(href) ? 'flex' : 'hidden'} ${index < visible ? '' : 'md:invisible'}
          min-w-0 flex-1 flex-col items-center justify-center gap-1 whitespace-nowrap py-1 text-[11px] font-medium
          md:flex md:min-h-10 md:flex-none md:flex-row md:gap-1.5 md:px-1.5 md:py-2 md:text-[13px] lg:px-2 lg:text-sm 2xl:px-2.5`}>
        <Icon aria-hidden size={17} className="md:hidden xl:block" />
        <span>{href === '/rules' ? 'Rules' : label}</span>
      </Link>;
    })}
  </div>;
}

function PageList({ title, pages, pathname }: { title: string; pages: Page[]; pathname: string }) {
  if (!pages.length) return null;
  return <section aria-label={title}>
    <h2 className="px-3 pb-1 pt-2 text-xs font-semibold text-slate-500 dark:text-slate-400">{title}</h2>
    <ul className="grid grid-cols-2 gap-1">
      {pages.map(page => {
        const { label, icon: Icon, href, description, status } = page;
        const current = isCurrent(page, pathname);
        const content = <>
          <Icon aria-hidden size={16} className="shrink-0" />
          <span>{label}{status && <span className="block text-xs font-normal">{status}</span>}</span>
        </>;
        const item = 'flex min-h-11 items-center gap-2 px-2 py-2 text-sm font-medium';
        return <li key={href} className="min-w-0">
          {status === 'Disabled by server'
            ? <div className={item + ' text-slate-500 dark:text-slate-400'}>{content}</div>
            : <Link className={`${item} ${linkStyle} ${current ? activeStyle : defaultStyle}`}
                href={status ? '/settings#components' : href} title={description}
                aria-label={status ? `Enable ${label} in Settings` : label}
                aria-current={current && !status ? 'page' : undefined}>{content}</Link>}
        </li>;
      })}
    </ul>
  </section>;
}

export function ComponentNavigation({ pathname, personal, owner }: {
  pathname: string; personal: boolean; owner: string;
}) {
  const { settings, failed } = useComponentSettingsState();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pages = useMemo(() => {
    const tools: Page[] = [];
    for (const entry of components) {
      if (entry.personal && !personal) continue;
      const item = settings?.components.find(item => item.id === entry.id);
      if (!item) continue;
      tools.push({ ...entry, status: !item.available ? 'Disabled by server' : !item.enabled ? 'Off in Settings' : undefined });
    }
    // Keep phone shortcuts first even when a component is disabled.
    return [...workspace, ...tools.filter(page => pinned.includes(page.href)),
      ...tools.filter(page => !pinned.includes(page.href)), settingsPage];
  }, [settings, personal]);
  const shortcuts = useMemo(() => pages.filter(page => !page.status && page !== settingsPage), [pages]);
  const current = pages.find(page => !page.status && isCurrent(page, pathname));
  const recent = useRecentPages(owner, current?.href);
  const previous = recent.flatMap(href => pages.filter(page => page.href === href && page !== current && !page.status)).slice(0, 3);
  const others = pages.filter(page => !previous.includes(page));

  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return <div ref={root} className="pcp-page-switcher fixed inset-x-0 bottom-0 flex items-stretch border-t border-slate-200 bg-white px-1 pt-1 dark:border-slate-800 dark:bg-slate-950 md:relative md:inset-auto md:w-fit md:max-w-full md:items-center md:gap-1 md:border-0 md:p-0">
    <PageShortcuts pages={shortcuts} pathname={pathname} />
    <button ref={trigger} type="button" aria-label="Jump to a page" title="Jump to a page"
      aria-expanded={open} aria-controls={open ? 'pcp-page-switcher' : undefined}
      className={`${linkStyle} ${open ? activeStyle : defaultStyle} flex min-w-0 flex-1 flex-col items-center justify-center gap-1 py-1 text-[11px] font-medium md:h-10 md:w-10 md:flex-none`}
      onClick={() => setOpen(value => !value)}>
      <LayoutGrid size={17} aria-hidden /><span className="md:hidden">All</span>
    </button>
    {open && <div id="pcp-page-switcher" role="group" aria-label="Page switcher"
      onClick={event => { if ((event.target as Element).closest('a')) setOpen(false); }}
      className="absolute inset-x-2 bottom-full z-20 mb-2 max-h-[calc(100dvh-9rem-env(safe-area-inset-bottom))] overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white p-2 shadow-xl dark:border-slate-700 dark:bg-slate-900 md:inset-x-auto md:left-[max(0px,100%-25rem)] md:bottom-auto md:top-full md:mb-0 md:mt-2 md:max-h-[calc(100dvh-5rem)] md:w-[25rem]">
      <PageList title="Recent" pages={previous} pathname={pathname} />
      <PageList title={previous.length ? 'Other pages' : 'All pages'} pages={others} pathname={pathname} />
      {failed && <p className="p-2 text-sm" role="status">Component settings unavailable.</p>}
    </div>}
  </div>;
}
