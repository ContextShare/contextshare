import { HardDrive, MessagesSquare } from 'lucide-react';
import { divider, panel, quiet } from '@cdk/styles';
import { ContextHelp } from './context-help';
import type { ProfileStats } from '@/lib/profile-stats';

const sizes = [
  ['messages', 'Message text', 'bg-sky-600 dark:bg-sky-400'],
  ['attachments', 'Message attachments', 'bg-emerald-600 dark:bg-emerald-400'],
  ['task_files', 'Task files and revisions', 'bg-violet-600 dark:bg-violet-400'],
  ['summaries', 'Session summaries', 'bg-amber-500'],
  ['descriptions', 'Task descriptions', 'bg-rose-500'],
] as const;

function bytes(value: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
  }
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' ' + units[index];
}

export function AccountDates({ stats }: { stats: ProfileStats }) {
  const dates = [['Registered', stats.registered_at], ['Last sign-in', stats.last_login_at]] as const;
  return <dl className="flex basis-full flex-wrap gap-x-8 gap-y-2 text-sm">
    {dates.map(([label, value]) => <div key={label} className="flex flex-wrap gap-x-2">
      <dt className={quiet}>{label}</dt>
      <dd>{value ? <time dateTime={value} title={value}>{new Date(value).toLocaleString(undefined, {
        dateStyle: 'medium', timeStyle: 'short',
      })}</time> : 'Unknown'}</dd>
    </div>)}
  </dl>;
}

function Storage({ stats }: { stats: ProfileStats }) {
  return <section className={panel + ' p-4 sm:p-5'} aria-labelledby="profile-storage">
    <div className="flex items-center gap-1">
      <h2 className="flex items-center gap-2 font-semibold" id="profile-storage">
        <HardDrive aria-hidden size={18} />Storage used
      </h2>
      <ContextHelp label="Storage used" help="The total includes archived sessions, each attachment reference, every saved task file revision and current task descriptions. Compression, duplicate files and database overhead can change disk usage." />
    </div>
    <p className="mt-4 text-2xl font-semibold tabular-nums" title={stats.storage_bytes.toLocaleString() + ' bytes'}>
      {bytes(stats.storage_bytes)}
    </p>
    <div aria-hidden className="my-4 flex h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
      {stats.storage_bytes > 0 && sizes.map(([key, , color]) =>
        <span key={key} className={color} style={{ width: 100 * stats.storage[key] / stats.storage_bytes + '%' }} />)}
    </div>
    <dl className="space-y-2 text-sm">
      {sizes.map(([key, label, color]) => <div key={key} className="flex items-baseline justify-between gap-3">
        <dt className="flex items-center gap-2"><span className={color + ' h-2 w-2 shrink-0 rounded-full'} aria-hidden />{label}</dt>
        <dd className="shrink-0 font-medium tabular-nums" title={stats.storage[key].toLocaleString() + ' bytes'}>
          {bytes(stats.storage[key])}
        </dd>
      </div>)}
    </dl>
  </section>;
}

export function ProfileOverview({ stats }: { stats: ProfileStats }) {
  const counts = [
    ['Total sessions', stats.sessions], ['Messages', stats.messages],
    ['Unarchived', stats.sessions - stats.archived], ['Archived', stats.archived],
  ] as const;
  const work = [
    ['Tasks', stats.tasks, stats.completed_tasks.toLocaleString() + ' complete'],
    ['Projects', stats.projects, stats.archived_projects.toLocaleString() + ' archived'],
    ['Enrolled devices', stats.devices, null],
  ] as const;
  return <div className="grid gap-4 md:grid-cols-2">
    <section className={panel + ' p-4 sm:p-5'} aria-labelledby="personal-sessions">
      <div className="flex items-center gap-1">
        <h2 className="flex items-center gap-2 font-semibold" id="personal-sessions">
          <MessagesSquare aria-hidden size={18} />Personal sessions
        </h2>
        <ContextHelp label="Personal sessions" help="Counts include only your own records. Enrolled devices have a valid upload connection." />
      </div>
      <dl className="my-4 grid grid-cols-2 gap-4">
        {counts.map(([label, count]) => <div key={label}>
          <dt className={quiet + ' text-sm'}>{label}</dt>
          <dd className="text-xl font-semibold tabular-nums [overflow-wrap:anywhere]">{count.toLocaleString()}</dd>
        </div>)}
      </dl>
      <h3 className={divider + ' border-t pt-3 font-semibold'}>Your workspace</h3>
      <dl className="mt-2 space-y-2 text-sm">
        {work.map(([label, count, detail]) => <div key={label} className="flex flex-wrap justify-between gap-x-2">
          <dt>{label}</dt>
          <dd className="font-medium tabular-nums">{count.toLocaleString()}
            {detail && <span className={quiet + ' font-normal'}> · {detail}</span>}
          </dd>
        </div>)}
      </dl>
    </section>
    <Storage stats={stats} />
  </div>;
}
