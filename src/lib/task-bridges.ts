import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from './db';
import { approvalComponent, ApprovalError } from './approval/component';
import { ownerApproval } from './approval/preference';
import type { LifecycleTx } from './session-writer-lock';
import type { TaskBridge, TaskBridgeList } from './task-bridge-contract';

const task = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/);
const id = z.string().uuid().transform(value => value.toLowerCase());
export const bridgeAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('request'), id, reader_task_id: task, source_task_id: task }).strict(),
  z.object({ action: z.enum(['approve', 'deny', 'revoke']), id, revision: z.number().int().min(1).max(3) }).strict(),
]);
type Action = z.infer<typeof bridgeAction>;
type Pair = Pick<TaskBridge, 'reader_task_id' | 'source_task_id'>;
type Active = {id: string; sourceTaskId: string; revision: number};

const columns = sql`b.id,b.reader_task_id,b.source_task_id,b.state,b.revision`;
const authorized = sql`FROM task_bridges b
  JOIN tasks reader ON reader.id=b.reader_task_id AND reader.owner_user_id=b.owner_id
  JOIN tasks source ON source.id=b.source_task_id AND source.owner_user_id=b.owner_id`;

// The computed endpoints include complete ancestry, nearest policy identity,
// revision and effective device lists. No policy data goes to the browser.
const fingerprint = sql`encode(sha256(convert_to(jsonb_build_array(to_jsonb(r),to_jsonb(s))::text,'UTF8')),'hex')`;
const groupRequired = () => {
  const group = process.env.PCP_OIDC_REQUIRED_GROUP;
  return group ? sql`(u.is_admin OR u.groups_json @> ${JSON.stringify([group])}::text::jsonb)` : sql`true`;
};

const approved = (ownerId: string) => sql`
  FROM task_bridges b
  JOIN users u ON u.id=b.owner_id
  CROSS JOIN LATERAL pcp_bridge_endpoint(b.owner_id,b.reader_task_id) r
  CROSS JOIN LATERAL pcp_bridge_endpoint(b.owner_id,b.source_task_id) s
  WHERE b.owner_id=${ownerId} AND b.state='approved'
    AND ${groupRequired()} AND u.component_preferences->'contextapproval' IS DISTINCT FROM 'false'::jsonb
    AND r.root_id<>s.root_id AND b.boundary_hash=${fingerprint}`;

/** For the owner's diagram only. These edges never confer a device grant. */
export async function approvedTaskBridgePairs(ownerId: string, tx?: LifecycleTx): Promise<Pair[]> {
  if (!ownerId || !approvalComponent().enabled) return [];
  const rows = await (tx ?? db).execute<Pair>(sql`
    SELECT b.reader_task_id,b.source_task_id ${approved(ownerId)}
    ORDER BY b.reader_task_id,b.source_task_id`);
  return Array.from(rows);
}

/** Called for the exact home task on every grant resolution. Never traverse
 * links, inherit another task's bridge, or widen a session-scoped token. */
export async function activeTaskBridges(ownerId: string, readerTaskId: string, instanceId: string): Promise<Active[]> {
  if (!ownerId || !readerTaskId || !instanceId || !approvalComponent().enabled) return [];
  const rows = await db.execute<Active>(sql`
    SELECT b.id,b.source_task_id AS "sourceTaskId",b.revision
    ${approved(ownerId)} AND b.reader_task_id=${readerTaskId}
      AND EXISTS (SELECT 1 FROM plugin_instances p WHERE p.owner_user_id=u.id AND p.id=${instanceId}
        AND p.scope_session_id IS NULL AND p.client_type IN ('plugin','helper') AND p.purpose='upload'
        AND NOT p.revoked AND p.credential_expires_at>clock_timestamp()
        AND p.desired_config @> '{"sync_enabled":true}'::jsonb
        AND (r.allowed IS NULL OR r.allowed ? p.id) AND (s.allowed IS NULL OR s.allowed ? p.id))
    ORDER BY b.id`);
  return Array.from(rows);
}

export async function listTaskBridges(tx: LifecycleTx, owner: string): Promise<TaskBridgeList> {
  const {enabled} = await ownerApproval(owner, tx);
  // Even an administrator sees only their own task IDs and titles here.
  const tasks = await tx.execute<TaskBridgeList['tasks'][number]>(sql`
    SELECT t.id,t.title,p.id AS parent_id FROM tasks t
    LEFT JOIN tasks p ON p.id=t.parent_id AND p.owner_user_id=t.owner_user_id
    WHERE t.owner_user_id=${owner} ORDER BY t.title,t.id`);
  const bridges = await tx.execute<TaskBridge>(sql`
    SELECT ${columns} ${authorized} WHERE b.owner_id=${owner}
    ORDER BY b.updated_at DESC,b.id`);
  return { enabled, tasks: Array.from(tasks), bridges: Array.from(bridges) };
}

