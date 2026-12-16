import { sql } from 'drizzle-orm';
import { LEASE_MS } from '../presence';
import { visibleSessionsFilter } from '../session-access';
import type { LifecycleTx } from '../session-writer-lock';
import type { UiActor } from '../ui-auth';
import type { Evidence, Verdict } from './model';

export type Owner = Extract<UiActor, {kind: 'user'}>;
type Snapshot = Evidence & { latest: Verdict | null; display_hash: string | null };
const selected = (ids: string[]) => sql.join(ids.map(id => sql`${id}`), sql`,`);

// A recording is personal even when the current account can also administer
// the server or see principal-linked sessions. The board task must still be
// owned by the same person. A detached personal recording has no task flag.
export function eligible(actor: Owner, ids: string[]) {
  return sql`sessions.id IN (${selected(ids)}) AND sessions.owner_user_id=${actor.userId}
    AND NOT sessions.archived AND sessions.class<>'group' AND sessions.mode<>'locked'
    AND (${visibleSessionsFilter(actor) ?? sql`true`})
    AND (sessions.task_id IS NULL OR EXISTS (
      SELECT FROM tasks owned WHERE owned.id=sessions.task_id AND owned.owner_user_id=sessions.owner_user_id))`;
}

// Rebuild syncSnapshotHash's exact JSON property order inside PostgreSQL.
// Neither message bodies nor raw hashes leave the health service. Aggregate
// one eligible session at a time and skip hashing absent or failed receipts.
const transcript = sql`
  SELECT encode(sha256(convert_to('[' || string_agg(
    '{"role":' || to_json(m.role)::text || ',"content":' || to_json(m.content)::text ||
    ',"ordinal":' || m.ordinal::text || '}', ',' ORDER BY m.ordinal) || ']', 'UTF8')), 'hex') AS digest
  FROM messages m WHERE m.session_id=s.id AND receipt.state='synced' AND receipt.confirmed_at IS NOT NULL
    AND receipt.snapshot_hash IS NOT NULL AND receipt.cursor=tail.ordinal`;

// A replayable notification has no message key. Require an actual message
// event for the latest recorded message and a matching, still-anchored round.
// A newer round or a tool after the message cannot certify a final answer.
const measured = sql`
  SELECT r.state, NOT EXISTS (
    SELECT FROM session_stats later WHERE later.session_id=s.id AND later.kind='tool'
      AND later.round_key=r.event_key AND later.sequence>f.sequence) AS final
  FROM session_stats f JOIN session_stats r ON r.session_id=f.session_id
    AND r.event_key=f.round_key AND r.kind='round' AND r.round_key=r.event_key
    AND r.sequence<=f.sequence AND r.state IN ('complete','cancelled')
  JOIN messages anchor ON anchor.id=r.message_id AND anchor.session_id=s.id
  WHERE f.session_id=s.id AND f.message_id=tail.id AND f.kind='message' AND f.state='complete'
    AND (tail.external_message_id=f.message_key OR (tail.external_message_id IS NULL AND EXISTS (
      SELECT FROM message_sync_keys k WHERE k.session_id=s.id AND k.message_id=tail.id AND k.external_id=f.message_key)))
    AND (anchor.external_message_id=r.message_key OR (anchor.external_message_id IS NULL AND EXISTS (
      SELECT FROM message_sync_keys k WHERE k.session_id=s.id AND k.message_id=anchor.id AND k.external_id=r.message_key)))
    AND NOT EXISTS (SELECT FROM session_stats later WHERE later.session_id=s.id AND later.kind='round'
      AND later.event_key<>r.event_key AND later.sequence>=r.sequence)`;

// Include irreversible task version counts, even after a task returns to
// its previous owner, completion state or parent. A nearer context policy
// limits the material ancestry. ID and timestamp data stay server-side.
const lineage = sql`
  WITH RECURSIVE path AS (
    SELECT t.id,t.parent_id,t.completed,1 AS depth,p.task_id IS NOT NULL AS boundary,p.revision,p.updated_at
      FROM tasks t LEFT JOIN task_context_policies p ON p.task_id=t.id
      WHERE t.id=s.task_id AND t.owner_user_id=s.owner_user_id
    UNION ALL
    SELECT t.id,t.parent_id,t.completed,a.depth+1,p.task_id IS NOT NULL,p.revision,p.updated_at
      FROM path a JOIN tasks t ON t.id=a.parent_id LEFT JOIN task_context_policies p ON p.task_id=t.id
      WHERE NOT a.boundary AND a.depth<=32 AND t.owner_user_id=s.owner_user_id
  )
  SELECT bool_or(p.completed) FILTER (WHERE p.depth=1) AS completed, max(p.depth) AS depth,
    max(greatest(v.modified,b.published_at,p.updated_at)) AS changed_at,
    max(greatest(v.edited,b.published_at,p.updated_at)) AS instructions_at,
    jsonb_agg(jsonb_build_array(p.id,p.completed,v.n,p.revision,b.revision) ORDER BY p.depth) AS parts
  FROM path p
  LEFT JOIN LATERAL (
    SELECT count(*) AS n,max(created_at) AS modified,
      max(created_at) FILTER (WHERE action<>'task.created') AS edited FROM task_versions
    WHERE task_id=p.id AND (action='task.created' OR action LIKE 'task.resource%' OR action LIKE 'task.project%'
      OR changed_fields_json ?| ARRAY['owner_user_id','parent_id','title','description','completed','completed_at','expected_turns','due_at'])
  ) v ON true
  LEFT JOIN LATERAL (SELECT revision,published_at FROM task_published_briefs
    WHERE task_id=p.id AND publisher=s.owner_user_id ORDER BY revision DESC LIMIT 1) b ON true`;

