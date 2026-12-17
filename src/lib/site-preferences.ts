import { DEFAULT_COLORS } from './site-colors';

export const DEFAULT_CUTOFF_SECONDS = 30;
export const DEFAULT_REFRESH_SECONDS = 5;
export const intervals = {
  cutoffSeconds: { label: 'Inactivity cutoff', min: 20, max: 300, initial: DEFAULT_CUTOFF_SECONDS,
    help: 'After this long without a working heartbeat, a session and its task stop showing as live. This never closes a session.' },
  refreshSeconds: { label: 'Live session refresh', min: 2, max: 10, initial: DEFAULT_REFRESH_SECONDS,
    help: 'How often an open board checks for new sessions and activity. Short intervals use more bandwidth.' },
  approvalsSeconds: { label: 'Approval inbox', min: 5, max: 120, initial: 8,
    help: 'How often a visible approval board checks for requests and decisions.' },
  bellSeconds: { label: 'Notification bell', min: 15, max: 600, initial: 60,
    help: 'How often to refresh unread notifications. Email and push delivery run independently.' },
  connectionsSeconds: { label: 'Connections', min: 5, max: 120, initial: 15,
    help: 'How often the Connections panel checks for plugin updates and pairing requests.' },
};
export type IntervalKey = keyof typeof intervals;
export const intervalKeys = Object.keys(intervals) as IntervalKey[];
export const defaults = {
  ...DEFAULT_COLORS, revision: 0,
  ...Object.fromEntries(intervalKeys.map(k => [k, intervals[k].initial])) as Record<IntervalKey, number>,
};
export type SiteSettings = typeof defaults;
