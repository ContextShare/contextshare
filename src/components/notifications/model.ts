import { notificationEvents, type NotificationDeliveryStatus, type NotificationEvent, type NotificationHistoryRow } from '@/lib/notification-types';
import { approvalInstalled } from '@features/approval/metadata';

// Only link to the PCP views that can resolve a notification. Treat each
// source ID as opaque, including when the server percent-encoded it.
export function sourceLink(href: string | null): { href: string; label: string } | null {
  if (!href || href.length > 2048) return null;
  if (href === '/settings#installed-plugins') return { href, label: 'Open connections' };
  if (href === '/settings#diagnostics') return { href, label: 'Check installed version' };
  const sources = [
    ...(approvalInstalled ? [['/approvals?id=', 'Open approval']] : []),
    ['/dashboard?session=', 'Open session'],
    ['/tasks/', 'Open task'],
  ];
  for (const [prefix, label] of sources) {
    if (!href.startsWith(prefix)) continue;
    try {
      const id = decodeURIComponent(href.slice(prefix.length));
      if (!id || id === '.' || id === '..' || /[\u0000-\u001f\u007f/\\?#&]/.test(id)) return null;
      return { href: prefix + encodeURIComponent(id), label };
    } catch { return null; }
  }
  return null;
}

// A queued upgrade has no delivery body until the worker records an attempt.
// The event's release stays accurate even after the next deployment.
export function upgradeVersion(kind: string, objectId: string): string | null {
  return kind === 'pcp.upgraded' && objectId.length <= 128 &&
    /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(objectId) ? objectId : null;
}

export function deliverySource(kind: string, objectId: string) {
  if (upgradeVersion(kind, objectId)) return sourceLink('/settings#diagnostics');
  if (kind === 'plugin.outdated') return sourceLink('/settings#installed-plugins');
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(objectId)) return null;
  if (kind === 'approval.requested') return sourceLink('/approvals?id=' + objectId);
  if (kind.startsWith('session.')) return sourceLink('/dashboard?session=' + objectId);
  if (kind.startsWith('task.')) return sourceLink('/tasks/' + objectId);
  return null;
}

export function selectedEvents(events: readonly string[]): NotificationEvent[] {
  return notificationEvents.map(([id]) => id).filter(id => events.includes(id));
}

// Group the API's newest-first attempts by subscriber. Count only the latest
// status for each one so a successful retry doesn't also appear as a failure.
export function deliverySummary(attempts: NotificationHistoryRow[]) {
  const channels = new Map<string, NotificationHistoryRow[]>();
  const counts = new Map<NotificationDeliveryStatus, number>();
  for (const attempt of attempts) {
    const previous = channels.get(attempt.device_id);
    if (previous) previous.push(attempt);
    else {
      channels.set(attempt.device_id, [attempt]);
      counts.set(attempt.status, (counts.get(attempt.status) ?? 0) + 1);
    }
  }
  return { channels, counts };
}

export function unreadText(count: number) {
  return count === 1 ? '1 unread notification' : count + ' unread notifications';
}

export const unreadBadge = (count: number) => count > 99 ? '99+' : count > 0 ? String(count) : '';