const changed = () => new ApprovalError('BRIDGE_CHANGED', 409, 'Reload the task links before deciding.');
const inaccessible = () => new ApprovalError('BRIDGE_NOT_FOUND', 404, 'These tasks are unavailable to your account.');
const publicBridge = ({id, reader_task_id, source_task_id, state, revision}: TaskBridge): TaskBridge =>
  ({id, reader_task_id, source_task_id, state, revision});

async function lockPair(tx: LifecycleTx, owner: string, pair: Pair) {
  const endpoints = sql`FROM pcp_bridge_endpoint(${owner},${pair.reader_task_id}) r
    CROSS JOIN pcp_bridge_endpoint(${owner},${pair.source_task_id}) s`;
  // Lock tasks in ID order before reading policies. Policy creation also
  // requires the task row through its FK. A transfer or move that wins first
  // must not substitute another path while this transaction was waiting.
  const held = await tx.execute<{id: string}>(sql`
    SELECT t.id FROM tasks t WHERE t.owner_user_id=${owner} AND t.id IN
      (SELECT unnest(r.path_ids||s.path_ids) ${endpoints}) ORDER BY t.id FOR UPDATE`);
  if (!held.length) throw inaccessible();
  const ids = sql.join(held.map(row => sql`${row.id}`), sql`,`);
  await tx.execute(sql`SELECT task_id FROM task_context_policies WHERE task_id IN (${ids})
    ORDER BY task_id FOR SHARE`);
  const [scope] = await tx.execute<{boundary_hash: string; distinct_roots: boolean; stable: boolean}>(sql`
    SELECT ${fingerprint} AS boundary_hash,r.root_id<>s.root_id AS distinct_roots,
      (r.path_ids||s.path_ids) <@ ARRAY[${ids}]::text[] AS stable ${endpoints}`);
  if (!scope?.stable) throw changed();
  if (!scope.distinct_roots) throw new ApprovalError('BRIDGE_SAME_ROOT', 409, 'Choose tasks under different roots.');
  return { hash: scope.boundary_hash, ids };
}

export async function updateTaskBridge(tx: LifecycleTx, owner: string, action: Action): Promise<TaskBridge> {
  // The route serializes commands per owner before rechecking the browser.
  // A failed request never consumes the caller's idempotency key.
  if (action.action !== 'revoke' && !(await ownerApproval(owner, tx)).enabled) {
    throw new ApprovalError('APPROVAL_DISABLED', 403, 'Enable Approvals to request or decide a task link.');
  }
  const [prior] = await tx.execute<TaskBridge & { boundary_hash: string }>(sql`
    SELECT ${columns},b.boundary_hash ${authorized}
    WHERE b.id=${action.id} AND b.owner_id=${owner}`);
  if (action.action === 'request') {
    if (prior) {
      if (prior.reader_task_id!==action.reader_task_id || prior.source_task_id!==action.source_task_id) throw changed();
      return publicBridge(prior);
    }
    const {hash, ids} = await lockPair(tx, owner, action);
    const [created] = await tx.execute<TaskBridge>(sql`
      INSERT INTO task_bridges AS b(owner_id,id,reader_task_id,source_task_id,boundary_hash,lineage)
        VALUES (${owner},${action.id},${action.reader_task_id},${action.source_task_id},${hash},ARRAY[${ids}]::text[])
      ON CONFLICT DO NOTHING RETURNING ${columns}`);
    if (!created) throw changed();
    return created;
  }
  if (!prior) throw inaccessible();
  const next = { approve:'approved', deny:'denied', revoke:'revoked' } as const;
  const state = next[action.action];
  if (prior.state===state && prior.revision===action.revision+1) {
    return publicBridge(prior);
  }
  if (prior.revision!==action.revision ||
      (prior.state!=='pending' && !(action.action==='revoke' && prior.state==='approved'))) throw changed();
  if (action.action==='approve' && (await lockPair(tx, owner, prior)).hash!==prior.boundary_hash) throw changed();
  const [result] = await tx.execute<TaskBridge>(sql`
    UPDATE task_bridges AS b SET state=${state},revision=revision+1,updated_at=clock_timestamp()
      WHERE b.owner_id=${owner} AND b.id=${action.id} AND b.revision=${action.revision} AND b.state=${prior.state}
      RETURNING ${columns}`);
  if (!result) throw changed();
  return result;
}
