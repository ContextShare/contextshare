import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from './db';
import { events, pluginInstances, sessions, tasks } from './schema';
import { accountDevice, type Connection } from './plugin-auth';
import { pluginConfigSchema } from './plugin-contract';
import { LifecycleError, type LifecycleTx } from './session-writer-lock';

export const launchTicket = z.string().regex(/^[a-f0-9]{64}$/);
const digest = (ticket: string) => createHash('sha256').update(ticket).digest('hex');
const denied = () => new LifecycleError('LAUNCH_NOT_AVAILABLE', 403);

// Direct assignments only. A child agent does not occupy the coordinator's slot.
export const assignedAgent = sql`NOT ${sessions.archived} AND (nullif(trim(${sessions.agentName}), '') IS NOT NULL
  OR ${sessions.externalKey} ~ '^[^:]+:(codex|opencode|claude):')`;

async function availableTask(tx: LifecycleTx, owner: string, id: string) {
  const [task] = await tx.select().from(tasks).where(and(eq(tasks.id,id),eq(tasks.ownerUserId,owner))).for('update');
  if (!task) throw denied();
  if (task.completed) throw new LifecycleError('TASK_ARCHIVED');
  const [agent] = await tx.select({id:sessions.id}).from(sessions).where(and(eq(sessions.taskId,id),assignedAgent)).limit(1);
  if (agent) throw new LifecycleError('TASK_ALREADY_ASSIGNED');
  return task;
}

// Only hashes enter the audit ledger. A browser ticket cannot itself write a session.
export function issueLaunch(owner: string, taskId: string, instanceId: string) {
  return db.transaction(async tx => {
    const [instance] = await tx.select().from(pluginInstances).where(and(eq(pluginInstances.id,instanceId),
      eq(pluginInstances.ownerUserId,owner),eq(pluginInstances.revoked,false),gt(pluginInstances.credentialExpiresAt,new Date())));
    if (!instance || !accountDevice(instance) || !pluginConfigSchema.parse(instance.desiredConfig).sync_enabled) throw denied();
    await availableTask(tx,owner,taskId);
    const ticket = randomBytes(32).toString('hex');
    await tx.insert(events).values({id:`evt_launch_${digest(ticket)}`,actor:`human:${owner}`,action:'task.launch_requested',
      detailsJson:{task_id:taskId,instance_id:instanceId}});
    return {ticket};
  });
}

export async function launchTarget(tx: LifecycleTx, instance: Connection, ticket: string, consume: boolean) {
  if (!accountDevice(instance) || !pluginConfigSchema.parse(instance.desiredConfig).sync_enabled) throw denied();
  const key = digest(ticket);
  const [request] = await tx.select().from(events).where(and(eq(events.id,`evt_launch_${key}`),
    eq(events.action,'task.launch_requested'),eq(events.actor,`human:${instance.ownerUserId}`),
    sql`${events.createdAt} > clock_timestamp() - interval '60 seconds'`)).for('update');
  const details = request?.detailsJson as {task_id:string;instance_id:string} | undefined;
  if (details?.instance_id !== instance.id) throw denied();
  const task = await availableTask(tx,instance.ownerUserId,details.task_id);
  const id = `evt_launch_used_${key}`;
  if ((await tx.select({id:events.id}).from(events).where(eq(events.id,id))).length) throw denied();
  if (consume) await tx.insert(events).values({id,actor:`plugin:${instance.id}`,action:'task.launch_bound',detailsJson:details});
  const [project] = await tx.execute<{id:string;canonical_key:string}>(sql`
    SELECT p.id,p.canonical_key FROM projects p JOIN task_projects tp ON tp.project_id=p.id
    WHERE tp.task_id=${task.id} AND tp.is_primary AND NOT p.archived
    AND (p.owner_user_id=${instance.ownerUserId} OR EXISTS(SELECT FROM users WHERE id=${instance.ownerUserId} AND is_admin)
      OR EXISTS(SELECT FROM sessions WHERE project_id=p.id AND owner_user_id=${instance.ownerUserId}))`);
  return {task, project};
}
