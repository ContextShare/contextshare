import { eq, sql } from 'drizzle-orm';
import { createId } from './auth';
import { connectionSessions, sessions, tasks, events } from './schema';
import { agentTaskTitle } from './agent-task-title';
import { uniqueSessionTitle } from './session-store';
import { accountDevice, authorizeConnectionSession, type Connection } from './plugin-auth';
import { LifecycleError, type LifecycleTx, lockSession } from './session-writer-lock';

import { launchParent, type LaunchHints } from './launch-parent';
import { resolveBinding } from './session-binding';
import { resumeParent, recordContinuation } from './session-continuation';
import { assignNewSession } from './project-assignment';
import { bindNewRootRules, resolveTaskGroup } from './task-grouping';
import { LOCAL_DISK, workspaceRootKey } from './workspace-keys';
import { recordSpawn } from './session-spawns';
export type SessionIdentity = LaunchHints & {native_id?: string; session_id?: string; title?: string; summary?: string; resume_from?:string; expected_parent?:string};

const placeholder = (title: string) => /^(?:Codex session|New Session|Codex #[\da-f]{8})(?: \d+)?$/i.test(title);
const generated = (row: {title: string; generatedTitle: string | null}) =>
  row.title === row.generatedTitle || (!row.generatedTitle && (placeholder(row.title) || /^Codex: .+/.test(row.title)));

export async function resolveLifecycleSession(tx: LifecycleTx, instance: Connection, body: SessionIdentity, create = false, ending = false) {
  if (instance.purpose !== 'upload') throw new LifecycleError('UPLOAD_PURPOSE_REQUIRED',403);
  if (!instance.scopeSessionId && !body.native_id) throw new LifecycleError('NATIVE_ID_REQUIRED',400);
  if (body.session_id && body.session_id !== instance.scopeSessionId) throw new LifecycleError('SESSION_OUTSIDE_CONNECTION_SCOPE',403);
  const provider=body.adapter ?? 'codex';
  if (body.native_id && (provider==='opencode')!==body.native_id.startsWith('ses_')) throw new LifecycleError('INVALID_NATIVE_ID',400);
  if (body.parent_native_id && !accountDevice(instance)) throw new LifecycleError('SESSION_OUTSIDE_CONNECTION_SCOPE',403);
  // Serialize graph changes before taking individual writer/session locks.
  const registering = create && accountDevice(instance) && ('action' in body || !!body.parent_native_id);
  if (registering) await tx.execute(sql`SELECT pg_advisory_xact_lock(40,hashtext(${instance.ownerUserId}))`);
  const binding = await resolveBinding(tx,instance,provider,body.native_id,create);
  const key = binding.key;
  let session = binding.session;
  const isNew = !session;
  if (body.resume_from && session) {
    // Prior releases created child tasks. Keep those links retryable in place.
    const [same] = await tx.execute<{parent_id:string}>(sql`SELECT c.parent_id FROM session_continuations c JOIN sessions s ON s.id=c.source_id
      JOIN tasks t ON t.id=${session.taskId} JOIN tasks p ON p.id=c.parent_id
      WHERE c.destination_id=${session.id} AND c.source_id=${body.resume_from} AND c.owner_user_id=${instance.ownerUserId}
      AND p.owner_user_id=c.owner_user_id AND t.owner_user_id=c.owner_user_id AND s.owner_user_id=c.owner_user_id
      AND (t.id=c.parent_id OR t.parent_id=c.parent_id) AND s.task_id=c.parent_id AND NOT s.archived AND s.class<>'group'
      FOR SHARE OF s,t,p`);
    if (!accountDevice(instance) || !same || session.externalKey!==key) throw new LifecycleError('FRESH_SESSION_REQUIRED');
    if (body.expected_parent && body.expected_parent!==same.parent_id) throw new LifecycleError('SOURCE_TASK_CHANGED');
  }
  if (!session && key && create) {
    const source = body.resume_from ? await resumeParent(tx,instance,body.resume_from,body.expected_parent) : undefined;
    const requested = agentTaskTitle(body.title, body.summary) ?? (source && `Continue ${source.title.slice(0,90)}`);
    if (!requested) throw new LifecycleError('TASK_TITLE_REQUIRED', 422);
    const taskId = source?.id ?? createId('tsk'), id = createId('ses');
    const title = await uniqueSessionTitle(tx, requested, { pairedTaskId: taskId });
    const common = {title, generatedTitle:title, externalKey:key, ownerUserId:instance.ownerUserId};
    const parentId=source ? source.parentId : await launchParent(tx,instance,body);
    if (!source) await tx.insert(tasks).values({id:taskId,parentId,...common});
    [session] = await tx.insert(sessions).values({id,taskId,...common,topicId:source?.topicId,
      contextTitle:title,sessionClass:'trusted',agentName:provider,deviceId:instance.deviceId}).returning();
    await tx.insert(connectionSessions).values({instanceId:instance.id,sessionId:id,purpose:'upload',localKey:key});
    if (source && body.resume_from) await recordContinuation(tx,instance,id,body.resume_from,source.id);
    await tx.insert(events).values({id:createId('evt'),sessionId:id,action:'session.created',actor:`plugin:${instance.id}`,detailsJson:{task_id:taskId,parent_id:parentId}});
  }
  if (!session || !await authorizeConnectionSession(instance,session,'upload',tx)) throw new LifecycleError('SESSION_OUTSIDE_CONNECTION_SCOPE',403);
  if (!ending && session.mode === 'locked') throw new LifecycleError('SESSION_READ_ONLY');
  let linkedChildren:string[]=[];
  if (registering && key && session.externalKey === key) {
    if (body.parent_native_id) {
      const [continued] = await tx.execute(sql`SELECT 1 FROM session_continuations WHERE destination_id=${session.id}`);
      if (continued) throw new LifecycleError('SESSION_PARENT_CONFLICT');
    }
    // A continuation may itself have pending children, but is never a spawn.
    const parentKey = body.parent_native_id && `${instance.deviceId}:${provider}:${body.parent_native_id}`;
    linkedChildren=await recordSpawn(tx,instance,session.id,key,parentKey);
  }
  if (isNew && accountDevice(instance)) {
    const assigned = await assignNewSession(tx,instance.ownerUserId,instance.id,session.id,body);
    if (assigned) {
      session = await lockSession(tx,session.id);
      // An import, retry, continuation or pending spawn must never establish
      // a Rules link. A launched child inherits the existing task hierarchy.
      if ('action' in body && body.action==='start' && (body.project_key || body.workspace_keys?.length)
          && !body.resume_from && !body.parent_native_id) {
        await bindNewRootRules(tx,instance,session.id,assigned,body.project_key,body.workspace_keys);
      }
    }
    // Only the fresh, automatically paired task can be grouped. Never
    // reinterpret an unresolved workspace, pending spawn or continuation.
    else if (!body.resume_from && !body.parent_native_id && !body.project_key && !session.projectId &&
      !body.workspace_keys?.some(k=>k!==workspaceRootKey(instance.id,LOCAL_DISK))) {
      const parent = await resolveTaskGroup(tx,instance.ownerUserId,{title:body.title});
      if (parent && session.taskId) {
        const actor = 'plugin:'+instance.id;
        await tx.execute(sql`SELECT set_config('pcp.actor',${actor},true)`);
        const [grouped] = await tx.execute(sql`UPDATE tasks SET parent_id=${parent.id},topic_id=${parent.topicId},
            position=coalesce((SELECT max(position) FROM tasks WHERE parent_id=${parent.id}),0)+1
          WHERE id=${session.taskId} AND owner_user_id=${instance.ownerUserId} AND parent_id IS NULL
            AND external_key=${key} AND NOT EXISTS (SELECT FROM task_projects WHERE task_id=${session.taskId})
          RETURNING id`);
        if (grouped) {
          await tx.insert(events).values({id:createId('evt'),sessionId:session.id,action:'task.grouped',actor,
            detailsJson:{task_id:session.taskId,parent_id:parent.id}});
          session = await lockSession(tx,session.id);
        }
      }
    }
  }
  for (const childId of linkedChildren) {
    if (childId!==session.id) await assignNewSession(tx,instance.ownerUserId,instance.id,childId,{});
  }
  return session;
}

/** Automatic naming follows only generated values; human and consolidated task names survive sync. */
export async function updateLifecycleMetadata(tx: LifecycleTx, id: string, metadata: {title?: string; summary?: string}, actor: string) {
  const session = await lockSession(tx,id);
  const requested = agentTaskTitle(metadata.title, metadata.summary);
  const summary = metadata.summary?.trim().slice(0,4000);
  if (!requested && !summary) return session;

  let task: typeof tasks.$inferSelect | undefined;
  if (session.taskId) {
    const [linked] = await tx.select().from(tasks).where(eq(tasks.id,session.taskId)).for('update');
    const [count] = await tx.execute<{n:number}>(sql`SELECT count(*)::int AS n FROM sessions WHERE task_id=${session.taskId}`);
    // Only a task created for this agent can receive generated metadata.
    if (linked && count.n === 1 && linked.externalKey === session.externalKey) task = linked;
  }
  const titleAllowed = generated(session);
  const pairedTaskId = task && generated(task) ? task.id : undefined;
  const title = requested && (titleAllowed || pairedTaskId)
    ? await uniqueSessionTitle(tx, requested, {sessionId:id, pairedTaskId})
    : undefined;
  const summaryAllowed = session.contextSummary === session.generatedSummary || !session.contextSummary;
  const patch: Partial<typeof sessions.$inferInsert> = {};
  if (title && titleAllowed && title !== session.title) Object.assign(patch,{title,contextTitle:title,generatedTitle:title});
  if (summary && summaryAllowed && summary !== session.contextSummary) Object.assign(patch,{contextSummary:summary,generatedSummary:summary});
  if (Object.keys(patch).length) {
    await tx.update(sessions).set({...patch,updatedAt:new Date()}).where(eq(sessions.id,id));
    await tx.insert(events).values({id:createId('evt'),sessionId:id,action:'session.metadata_generated',actor,detailsJson:{fields:Object.keys(patch)}});
  }
  if (task) {
    const taskPatch: Partial<typeof tasks.$inferInsert> = {};
    if (title && pairedTaskId && title !== task.title) Object.assign(taskPatch,{title,generatedTitle:title});
    if (summary && summary !== task.description && (!task.description || task.description === task.generatedDescription)) Object.assign(taskPatch,{description:summary,generatedDescription:summary});
    if (Object.keys(taskPatch).length) {
      await tx.execute(sql`SELECT set_config('pcp.actor',${actor},true)`);
      await tx.update(tasks).set({...taskPatch,updatedAt:new Date()}).where(eq(tasks.id,task.id));
    }
  }
  return lockSession(tx,id);
}
