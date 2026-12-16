import { sql } from 'drizzle-orm';
import { db } from '../db';
import { componentAvailable } from '../component-settings';
import { visibleSessionsFilter } from '../session-access';
import type { LifecycleTx } from '../session-writer-lock';
import type { UiActor } from '../ui-auth';
import { approvalComponent } from './component';
import { inboxPredicate, ownedQuestions } from './store';

export type DecisionWait = {start_ms: number; end_ms: number};

export async function decisionWaits(actor: UiActor, cookieHash: string, sessionId: string) {
  return (await decisionWaitsBySession(actor, cookieHash, [sessionId])).get(sessionId) ?? [];
}

/**
 * Only the owner can see a board wait. A reader of the transcript may be a
 * linked identity or an administrator. Neither grants access to decisions.
 * Recheck the live cookie, settings, grant and binding in the projection.
 * A completed writer run is normal history and need not still hold a lease.
 */
export async function decisionWaitsBySession(actor: UiActor, cookieHash: string,
  sessionIds: readonly string[], tx?: LifecycleTx): Promise<Map<string, DecisionWait[]>> {
  const result = new Map<string, DecisionWait[]>();
  if (actor.kind !== 'user' || !cookieHash || !approvalComponent().enabled || !componentAvailable('contextstats')) return result;
  const ids = [...new Set(sessionIds)];
  if (!ids.length || ids.length > 200) return result;

  // History alternates create/clarify, revise/clarify, ... until a terminal
  // decision. Look only at adjacent entries in the same revision (max 32).
  // A clarification ends the wait immediately, even if the device never
  // revises. A local-only create has no closing event and never waited.
  const rows = await (tx ?? db).execute<{
    session_id: string; opened: string; closed: string | null; expired: boolean; deadline: string;
  }>(sql`
    SELECT q.session_id, h.first_event->>'at' AS opened, h.next_event->>'at' AS closed,
      h.next_event IS NULL AS expired, floor(extract(epoch FROM q.expires_at) * 1000)::text AS deadline
    ${ownedQuestions()}
    JOIN web_sessions w ON w.user_id=q.owner_id AND w.id_hash=${cookieHash} AND w.expires_at>clock_timestamp()
    JOIN plugin_instances i ON i.id=q.instance_id AND NOT i.revoked AND i.credential_expires_at>clock_timestamp()
      AND i.owner_user_id=q.owner_id AND i.device_id=q.device_id AND i.purpose='upload'
      AND i.scope_session_id IS NULL AND i.client_type IN ('plugin','helper')
      AND i.desired_config->>'sync_enabled'='true'
    JOIN connection_sessions c ON c.instance_id=i.id AND c.session_id=q.session_id AND c.purpose='upload'
      AND c.local_key=sessions.external_key AND c.created_at=q.grant_created_at AND c.expires_at IS NULL
    CROSS JOIN LATERAL generate_series(1, q.revision) AS rev(n)
    CROSS JOIN LATERAL (SELECT q.history->(2*rev.n-2) AS first_event,
      q.history->(2*rev.n-1) AS next_event, q.history->(2*rev.n-3) AS prior_event) AS h
    WHERE q.owner_id=${actor.userId} AND q.session_id IN (${sql.join(ids.map(id => sql`${id}`), sql`,`)})
      AND (${visibleSessionsFilter(actor) ?? sql`true`}) AND ${inboxPredicate(actor.userId)}
      AND u.component_preferences->'contextapproval' IS DISTINCT FROM 'false'::jsonb
      AND u.component_preferences->'contextstats' IS DISTINCT FROM 'false'::jsonb
      AND jsonb_typeof(q.history)='array' AND h.first_event->'revision'=to_jsonb(rev.n)
      AND ((rev.n=1 AND h.first_event->>'action'='create')
        OR (rev.n>1 AND h.first_event->>'action'='revise'
          AND h.prior_event->>'action'='clarify' AND h.prior_event->'revision'=to_jsonb(rev.n-1)))
      AND ((h.next_event->'revision'=to_jsonb(rev.n)
          AND h.next_event->>'action' IN ('clarify','answer','bulk_answer','local','cancel','cancelled'))
        OR (h.next_event IS NULL AND rev.n=q.revision AND q.state='open' AND q.expires_at<=clock_timestamp()))
    ORDER BY q.updated_at DESC, q.id, rev.n LIMIT 50000`);

  for (const row of rows) {
    const start_ms = Date.parse(row.opened);
    const deadline = Number(row.deadline);
    const end_ms = row.expired ? deadline : Math.min(deadline, Date.parse(row.closed ?? ''));
    if (Number.isSafeInteger(start_ms) && Number.isSafeInteger(end_ms) &&
        start_ms >= 946684800000 && end_ms <= 4102444800000 && start_ms <= end_ms) {
      const waits = result.get(row.session_id) ?? [];
      waits.push({start_ms, end_ms});
      result.set(row.session_id, waits);
    }
  }
  for (const waits of result.values()) waits.sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms);
  return result;
}
