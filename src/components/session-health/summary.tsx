import type { SessionActivity, SessionHealth, SessionOutcome } from '@/lib/session-health/contract';

export const outcomes: Record<SessionOutcome,string> = {
  ready_for_review:'Ready for review', done:'Done', terminated:'Terminated',
};
const activities: Record<SessionActivity,string> = {
  working:'Working', waiting_approval:'Waiting for approval', turn_complete:'Turn complete',
  interrupted:'Interrupted', stale:'Stale', unknown:'Activity unknown',
};

export function HealthSummary({data}: {data: SessionHealth}) {
  const active = data.activity === 'working';
  const attention = data.activity === 'waiting_approval' || data.activity === 'interrupted';
  const tone = active ? 'text-emerald-700 dark:text-emerald-300' : attention
    ? 'text-amber-800 dark:text-amber-300' : 'text-slate-600 dark:text-slate-300';
  return <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs font-normal leading-5">
    <span className={tone}>{activities[data.activity]}</span>
    {data.owner && <span className="font-medium text-sky-800 dark:text-sky-300">Owner · {outcomes[data.owner]}</span>}
    {data.agent && <span className="text-violet-800 dark:text-violet-300">Agent suggests · {outcomes[data.agent]}</span>}
    {data.superseded && <span className="text-amber-800 dark:text-amber-300">Outcome outdated</span>}
    {!data.verified && <span className="text-slate-500 dark:text-slate-400">Recording unverified</span>}
  </span>;
}
