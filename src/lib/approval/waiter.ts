import { isDeepStrictEqual } from 'node:util';
import { sql } from 'drizzle-orm';
import { resolveBinding } from '../session-binding';
import { accountDevice, type Connection } from '../plugin-auth';
import { pluginConfigSchema } from '../plugin-contract';
import { verifySessionWriterLock } from '../session-writer-lock';
import { ApprovalError } from './component';
import { digest, item, rows, save, type Tx } from './store';
import type { PluginRequest } from './contract';

const denied = () => new ApprovalError('NOT_BOUND_TO_WAITER', 403);

async function checkWriter(tx: Tx, instance: Connection, b: PluginRequest) {
  if (!accountDevice(instance) || !pluginConfigSchema.parse(instance.desiredConfig).sync_enabled) throw denied();
  const {session} = await resolveBinding(tx, instance, 'codex', b.native_id, false);
  if (!session || session.id !== b.session_id || session.taskId !== b.task_id ||
    session.archived || session.mode === 'locked' || session.sessionClass === 'group') throw denied();
  await verifySessionWriterLock(tx, session.id, b.run_id, 'plugin:' + instance.id);
  const [task] = await tx.execute(sql`SELECT id FROM tasks WHERE id=${b.task_id}
    AND owner_user_id=${instance.ownerUserId} FOR SHARE`);
  if (!task) throw denied();
  return session;
}

export async function waiter(tx: Tx, instance: Connection, b: PluginRequest, enabled: boolean) {
  const session = await checkWriter(tx, instance, b);
  const owner = instance.ownerUserId;
  const actor = 'plugin:' + instance.id;
  let created = false;
  // Opt-out stops new remote waits. Existing verified answers and lost
  // create/revise replies still need the normal, exact-bound recovery path.
  if (enabled && b.action === 'create') {
    const waits = b.capabilities.includes('decision.wait.v1');
    const clarifies = waits && b.capabilities.includes('decision.clarify.v1');
    const [clock] = await tx.execute<{valid:boolean}>(sql`SELECT ${b.expires_at}::timestamptz
      BETWEEN clock_timestamp() AND clock_timestamp()+interval '24 hours' AS valid`);
    if (!clock.valid) throw new ApprovalError('INVALID_EXPIRY', 400);
    const [added] = await tx.execute(sql`
      INSERT INTO approval_questions (id,owner_id,session_id,task_id,project_id,instance_id,device_id,agent,
        native_id,run_id,grant_created_at,state,can_clarify,request_hash,question,history,expires_at)
      SELECT ${b.id},${owner},${session.id},${b.task_id},${session.projectId},${instance.id},${instance.deviceId},
        'codex',${session.externalKey!.split(':')[2]},${b.run_id},c.created_at,${waits ? 'open' : 'local'},
        ${clarifies},${digest(b)},${JSON.stringify(b.question)}::jsonb,
        jsonb_build_array(jsonb_build_object('revision',1,'action','create','at',clock_timestamp(),
          'actor',${actor}::text,'question',${JSON.stringify(b.question)}::jsonb,'text',NULL)),${b.expires_at}
      FROM connection_sessions c WHERE c.instance_id=${instance.id} AND c.session_id=${session.id}
        AND c.purpose='upload' AND c.local_key=${session.externalKey} AND c.expires_at IS NULL
      ON CONFLICT DO NOTHING RETURNING id`);
    created = Boolean(added);
  }

  const [row] = await rows(tx, owner, sql`q.id=${b.id} AND q.session_id=${session.id} AND q.task_id=${b.task_id}
    AND q.run_id=${b.run_id} AND q.instance_id=${instance.id} AND lower(q.native_id)=${b.native_id}`, undefined, true);
  if (!row && !enabled && b.action === 'create') throw new ApprovalError('LOCAL_ACTION_REQUIRED', 503);
  if (!row || !row.authorized || !row.online) throw denied();
  if (row.expired) throw new ApprovalError('WAIT_EXPIRED');
  // The settings transaction moves pending rows to local. Fail closed if a
  // preference was changed by another mechanism without updating the row.
  if (!enabled && (row.state === 'open' || row.state === 'clarification'))
    throw new ApprovalError('LOCAL_ACTION_REQUIRED', 503);
  if (b.action === 'create') {
    if (row.request_hash !== digest(b) || row.revision !== 1) throw new ApprovalError('REQUEST_ID_REUSED');
    if (created && row.state === 'open') {
      // An existing core subscription fans out one event to eligible devices.
      await tx.execute(sql`WITH event AS MATERIALIZED (SELECT nextval('notification_event_id_seq') AS id)
        INSERT INTO notification_deliveries(user_id,device_id,device_nickname,event_id,kind,object_id,fields)
        SELECT n.user_id,n.id,n.nickname,event.id,'approval.requested',${b.id},ARRAY[]::text[]
        FROM notification_settings n CROSS JOIN event WHERE n.user_id=${owner}
          AND 'approval.requested'=ANY(n.subscriptions)`);
    }
    return item(row);
  }
  if (b.revision !== row.revision) {
    const last = row.history.find(e => e.action === 'revise' && e.revision === row.revision);
    if (b.action === 'revise' && row.revision === b.revision + 1 && last?.text === b.response &&
        isDeepStrictEqual(row.question, b.question)) return item(row);
    throw new ApprovalError('STALE_REVISION');
  }
  if (b.action === 'poll') return item(row);
  if (b.action === 'cancel') {
    if (row.state === 'cancelled') return item(row);
    if (!['open','clarification'].includes(row.state)) throw new ApprovalError('ALREADY_HANDLED');
    row.state = 'cancelled';
    return save(tx, row, actor, 'cancel');
  }
  if (b.action === 'revise') {
    if (!enabled) throw new ApprovalError('LOCAL_ACTION_REQUIRED', 503);
    if (row.state !== 'clarification' || !row.can_clarify || row.revision >= 32)
      throw new ApprovalError('REVISION_NOT_REQUESTED');
    row.revision++;
    row.clarification = null;
    row.question = b.question;
    row.state = 'open';
    return save(tx, row, actor, 'revise', b.response);
  }
  if (!row.decision || row.decision.id !== b.decision_id) throw new ApprovalError('DECISION_MISMATCH');
  if (b.action === 'consume') {
    if (row.state === 'claimed') return item(row);
    if (row.state !== 'answered') throw new ApprovalError('DECISION_NOT_AVAILABLE');
    row.state = 'claimed';
  } else {
    if (row.state === 'consumed') return item(row);
    if (row.state !== 'claimed') throw new ApprovalError('CLAIM_REQUIRED');
    row.state = 'consumed';
  }
  return save(tx, row, actor, b.action, b.decision_id);
}
