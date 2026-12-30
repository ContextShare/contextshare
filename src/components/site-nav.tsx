'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { refreshComponentSettings, useComponentSettings } from '@/lib/use-component-settings';
import { ComponentNavigation } from './component-navigation';
import { PageFind } from './page-find';
import { AccountMenu } from './account-menu';
import { NotificationBell } from './notifications/inbox';
import { ThemeToggle } from './theme-toggle';
import { csrfCookie, fetchSignedInUser, signOut, SignedInUser } from '@/lib/client-auth';
import { APP_VERSION } from '@/lib/version';

const ENTRY = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-slate-200 px-2 py-2 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-950 focus-visible:ring-2 focus-visible:ring-sky-500 sm:px-2.5 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white';

export function SiteNav({ localFindOnly = false, onSessionChange }: {
  localFindOnly?: boolean;
  onSessionChange?: (method: SignedInUser['method'] | null) => void;
} = {}) {
  const [user, setUser] = useState<SignedInUser | null>(null);
  const router = useRouter();
  const pathname = usePathname() || '/';
  const personal = user?.method === 'oidc';
  const settings = useComponentSettings();
  const searchAccess = settings?.components.filter(item => item.enabled).map(item => item.id).join(',');

  useEffect(() => {
    let active = true;
    let csrf = csrfCookie();
    function refresh() {
      const current = csrf;
      fetchSignedInUser().then(user => {
        if (active && current === csrfCookie()) {
          setUser(user);
          onSessionChange?.(user?.method ?? null);
        }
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
  }, [onSessionChange]);

  async function logout() {
    await signOut();
    refreshComponentSettings();
    setUser(null);
    onSessionChange?.(null);
    router.push('/');
  }

  return (
    <nav aria-label="Primary" className="sticky top-0 z-20 shrink-0 border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950">
      <div className="flex items-center gap-1 px-1 py-3 min-[375px]:gap-1.5 min-[375px]:px-2 sm:gap-3 sm:px-3 xl:px-6">
        <Link href={user ? '/projects' : '/'} aria-label="ContextShare home" title={user ? 'Projects and tasks' : 'ContextShare home'} className="inline-flex shrink-0 items-center gap-3 text-slate-950 dark:text-slate-50">
          <Image src="/icon.svg" alt="" width={34} height={34} priority unoptimized />
          <span className="hidden min-w-0 min-[1440px]:block">
            <span className="block truncate text-sm font-semibold text-primary-700 dark:text-primary-300">ContextShare</span>
            <span className="block text-xs leading-4 text-slate-500 dark:text-slate-400">v {APP_VERSION}</span>
          </span>
        </Link>
        {user && <div className="contents md:block md:min-w-0 md:flex-1">
          <ComponentNavigation key={pathname + ':' + user.user_id}
            pathname={pathname} personal={personal} owner={user.user_id} />
        </div>}
        {user && pathname !== '/search' &&
          <div className="flex min-w-0 flex-1 md:w-[clamp(12rem,18vw,24rem)] md:flex-none">
            <PageFind key={[pathname, user.user_id, localFindOnly, searchAccess].join(':')} localOnly={localFindOnly} />
          </div>}
        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
          <ThemeToggle compact={!!user} />
          {user?.method === 'oidc' && <NotificationBell key={pathname + ':' + user.user_id + ':' + user.server_time} />}
          {user ? <AccountMenu user={user} logout={logout} /> : (
            <Link className={ENTRY} href={`/login${pathname === '/' || pathname.startsWith('/login') ? '' : `?next=${encodeURIComponent(pathname)}`}`}>Login</Link>
          )}
        </div>
      </div>
    </nav>
  );
}
