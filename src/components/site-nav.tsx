'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Code2, FolderGit2, KeyRound, ListChecks, Menu, MessageSquare, X } from 'lucide-react';
import { SessionSearch } from './session-search';
import { AccountMenu } from './account-menu';
import { ThemeToggle } from './theme-toggle';
import { csrfCookie, fetchSignedInUser, signOut, SignedInUser } from '@/lib/client-auth';
import { APP_VERSION } from '@/lib/version';

const ENTRY = 'inline-flex items-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-950 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white';
const ACTIVE = 'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-100';
const MENU_ITEM = 'flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800';

export function SiteNav() {
  const [user, setUser] = useState<SignedInUser | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  const pathname = usePathname() || '/';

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

  useEffect(() => setMenuOpen(false), [pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    function onKey(event: KeyboardEvent) { if (event.key === 'Escape') setMenuOpen(false); }
    function onPointer(event: MouseEvent) { if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false); }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointer);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onPointer); };
  }, [menuOpen]);

  async function logout() {
    await signOut();
    setUser(null);
    router.push('/');
  }

  const links = user
    ? [
        { href: '/dashboard', label: 'Sessions', icon: MessageSquare, active: pathname.startsWith('/dashboard') || pathname.startsWith('/sessions') },
        { href: '/projects', label: 'Projects', icon: FolderGit2, active: pathname.startsWith('/projects') },
        { href: '/approvals', label: 'Approvals', icon: ListChecks, active: pathname === '/approvals' },
      ]
    : [];

  return (
    <nav className="sticky top-0 z-20 border-b border-slate-200 bg-white/85 backdrop-blur dark:border-slate-800 dark:bg-slate-950/85">
      <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <Link href="/" aria-label="PCP home" className="inline-flex min-w-0 items-center gap-3 text-slate-950 dark:text-slate-50">
          <Image src="/icon.svg" alt="" width={34} height={34} className="shrink-0" unoptimized />
          <span className="hidden min-w-0 xl:block">
            <span className="block truncate text-sm font-semibold">Personal Context Protocol</span>
            <span className="block text-xs leading-4 text-slate-500 dark:text-slate-400">v {APP_VERSION}</span>
          </span>
        </Link>
        {user && pathname !== '/search' && <div className="min-w-0 flex-1 md:max-w-sm"><SessionSearch /></div>}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          {links.map(({ href, label, icon: Icon, active }) => (
            <Link key={href} href={href} title={label} className={`hidden md:inline-flex ${ENTRY} ${active ? ACTIVE : ''}`} aria-current={active ? 'page' : undefined}>
              <Icon size={16} /> <span className="sr-only lg:not-sr-only">{label}</span>
            </Link>
          ))}
          {user && (
            <Link className={`hidden md:inline-flex ${ENTRY}`} href="/settings#installed-plugins"><KeyRound size={16} /> Connections</Link>
          )}
          <a className={`hidden lg:inline-flex ${ENTRY}`} href="https://github.com/Nesbitt-bot/personal-context-protocol" rel="noreferrer" target="_blank">
            <Code2 size={16} /> Source
          </a>
          <div className={user ? 'hidden sm:block' : ''}><ThemeToggle /></div>
          {user && (
            <div className="relative md:hidden" ref={menuRef}>
              <button
                ref={menuButtonRef}
                className={ENTRY}
                onClick={() => setMenuOpen((open) => !open)}
                type="button"
                aria-expanded={menuOpen}
                aria-controls="pcp-nav-menu"
                aria-label="Menu"
              >
                {menuOpen ? <X size={16} /> : <Menu size={16} />}
              </button>
              {menuOpen && (
                <div id="pcp-nav-menu" className="absolute right-0 top-full mt-2 w-56 rounded-md border border-slate-200 bg-white p-1 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                  <p className="truncate px-3 py-2 text-xs text-slate-500 dark:text-slate-400">{user.display_name}</p>
                  {links.map(({ href, label, icon: Icon, active }) => (
                    <Link key={href} href={href} className={`${MENU_ITEM} ${active ? 'bg-sky-50 text-sky-900 dark:bg-sky-950/50 dark:text-sky-100' : ''}`} aria-current={active ? 'page' : undefined}>
                      <Icon size={16} /> {label}
                    </Link>
                  ))}
                  {user && (
                    <Link className={MENU_ITEM} href="/settings#installed-plugins"><KeyRound size={16} /> Connections</Link>
                  )}
                </div>
              )}
            </div>
          )}
          {user ? <AccountMenu user={user} logout={logout} /> : (
            <Link className={ENTRY} href={`/login${pathname === '/' || pathname.startsWith('/login') ? '' : `?next=${encodeURIComponent(pathname)}`}`}>Login</Link>
          )}
        </div>
      </div>
    </nav>
  );
}
