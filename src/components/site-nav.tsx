'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ChevronDown, FolderGit2, LayoutGrid, Menu, MessageSquare, X } from 'lucide-react';
import { refreshComponentSettings, useComponentSettings } from '@/lib/use-component-settings';
import { ComponentNavigation, componentIsActive } from './component-navigation';
import { PageFind } from './page-find';
import { AccountMenu } from './account-menu';
import { NotificationBell } from './notifications/inbox';
import { ThemeToggle } from './theme-toggle';
import { csrfCookie, fetchSignedInUser, signOut, SignedInUser } from '@/lib/client-auth';
import { APP_VERSION } from '@/lib/version';

const ENTRY = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-slate-200 px-2 py-2 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-950 focus-visible:ring-2 focus-visible:ring-sky-500 sm:px-2.5 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white';
const ACTIVE = 'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-100';
const MENU_ITEM = 'flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800';

const coreLinks = [
  { href: '/dashboard', label: 'Sessions', icon: MessageSquare },
  { href: '/projects', label: 'Projects', icon: FolderGit2 },
];

function CoreLinks({ pathname, mobile = false }: { pathname: string; mobile?: boolean }) {
  return <>{coreLinks.map(({href, label, icon: Icon}) => {
    const active = pathname === href || pathname.startsWith(href + '/') ||
      (href === '/dashboard' && pathname.startsWith('/sessions/'));
    const style = mobile ? MENU_ITEM : `hidden md:inline-flex ${ENTRY}`;
    return <Link key={href} href={href} title={label} className={`${style} ${active ? ACTIVE : ''}`}
      aria-current={active ? 'page' : undefined}>
      <Icon size={16} aria-hidden />
      <span className={mobile ? undefined : 'sr-only lg:not-sr-only'}>{label}</span>
    </Link>;
  })}</>;
}

function NavDisclosure({ components = false, active = false, children }: {
  components?: boolean; active?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = components ? 'pcp-components-menu' : 'pcp-nav-menu';
  const label = components ? 'Components' : 'Menu';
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
  return (
    <div ref={root} className={components ? 'shrink-0 sm:relative' : 'relative shrink-0 md:hidden'}>
      <button ref={trigger} type="button" aria-label={label} title={label} aria-expanded={open}
        aria-controls={open ? id : undefined} className={`${ENTRY} ${open || active ? ACTIVE : ''}`}
        onClick={() => setOpen(value => !value)}>
        {components ? <>
          <LayoutGrid size={17} aria-hidden className="text-secondary-700 dark:text-secondary-300" />
          <span className="hidden lg:inline">Components</span>
          <ChevronDown size={14} aria-hidden className={`hidden lg:block ${open ? 'rotate-180' : ''}`} />
        </> : open ? <X size={16} aria-hidden /> : <Menu size={16} aria-hidden />}
      </button>
      {open && (
        <div id={id} role="group" aria-label={label} onClick={event => {
          if ((event.target as Element).closest('a')) setOpen(false);
        }} className={`absolute top-full z-20 mt-2 max-h-[calc(100dvh-5rem)] overflow-y-auto overscroll-contain rounded-lg border border-slate-200 bg-white p-1 shadow-xl dark:border-slate-700 dark:bg-slate-900 ${
          components ? 'left-2 w-80 max-w-[calc(100vw-1rem)] sm:left-0' : 'right-0 w-56 max-w-[calc(100vw-7rem)]'
        }`}>
          {children}
        </div>
      )}
    </div>
  );
}

export function SiteNav({ localFindOnly = false }: { localFindOnly?: boolean } = {}) {
  const [user, setUser] = useState<SignedInUser | null>(null);
  const router = useRouter();
  const pathname = usePathname() || '/';
  const personal = user?.method === 'oidc';
  const settings = useComponentSettings();
  const hasComponents = settings?.components.some(item => item.available);
  const searchAccess = settings?.components.filter(item => item.enabled).map(item => item.id).join(',');

  useEffect(() => {
    let active = true;
    let csrf = csrfCookie();
    function refresh() {
      const current = csrf;
      fetchSignedInUser().then(user => {
        if (active && current === csrfCookie()) setUser(user);
      });
    }
    // A fresh login in another tab rotates both cookies, including the readable CSRF cookie.
    function onVisible() {
      if (document.hidden) return;
      const next = csrfCookie();
      if (next === csrf) return;
      csrf = next;
      refresh();
    }
    refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  async function logout() {
    await signOut();
    refreshComponentSettings();
    setUser(null);
    router.push('/');
  }

  return (
    <nav aria-label="Primary" className="sticky top-0 z-20 border-b border-slate-200 bg-white/85 backdrop-blur dark:border-slate-800 dark:bg-slate-950/85">
      <div className="flex items-center gap-1 px-1 py-3 min-[375px]:gap-1.5 min-[375px]:px-2 sm:gap-3 sm:px-6 lg:px-3 xl:px-6">
        <Link href="/" aria-label="ContextShare home" title="ContextShare home" className="inline-flex shrink-0 items-center gap-3 text-slate-950 dark:text-slate-50">
          <Image src="/icon.svg" alt="" width={34} height={34} priority unoptimized />
          <span className="hidden min-w-0 xl:block">
            <span className="block truncate text-sm font-semibold text-primary-700 dark:text-primary-300">ContextShare</span>
            <span className="block text-xs leading-4 text-slate-500 dark:text-slate-400">v {APP_VERSION}</span>
          </span>
        </Link>
        {user && hasComponents && <NavDisclosure key={pathname} components active={componentIsActive(pathname, personal)}>
          <ComponentNavigation pathname={pathname} personal={personal} />
        </NavDisclosure>}
        {user && pathname !== '/search' &&
          <PageFind key={[pathname, user.user_id, localFindOnly, searchAccess].join(':')} localOnly={localFindOnly} />}
        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2 lg:gap-1 xl:gap-2">
          {user && <CoreLinks pathname={pathname} />}
          <div className={user ? 'hidden sm:block' : ''}><ThemeToggle /></div>
          {user && <NavDisclosure key={pathname}>
            <p className="truncate px-3 py-2 text-xs text-slate-500 dark:text-slate-400">{user.display_name}</p>
            <CoreLinks pathname={pathname} mobile />
          </NavDisclosure>}
          {user?.method === 'oidc' && <NotificationBell key={pathname + ':' + user.user_id + ':' + user.server_time} />}
          {user ? <AccountMenu user={user} logout={logout} /> : (
            <Link className={ENTRY} href={`/login${pathname === '/' || pathname.startsWith('/login') ? '' : `?next=${encodeURIComponent(pathname)}`}`}>Login</Link>
          )}
        </div>
      </div>
    </nav>
  );
}