export async function snapshots(tx: LifecycleTx, actor: Owner, ids: string[], stats: boolean) {
  return tx.execute<Snapshot>(sql`
    WITH owned AS MATERIALIZED (
      SELECT sessions.id,sessions.task_id,sessions.owner_user_id,sessions.project_id,
        sessions.external_key,sessions.device_id,sessions.agent_name
      FROM sessions WHERE ${eligible(actor, ids)}
    )
    SELECT s.id AS session_id,s.task_id,t.completed AS task_completed,verified.ok AS verified,actual.digest AS display_hash,
      encode(sha256(convert_to(jsonb_build_array('session-health-v1',s.owner_user_id,s.id,s.task_id,s.project_id,
        s.external_key,s.device_id,s.agent_name,tail.id,actual.digest,coalesce(epoch.generation,0),t.parts)::text,
        'UTF8')),'hex') AS evidence_hash,
      coalesce(p.working,false) AS working,
      coalesce((p.reported AND NOT p.fresh) OR (receipt.state<>'never' AND NOT verified.ok),false) AS stale,
      turn.state AS turn,
      CASE WHEN verified.ok AND turn.state='complete' AND turn.final AND tail.role='assistant'
        AND tail.created_at>=coalesce(greatest(t.changed_at,epoch.changed_at),'-infinity'::timestamptz)
        -- Initial import can create the task after the native reply. A
        -- provider time can disqualify an older reply after later edits,
        -- but can never override the server's own evidence cutoff.
        AND (tail.provider_timestamp IS NULL OR
          tail.provider_timestamp>=coalesce(greatest(t.instructions_at,epoch.changed_at),'-infinity'::timestamptz))
        AND position('[PCP-OUTCOME' in right(tail.content,64))>0 THEN tail.content END AS marker,
      prior.latest
    FROM owned s
    LEFT JOIN sync_receipts receipt ON receipt.session_id=s.id
    LEFT JOIN session_health_revisions epoch ON epoch.session_id=s.id
    LEFT JOIN LATERAL (SELECT id,ordinal,role,content,external_message_id,created_at,provider_timestamp FROM messages
      WHERE session_id=s.id ORDER BY ordinal DESC,id DESC LIMIT 1) tail ON true
    LEFT JOIN LATERAL (${transcript}) actual ON true
    LEFT JOIN LATERAL (${lineage}) t ON true
    LEFT JOIN LATERAL (${stats ? measured : sql`SELECT NULL::text AS state,false AS final`}) turn ON true
    LEFT JOIN LATERAL (
      SELECT count(*)>0 AS reported, bool_or(fresh) AS fresh, bool_or(fresh AND activity='working') AS working,
        bool_or(fresh AND state='unsynced') AS unsynced
      FROM (SELECT state,activity,seen_at>statement_timestamp()-${LEASE_MS}::int*interval '1 millisecond' AS fresh
        FROM session_presence WHERE session_id=s.id AND state<>'closed') reports
    ) p ON true
    CROSS JOIN LATERAL (SELECT coalesce(
      actual.digest=receipt.snapshot_hash AND receipt.source_key=coalesce(s.external_key,s.id)
      AND (s.agent_name IS NULL OR s.agent_name=receipt.provider)
      AND (s.device_id IS NULL OR s.device_id=receipt.device_id)
      AND (s.task_id IS NULL OR t.depth BETWEEN 1 AND 32) AND NOT coalesce(p.unsynced,false),false) AS ok
    ) verified
    LEFT JOIN LATERAL (
      SELECT jsonb_build_object('id',id::text,'outcome',outcome,'decided_at',decided_at,'evidence_hash',evidence_hash) AS latest
      FROM session_outcomes WHERE session_id=s.id AND owner_id=s.owner_user_id ORDER BY id DESC LIMIT 1
    ) prior ON true
    ORDER BY s.id`);
}
