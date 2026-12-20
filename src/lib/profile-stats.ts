import { and, eq, ne, sql } from 'drizzle-orm';
import { db } from './db';
import { sessions } from './schema';
import { visibleSessionsFilter } from './session-access';
import type { UiActor } from './ui-auth';

export type ProfileStats = {
  registered_at: string;
  last_login_at: string | null;
  sessions: number;
  archived: number;
  messages: number;
  tasks: number;
  completed_tasks: number;
  projects: number;
  archived_projects: number;
  devices: number;
  storage_bytes: number;
  storage: {
    messages: number;
    summaries: number;
    attachments: number;
    descriptions: number;
    task_files: number;
  };
};

/** One snapshot of owned content. Aggregate each source separately so a
 * message with multiple attachments or a task with several revisions does
 * not multiply its text. Return only totals, never the underlying records. */
export async function profileStats(actor: Extract<UiActor, {kind: 'user'}>): Promise<ProfileStats | null> {
  const owner = actor.userId;
  const personal = and(visibleSessionsFilter(actor), eq(sessions.ownerUserId, owner), ne(sessions.sessionClass, 'group'));
  const [row] = await db.execute<Omit<ProfileStats, 'storage_bytes'>>(sql`
    WITH personal AS (
      SELECT id, archived FROM sessions WHERE ${personal}
    ), owned_tasks AS (
      SELECT id, completed, octet_length(description) AS bytes FROM tasks WHERE owner_user_id=${owner}
    )
    SELECT u.created_at AS registered_at, u.last_login_at, s.sessions, s.archived, m.messages,
      t.tasks, t.completed_tasks, p.projects, p.archived_projects, d.devices,
      json_build_object('messages', m.bytes, 'summaries', c.bytes, 'attachments', a.bytes,
        'descriptions', t.bytes, 'task_files', f.bytes) AS storage
    FROM users u
    CROSS JOIN (
      SELECT count(*)::int AS sessions, count(*) FILTER (WHERE archived)::int AS archived FROM personal
    ) s
    CROSS JOIN (
      SELECT count(*)::int AS messages, coalesce(sum(octet_length(m.content)), 0) AS bytes
      FROM messages m JOIN personal ON personal.id=m.session_id
    ) m
    CROSS JOIN (
      SELECT coalesce(sum(octet_length(c.summary)), 0) AS bytes
      FROM compactions c JOIN personal ON personal.id=c.session_id
    ) c
    CROSS JOIN (
      SELECT coalesce(sum(a.size_bytes), 0) AS bytes
      FROM attachments a JOIN personal ON personal.id=a.session_id
      JOIN messages m ON m.id=a.message_id AND m.session_id=a.session_id
    ) a
    CROSS JOIN (
      SELECT count(*)::int AS tasks, count(*) FILTER (WHERE completed)::int AS completed_tasks,
        coalesce(sum(bytes), 0) AS bytes FROM owned_tasks
    ) t
    CROSS JOIN (
      -- Core stores revision metadata even without the optional Artifacts UI.
      -- A file and its task must both still belong to this account. The
      -- revision ledger already includes each file's current version.
      SELECT coalesce(sum(v.size_bytes), 0) AS bytes
      FROM owned_tasks t JOIN task_assets a ON a.task_id=t.id AND a.owner_user_id=${owner}
      JOIN task_asset_versions v ON v.asset_id=a.id
    ) f
    CROSS JOIN (
      SELECT count(*)::int AS projects, count(*) FILTER (WHERE archived)::int AS archived_projects
      FROM projects WHERE owner_user_id=${owner}
    ) p
    CROSS JOIN (
      SELECT count(DISTINCT device_id)::int AS devices FROM plugin_instances
      WHERE owner_user_id=${owner} AND NOT revoked AND credential_expires_at > now()
        AND purpose='upload' AND scope_session_id IS NULL AND client_type IN ('plugin', 'helper')
    ) d
    WHERE u.id=${owner}
  `);
  if (!row) return null;
  return {
    ...row,
    registered_at: new Date(row.registered_at).toISOString(),
    last_login_at: row.last_login_at ? new Date(row.last_login_at).toISOString() : null,
    storage_bytes: Object.values(row.storage).reduce((sum, bytes) => sum + bytes, 0),
  };
}
