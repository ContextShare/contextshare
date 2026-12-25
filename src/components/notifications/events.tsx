import { notificationEvents, type NotificationEvent } from '@/lib/notification-types';
import { approvalInstalled } from '@features/approval/metadata';
import { selectedEvents } from './model';

// Leave subscriptions to temporarily unavailable components intact on save.
const visible = notificationEvents.filter(([id]) => approvalInstalled || id !== 'approval.requested');
const choices = [
  ...visible.filter(([id]) => id.startsWith('task.')),
  ...visible.filter(([id]) => !id.startsWith('task.')),
];

export function EventChoices({ events, change, disabled }: {
  events: NotificationEvent[];
  change: (value: NotificationEvent[]) => void;
  disabled?: boolean;
}) {
  return <fieldset className="min-w-0" disabled={disabled}>
    <legend className="sr-only">Subscribed events</legend>
    <div className="columns-[3_12rem] gap-x-3">
      {choices.map(([id, label]) => <label key={id} className="flex min-h-9 cursor-pointer break-inside-avoid items-center gap-2 py-1 text-sm">
        <input type="checkbox" checked={events.includes(id)} className="h-4 w-4 shrink-0 accent-sky-600"
          onChange={event => change(event.target.checked ? selectedEvents([...events, id]) : events.filter(value => value !== id))} />
        {label}
      </label>)}
    </div>
  </fieldset>;
}
