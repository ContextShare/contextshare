export const notificationEvents = [
  ['session.connection_lost', 'Session connection lost'],
  ['session.completed', 'Session completed a turn'],
  ['task.created', 'Task created'],
  ['task.renamed', 'Task renamed'],
  ['task.updated', 'Task details updated'],
  ['task.moved', 'Task moved'],
  ['approval.requested', 'Decision requested'],
  ['plugin.outdated', 'Plugin update available'],
  ['pcp.upgraded', 'PCP upgraded'],
] as const;

export type NotificationEvent = (typeof notificationEvents)[number][0];
export type NotificationSettings = { configured: boolean; subscriptions: NotificationEvent[] };

export type BarkDevice = { id: string; nickname: string; subscriptions: NotificationEvent[] };

export type NotificationsProviders = {
  web: { subscriptions: NotificationEvent[] };
  bark: { devices: BarkDevice[] };
  smtp: {
    configured: boolean;
    account_email_available: boolean;
    verified: boolean;
    enabled: boolean;
    host: string | null;
    port: 465 | 587 | null;
    tls: 'implicit' | 'starttls' | null;
    subscriptions: NotificationEvent[];
  };
  smtp_hosts: string[];
};

export type NotificationInboxItem = {
  id: string;
  kind: NotificationEvent;
  title: string;
  body: string;
  href: string | null;
  created_at: string;
  read_at: string | null;
};
export type NotificationInbox = {items: NotificationInboxItem[]; unread: number; next_cursor: string | null};

export type NotificationDeliveryStatus = 'queued' | 'sent' | 'failed' | 'retrying' | 'skipped';
export type NotificationHistoryRow = {
  id: string;
  provider: 'smtp' | 'bark';
  kind: string;
  event_id: string;
  event_at: string;
  device_id: string;
  device_nickname: string;
  object_id: string;
  status: NotificationDeliveryStatus;
  title: string;
  body: string;
  detail: string | null;
  attempt: number;
  created_at: string;
};

export type NotificationHistoryGroup = {
  event_id: string;
  event_at: string;
  attempts: NotificationHistoryRow[];
};
