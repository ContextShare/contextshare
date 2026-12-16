'use client';
import { useEffect, useState } from 'react';
import { ExternalLink, RotateCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { SiteNav } from '@/components/site-nav';
import { Avatar } from '@/components/account-menu';
import { fetchSignedInUser, type SignedInUser, uiAuthHeaders } from '@/lib/client-auth';

type Counts = { sessions: number; archived: number };
type ProfileData = { account_url: string | null; stats: Counts | null };

function PersonalSessions({ counts }: { counts: Counts }) {
  return <section aria-labelledby="personal-sessions">
    <h2 id="personal-sessions" className="mb-3 font-semibold">Personal sessions</h2>
    <dl className="grid grid-cols-3 divide-x divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-900">
      {[['Total', counts.sessions], ['Unarchived', counts.sessions - counts.archived], ['Archived', counts.archived]]
        .map(([title, count]) => <div key={title} className="min-w-0 px-2 py-4 text-center sm:p-5 sm:text-left">
          <dt className="text-xs text-slate-600 dark:text-slate-300 sm:text-sm">{title}</dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums [overflow-wrap:anywhere] sm:text-2xl">{count.toLocaleString()}</dd>
        </div>)}
    </dl>
  </section>;
}

export default function Profile() {
  const router = useRouter();
  const [user, setUser] = useState<SignedInUser | null>(null);
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const auth = uiAuthHeaders();
    function reset() {
      setFailed(false);
      setProfile(null);
      setUser(null);
    }
    function current() {
      if (controller.signal.aborted) return false;
      const next = uiAuthHeaders();
      if (next.Authorization === auth.Authorization && next['X-PCP-CSRF'] === auth['X-PCP-CSRF']) return true;
      controller.abort();
      reset();
      setAttempt(value => value + 1);
      return false;
    }
    async function load() {
      reset();
      const signedIn = await fetchSignedInUser();
      if (!current()) return;
      if (!signedIn) return router.replace('/login?next=/profile');
      setUser(signedIn);
      if (signedIn.method !== 'oidc') return;
      const response = await fetch('/api/v1/profile', {
        headers: auth, cache: 'no-store', redirect: 'error', signal: controller.signal,
      });
      if (!current()) return;
      if (response.status === 401) return router.replace('/login?next=/profile');
      if (!response.ok) throw new Error('Profile request failed');
      const data: ProfileData = await response.json();
      if (current()) setProfile(data);
    }
    void load().catch(() => { if (current()) setFailed(true); });
    const timer = window.setInterval(current, 2000);
    window.addEventListener('storage', current);
    window.addEventListener('pageshow', current);
    document.addEventListener('visibilitychange', current);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('storage', current);
      window.removeEventListener('pageshow', current);
      document.removeEventListener('visibilitychange', current);
    };
  }, [router, attempt]);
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
      : !user ? <p role="status">Loading profile…</p>
      : user.method === 'break_glass' ? <p>Personal session counts require a Casdoor account.</p>
      : !profile ? <p role="status">Loading session counts…</p>
      : profile.stats ? <PersonalSessions counts={profile.stats} />
      : <p role="status">Personal session counts are unavailable.</p>}
  </div></main>;
}
