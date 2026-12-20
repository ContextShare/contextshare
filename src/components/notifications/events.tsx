import { notificationEvents, type NotificationEvent } from '@/lib/notification-types';
import { approvalInstalled } from '@features/approval/metadata';
import { decisionStatus, selectedEvents } from './model';
import { muted, note } from './styles';

// Preserve saved subscriptions when the owner edits other providers on a
// server that does not currently have the decision component installed.
const visibleEvents = notificationEvents.filter(([id]) => approvalInstalled || id !== 'approval.requested');

export function SubscriptionSummary({ events, enabled = true }: { events: NotificationEvent[]; enabled?: boolean }) {
  const decisions = enabled && events.includes('approval.requested');
  const others = notificationEvents.filter(([id]) => id !== 'approval.requested' && events.includes(id));
  return <div className="space-y-1">
    {approvalInstalled && <p className={'text-sm font-medium ' + (decisions ? 'text-emerald-700 dark:text-emerald-300' :
      'text-amber-800 dark:text-amber-300')}>{decisionStatus(events, enabled)}</p>}
    {!!others.length && <p className={note}>{others.map(([, label]) => label).join(' · ')}</p>}
    {!visibleEvents.some(([id]) => events.includes(id)) && <p className={note}>No events selected.</p>}
  </div>;
}

export function EventChoices({ events, change }: { events: NotificationEvent[]; change: (value: NotificationEvent[]) => void }) {
  return <fieldset className="min-w-0 rounded-lg border border-slate-200 px-3 pb-2 dark:border-slate-700">
    <legend className="px-1 text-sm font-semibold">Subscribed events</legend>
    <p role="status" className={muted + ' mb-1 mt-1'}>{visibleEvents.some(([id]) => events.includes(id))
      ? 'Clear all selections to stop new notifications here.'
      : 'No events selected. Saving will leave notifications off here.'}</p>
    {visibleEvents.map(([id, label]) => <label key={id} className="flex cursor-pointer items-start gap-2 py-2 text-sm">
      <input type="checkbox" checked={events.includes(id)} aria-label={label}
        className="mt-0.5 h-4 w-4 shrink-0 accent-sky-600" onChange={event => {
          change(event.target.checked ? selectedEvents([...events, id]) : events.filter(value => value !== id));
        }} />
      <span>{label}
        {id === 'approval.requested' && <span className={'block ' + note}>When an agent asks you to choose an option in Approvals.</span>}
        {id === 'pcp.upgraded' && <span className={'block ' + note}>When the PCP server starts a newer version. Restarting the same version stays quiet.</span>}
        {id === 'plugin.outdated' && <span className={'block ' + note}>When a connected device reports an older plugin.</span>}
        {id === 'task.updated' && <span className={'block ' + note}>Deadline, importance, stage, description, expected turns or projects.</span>}
      </span>
    </label>)}
  </fieldset>;
}
