'use client';
import { useEffect, useState } from 'react';
import { ArrowRight, ChartColumn, ExternalLink, ListChecks, MessagesSquare, RotateCw } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { SiteNav } from '@/components/site-nav';
import { Avatar } from '@/components/account-menu';
import { fetchSignedInUser, SignedInUser, uiAuthHeaders } from '@/lib/client-auth';
import { useComponentEnabled, useComponentSettingsState } from '@/lib/use-component-settings';

type RecentSession = { id: string; title: string; last_message_at: string | null; created_at: string };
type ProfileData = {
  account_url: string | null;
  stats: { tasks: number; completed: number; sessions: number; archived: number } | null;
  recent_sessions?: RecentSession[];
};

function SessionTimelines({ sessions }: { sessions: RecentSession[] }) {
  const link = 'inline-flex min-h-10 shrink-0 items-center gap-1 rounded text-sm font-medium text-sky-700 hover:underline dark:text-sky-300';
  return <section className="mt-7" aria-labelledby="session-timelines">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3">
      <h2 id="session-timelines" className="flex items-center gap-2 font-semibold">
        <ChartColumn size={18} aria-hidden />Session timelines
      </h2>
      <Link href="/dashboard" prefetch={false} className={link}>View all sessions <ArrowRight size={15} aria-hidden /></Link>
    </div>
    <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">Inspect messages, tool calls, timing and recorded token use in your recent sessions.</p>
    {sessions.length ? <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-900">
      {sessions.map((session, index) => {
        const label = `timeline-title-${index}`;
        const at = session.last_message_at ?? session.created_at;
        return <li key={session.id} className="flex items-center justify-between gap-3 px-3 py-3 sm:px-5">
          <div className="min-w-0">
            <p id={label} title={session.title} className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere]">{session.title}</p>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              {session.last_message_at ? 'Last message' : 'Created'}{' '}
              <time dateTime={at}>{new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
            </p>
          </div>
          <Link aria-describedby={label} className={link} prefetch={false}
            href={`/dashboard?session=${encodeURIComponent(session.id)}&stats=1`}>
            View timeline <ArrowRight size={15} aria-hidden />
          </Link>
        </li>;
      })}
    </ul> : <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm dark:border-slate-700">No recent personal sessions.</p>}
  </section>;
}

function Totals({ title, total, closed }: { title: 'Tasks' | 'Sessions'; total: number; closed: number }) {
  const tasks = title === 'Tasks';
  const Icon = tasks ? ListChecks : MessagesSquare;
  const color = tasks ? 'bg-emerald-600' : 'bg-sky-600';
  return <section aria-label={title} className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
    <h3 className="flex items-center gap-2 font-medium"><Icon size={18} aria-hidden />{title}</h3>
    <p className="my-3 text-3xl font-semibold tabular-nums">{total.toLocaleString()}</p>
    <div aria-hidden className="mb-3 h-2 overflow-hidden rounded bg-slate-200 dark:bg-slate-700">
      <div className={`h-full ${color}`} style={{ width: total ? `${100 * (total - closed) / total}%` : '0%' }} />
    </div>
    <dl className="flex flex-wrap justify-between gap-2 text-sm tabular-nums">
      {[[tasks ? 'Open' : 'Unarchived', total - closed], [tasks ? 'Completed' : 'Archived', closed]].map(([label, value], index) =>
        <div className="flex items-center gap-1.5" key={label}>
          <dt className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <span aria-hidden className={`h-2 w-2 rounded-sm ${index ? 'bg-slate-200 dark:bg-slate-700' : color}`} />{label}
          </dt><dd className="font-medium">{value.toLocaleString()}</dd>
        </div>)}
    </dl>
  </section>;
}

export default function Profile() {
  const router = useRouter();
  const showStats = useComponentEnabled('contextstats');
  const { settings, failed: settingsFailed } = useComponentSettingsState();
  const ready = !!settings || !!settingsFailed;
  const [user, setUser] = useState<SignedInUser | null>(null);
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setFailed(false);
      setProfile(null);
      setUser(null);
      // Wait for the account preference before requesting totals. Anonymous
      // visits have no settings snapshot and still need the login redirect.
      const auth = uiAuthHeaders();
      if (!ready && (auth.Authorization || auth['X-PCP-CSRF'])) return;
      const current = await fetchSignedInUser();
      if (controller.signal.aborted) return;
      if (!current) return router.replace('/login?next=/profile');
      setUser(current);
      if (current.method !== 'oidc') return;
      const response = await fetch(showStats ? '/api/v1/profile?recent=1' : '/api/v1/profile', {
        headers: auth, cache: 'no-store', redirect: 'error', signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (response.status === 401) return router.replace('/login?next=/profile');
      if (!response.ok) throw new Error('Profile request failed');
      const data: ProfileData = await response.json();
      if (controller.signal.aborted || auth['X-PCP-CSRF'] !== uiAuthHeaders()['X-PCP-CSRF']) return;
      setProfile(showStats ? data : { account_url: data.account_url, stats: null });
    }
    load().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [router, attempt, ready, showStats]);
  const stats = showStats ? profile?.stats : null;
  return <main><SiteNav /><div className="mx-auto max-w-4xl px-4 py-8 sm:px-8">
    <h1 className="text-xl font-semibold">Profile</h1>
    {user && <div className="my-6 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6 dark:border-slate-700">
      <div className="flex min-w-0 items-center gap-3">
        <div className="shrink-0"><Avatar user={user} /></div>
        <div className="min-w-0"><p className="break-words font-medium">{user.display_name}</p>
          <p className="text-sm text-slate-600 dark:text-slate-400">{user.is_admin ? 'Administrator' : 'Member'} · {user.method === 'oidc' ? 'Casdoor' : 'Break-glass login'}</p>
        </div>
      </div>
      {profile?.account_url && <a href={profile.account_url} target="_blank" rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-700 hover:underline dark:text-sky-300">
        Casdoor account settings <ExternalLink size={15} aria-hidden /><span className="sr-only">(opens in a new tab)</span></a>}
    </div>}
    {failed ? <p role="alert" className="flex flex-wrap items-center gap-3 text-sm">Could not load your profile.
      <button type="button" className="inline-flex items-center gap-1 underline" onClick={() => setAttempt(n => n + 1)}><RotateCw size={14} />Retry</button></p>
      : !user ? <p role="status">Loading profile...</p>
      : !showStats ? null
      : user.method === 'break_glass' ? <p>Personal statistics require a Casdoor account.</p>
      : !profile ? <p role="status">Loading profile...</p>
      : !stats ? <p role="status">Personal statistics are unavailable.</p>
      : <><h2 className="mb-3 font-semibold">Your work</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Totals title="Tasks" total={stats.tasks} closed={stats.completed} />
          <Totals title="Sessions" total={stats.sessions} closed={stats.archived} />
        </div>
        <SessionTimelines sessions={profile.recent_sessions ?? []} /></>}
  </div></main>;
}
