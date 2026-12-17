import { createHash } from 'crypto';
import { sql, type SQL } from 'drizzle-orm';
import type { LifecycleTx } from '../session-writer-lock';
import type { UiActor } from '../ui-auth';
import { visibleSessionsFilter } from '../session-access';
import { type ApprovalItem, type HistoryEntry, uncertainty, compareItems } from './contract';
import { ApprovalError } from './component';

export type Tx = LifecycleTx;
export type Row = Omit<ApprovalItem, 'can_local' | 'uncertainty'> & {
  owner_id: string; instance_id: string; request_hash: string;
  authorized: boolean; online: boolean; expired: boolean; now: string;
};
export const digest = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');

// Share the full ownership and binding check between the board and each link.
// Keep it stricter than general session visibility, including for admins.
export function ownedQuestions() {
  const group = process.env.PCP_OIDC_REQUIRED_GROUP;
  return sql`
    FROM approval_questions q
    JOIN sessions ON sessions.id=q.session_id AND sessions.owner_user_id=q.owner_id
      AND sessions.task_id=q.task_id AND sessions.project_id IS NOT DISTINCT FROM q.project_id
      AND sessions.device_id=q.device_id AND sessions.agent_name=q.agent
      AND sessions.external_key=q.device_id || ':' || q.agent || ':' || q.native_id
      AND NOT sessions.archived AND sessions.mode<>'locked' AND sessions.class<>'group'
    JOIN tasks t ON t.id=q.task_id AND t.owner_user_id=q.owner_id
    -- Losing account access hides the whole record, including terminal history.
    -- A revoked device alone should still leave the owner an audit trail.
    JOIN users u ON u.id=q.owner_id
      AND ${group ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::jsonb)` : sql`true`}`;
}

// Check browser membership, session visibility and the latest recorded message
// in one snapshot. Never copy transcript data into a decision or its history.
export async function latestContext(tx: Tx, actor: UiActor, cookieHash: string, id: string) {
  const [row] = await tx.execute<{
    id: string; title: string; session_id: string;
    ordinal: number | null; role: string; content: string; observed_at: string;
  }>(sql`
    SELECT q.id, q.question->>'title' AS title, q.session_id, m.ordinal, m.role, m.content, m.observed_at
    ${ownedQuestions()}
    JOIN web_sessions w ON w.user_id=q.owner_id AND w.id_hash=${cookieHash} AND w.expires_at > clock_timestamp()
    LEFT JOIN LATERAL (
      SELECT ordinal, role, content, observed_at FROM messages
      WHERE session_id=q.session_id ORDER BY ordinal DESC, id DESC LIMIT 1
    ) m ON true
    WHERE q.id=${id} AND q.owner_id=${actor.userId} AND (${visibleSessionsFilter(actor) ?? sql`true`})`);
  if (!row) throw new ApprovalError('CONTEXT_NOT_FOUND', 404);
  const {title, session_id, ordinal, role, content, observed_at} = row;
  return {id: row.id, title, session_id, message: ordinal == null ? null : {
    ordinal, role, content, observed_at: new Date(observed_at).toISOString(),
  }};
}

export async function rows(tx: Tx, owner: string, predicate: SQL, actor?: UiActor, lock = false,
  page?: {limit: number; offset: number}) {
  const visibility = actor ? visibleSessionsFilter(actor) : undefined;
  return tx.execute<Row>(sql`
    SELECT q.*, clock_timestamp() AS now, q.expires_at <= clock_timestamp() AS expired,
      l.expires_at > clock_timestamp() AS online,
      coalesce(i.revoked=false AND i.credential_expires_at > clock_timestamp()
        AND i.owner_user_id=q.owner_id AND i.device_id=q.device_id AND i.purpose='upload'
        AND i.scope_session_id IS NULL AND i.client_type IN ('plugin','helper')
        AND i.desired_config->>'sync_enabled'='true'
        AND c.local_key=sessions.external_key AND c.created_at=q.grant_created_at AND c.expires_at IS NULL
        AND l.owner_key='plugin:' || q.instance_id AND l.run_id=q.run_id
        AND r.run_id IS NOT NULL AND r.ended_at IS NULL, false) AS authorized
    ${ownedQuestions()}
    LEFT JOIN plugin_instances i ON i.id=q.instance_id
    LEFT JOIN connection_sessions c ON c.instance_id=i.id AND c.session_id=q.session_id AND c.purpose='upload'
    LEFT JOIN session_writer_locks l ON l.session_id=q.session_id
    LEFT JOIN session_writer_runs r ON r.session_id=q.session_id AND r.run_id=q.run_id
      AND r.owner_key='plugin:' || q.instance_id
    WHERE q.owner_id=${owner} AND (${predicate}) AND (${visibility ?? sql`true`})
    ${page ? sql`ORDER BY coalesce((q.decision->>'at')::timestamptz,q.updated_at) DESC, q.id
      LIMIT ${page.limit} OFFSET ${page.offset}` : sql``}
    ${lock ? sql`FOR UPDATE OF q FOR SHARE OF u` : sql``}`);
}

// Lock in the same order as the writer. Then use a fresh statement snapshot:
// an answer cannot race a pending rotation, task move, revocation or lease change.
export async function humanRow(tx: Tx, actor: UiActor, id: string) {
  const [key] = await tx.execute<{instance_id: string; session_id: string; task_id: string}>(sql`
    SELECT instance_id,session_id,task_id FROM approval_questions WHERE id=${id} AND owner_id=${actor.userId}`);
  if (!key) return;
  await tx.execute(sql`SELECT id FROM plugin_instances WHERE id=${key.instance_id} FOR SHARE`);
  await tx.execute(sql`SELECT instance_id FROM connection_sessions WHERE instance_id=${key.instance_id}
    AND session_id=${key.session_id} FOR SHARE`);
  await tx.execute(sql`SELECT id FROM sessions WHERE id=${key.session_id} FOR SHARE`);
  await tx.execute(sql`SELECT id FROM tasks WHERE id=${key.task_id} FOR SHARE`);
  await tx.execute(sql`SELECT q.id FROM approval_questions q JOIN users u ON u.id=q.owner_id
    WHERE q.id=${id} AND q.owner_id=${actor.userId} FOR UPDATE OF q FOR SHARE OF u`);
  const [row] = await rows(tx, actor.userId, sql`q.id=${id}`, actor);
  return row;
}

export function item(row: Row): ApprovalItem {
  const { id, revision, session_id, task_id, project_id, device_id, agent, native_id, run_id,
    question, clarification, decision, can_clarify, history } = row;
  const terminal = ['local','cancelled','consumed'].includes(row.state);
  const state = terminal ? row.state : row.expired ? 'expired' : !row.authorized ? 'cancelled'
    : !row.online && !decision ? 'offline' : row.state;
  return {
    id, revision, session_id, task_id, project_id, device_id, agent, native_id, run_id,
    question, clarification, decision, can_clarify: can_clarify && revision < 32, history, state,
    created_at: new Date(row.created_at).toISOString(), updated_at: new Date(row.updated_at).toISOString(),
    expires_at: new Date(row.expires_at).toISOString(), uncertainty: uncertainty(question.options),
    can_local: ['open','clarification','offline'].includes(state),
  };
}

export function inboxPredicate(owner: string) {
  // Cap terminal history, never hide a pending question behind a recent answer.
  return sql`q.id IN (
    (SELECT id FROM approval_questions WHERE owner_id=${owner} AND state NOT IN ('local','cancelled','consumed')
      AND expires_at > clock_timestamp())
    UNION ALL
    (SELECT id FROM approval_questions WHERE owner_id=${owner} AND
      (state IN ('local','cancelled','consumed') OR expires_at <= clock_timestamp())
      ORDER BY coalesce((decision->>'at')::timestamptz,updated_at) DESC, id LIMIT 100)
  )`;
}

export async function inbox(tx: Tx, actor: UiActor, selected?: string) {
  const queue = inboxPredicate(actor.userId);
  const results = await rows(tx, actor.userId, selected ? sql`(${queue}) OR q.id=${selected}` : queue, actor);
  return results.map(item).sort(compareItems);
}

export async function save(tx: Tx, row: Row, actor: string, action: string, text: string | null = null) {
  const entry: HistoryEntry = {
    at: new Date(row.now).toISOString(), revision: row.revision, actor, action, text,
    ...(action === 'revise' ? {question: row.question} : {}),
  };
  const [updated] = await tx.execute<{updated_at: string}>(sql`
    UPDATE approval_questions SET state=${row.state},revision=${row.revision},question=${JSON.stringify(row.question)}::jsonb,
      clarification=${row.clarification},decision=${row.decision ? JSON.stringify(row.decision) : null}::jsonb,
      history=history || ${JSON.stringify([entry])}::jsonb,updated_at=clock_timestamp()
    WHERE id=${row.id} AND expires_at>clock_timestamp() AND
      (${row.state === 'local'} OR EXISTS (SELECT FROM session_writer_locks WHERE session_id=${row.session_id}
        AND run_id=${row.run_id} AND owner_key=${'plugin:' + row.instance_id} AND expires_at>clock_timestamp()))
    RETURNING updated_at`);
  if (!updated) throw new ApprovalError('WAIT_EXPIRED');
  row.history.push(entry);
  row.updated_at = updated.updated_at;
  return item(row);
}
