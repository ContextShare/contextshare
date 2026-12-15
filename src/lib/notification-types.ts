export const notificationEvents = [
  ['session.connection_lost', 'Session connection lost'],
  ['session.completed', 'Session completed a turn'],
  ['task.created', 'Task created'],
  ['task.renamed', 'Task renamed'],
  ['task.updated', 'Task details updated'],
  ['task.moved', 'Task moved'],
  ['approval.requested', 'Decision requested'],
  ['plugin.outdated', 'Plugin update available'],
] as const;

export type NotificationEvent = (typeof notificationEvents)[number][0];
export type NotificationSettings = { configured: boolean; subscriptions: NotificationEvent[] };

export type BarkDevice = { id: string; nickname: string; subscriptions: NotificationEvent[] };

export type NotificationDeliveryStatus = 'sent' | 'failed' | 'retrying' | 'skipped';
export type NotificationHistoryRow = {
  id: string;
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
