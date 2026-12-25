import { sql } from 'drizzle-orm';
import { visibleApproval } from '@features/approval/server';
import { redactSecrets } from '../ingest-export';
import { notificationEvents } from '../notification-types';

export const labels = new Map<string,string>(notificationEvents);

// The caller always scopes n.user_id to the signed-in personal account.
// A former owner, another administrator and a linked identity cannot read
// the original title, reference, or even the unread count of a hidden item.
export function visibleEvent() {
  return sql`CASE
    WHEN n.kind='notification.test' THEN true
    WHEN n.kind='pcp.upgraded' THEN length(n.object_id)<=128 AND
      n.object_id ~ '^[0-9]+[.][0-9]+[.][0-9]+(-[a-zA-Z0-9.-]+)?$'
    WHEN n.kind IN ('task.created','task.renamed','task.updated','task.moved') THEN EXISTS (
      SELECT 1 FROM tasks t WHERE t.id=n.object_id AND t.owner_user_id=n.user_id)
    WHEN n.kind IN ('session.created','session.completed','session.connection_lost') THEN EXISTS (
      SELECT 1 FROM sessions s WHERE s.id=n.object_id AND s.owner_user_id=n.user_id
        AND NOT s.archived AND s.class<>'group')
    WHEN n.kind='plugin.outdated' THEN EXISTS (
      SELECT 1 FROM plugin_instances p WHERE p.id=n.object_id AND p.owner_user_id=n.user_id
        AND NOT p.revoked AND p.client_type<>'manual')
    WHEN n.kind='approval.requested' THEN ${visibleApproval()}
    ELSE false END`;
}

// Resolve titles only for the current owner, without copying source text
// into inbox records or exposing stale values after a transfer.
export function inboxTitle() {
  return sql`CASE WHEN n.kind='pcp.upgraded' THEN n.object_id
    WHEN n.kind LIKE 'task.%' THEN
      (SELECT title FROM tasks WHERE id=n.object_id AND owner_user_id=n.user_id)
    WHEN n.kind LIKE 'session.%' THEN
      (SELECT title FROM sessions WHERE id=n.object_id AND owner_user_id=n.user_id)
    END`;
}

export function localLink(kind:string, id:string) {
  if (kind === 'pcp.upgraded') return '/settings#diagnostics';
  if (kind === 'plugin.outdated') return '/settings#installed-plugins';
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(id)) return null;
  if (kind === 'approval.requested') return '/approvals?id=' + encodeURIComponent(id);
  if (kind.startsWith('task.')) return '/tasks/' + encodeURIComponent(id);
  if (kind.startsWith('session.')) return '/dashboard?session=' + encodeURIComponent(id);
  return null;
}

export function safeText(value:string) {
  return redactSecrets(value).text.replace(/\bpcp[bcis]?_[A-Za-z0-9_-]{16,}/g,'<REDACTED>');
}

export function eventBody(kind:string,title:string|null) {
  if (kind === 'pcp.upgraded') return 'PCP was upgraded to version ' + title + '.';
  if (kind === 'approval.requested') return 'Open this question in Approvals to review its status.';
  if (kind === 'plugin.outdated') return 'Review the plugin version in Settings.';
  return safeText(title ?? '').replace(/[\x00-\x1f]/g,' ').slice(0,140);
}
