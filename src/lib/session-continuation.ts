import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from './db';
import { createId } from './auth';
import { sessions, tasks } from './schema';
import { accountDevice, authorizeConnectionSession, type Connection } from './plugin-auth';
import { LifecycleError, type LifecycleTx } from './session-writer-lock';
import { reopenBranch } from './launch-parent';

export async function resumeParent(tx: LifecycleTx, instance: Connection, sourceId: string, expected?: string) {
  if (!accountDevice(instance)) throw new LifecycleError('DEVICE_REQUIRED',403);
  const [source] = await tx.select().from(sessions).where(eq(sessions.id,sourceId)).for('update');
  if (!source || !await authorizeConnectionSession(instance,source,'resume',tx)) throw new LifecycleError('SOURCE_NOT_ACCESSIBLE',404);
  if (expected && source.taskId !== expected) throw new LifecycleError('SOURCE_TASK_CHANGED');
  const owner = instance.ownerUserId;
  const parent = source.taskId ?? createId('tsk');
  // Some imported sessions predate task pairing. Serialize their first pairing.
  if (!source.taskId) {
    await tx.insert(tasks).values({id:parent, ownerUserId:owner, title:source.title});
    await tx.update(sessions).set({taskId:parent}).where(eq(sessions.id,source.id));
  }
  const [task] = await tx.select().from(tasks).where(eq(tasks.id,parent)).for('update');
  if (!task || task.ownerUserId !== owner) throw new LifecycleError('SOURCE_NOT_ACCESSIBLE',404);
  const [incompatible] = await tx.execute(sql`
    SELECT FROM task_projects t JOIN projects p ON p.id=t.project_id
    WHERE t.task_id=${parent} AND p.maintenance_device_id IS NOT NULL
      AND (p.maintenance_device_id<>${instance.deviceId} OR p.owner_user_id IS DISTINCT FROM ${owner})`);
  if (incompatible) throw new LifecycleError('MAINTENANCE_DEVICE_REQUIRED');
  const path = await tx.execute<{id:string;depth:number;boundary:boolean}>(sql`
    WITH RECURSIVE path AS (
      SELECT id,parent_id,1 AS depth FROM tasks WHERE id=${parent}
      UNION ALL SELECT t.id,t.parent_id,p.depth+1 FROM tasks t JOIN path p ON t.id=p.parent_id
        WHERE t.owner_user_id=${owner} AND p.depth<32
    ) SELECT p.id,p.depth,b.task_id IS NOT NULL AS boundary FROM path p
      LEFT JOIN task_context_policies b ON b.task_id=p.id ORDER BY p.depth`);
  if (path.length>=32) throw new LifecycleError('CONTEXT_TREE_TOO_DEEP');
  await reopenBranch(tx,instance,parent,(path.find(p=>p.boundary) ?? path[path.length-1]).id);
  return task;
}

export async function recordContinuation(tx:LifecycleTx, instance:Connection, id:string, source:string, parent:string) {
  const platform=(instance.report as {platform?:string} | null)?.platform ?? 'unknown';
  await tx.execute(sql`INSERT INTO session_continuations(destination_id,source_id,parent_id,owner_user_id,platform)
    VALUES(${id},${source},${parent},${instance.ownerUserId},${platform})`);
}

type AutomaticPreview = {title:string; summary:string|undefined; verify:boolean};
type ResumePreview = {
  revision:string; recent:{role:string; content:string; ordinal:number}[]; state:string|null;
  preview_only?:true; handoff_revision?:string;
};

// Keep the full digest for the UI, compatibility manifest and an explicit
// initial handoff check. Ordinary L1 refreshes only read the visible tail.
export async function resumePreview(id:string,owner:string,taskId:string|null,automatic?:AutomaticPreview)
  : Promise<ResumePreview|undefined> {
  const revision = automatic && !automatic.verify ? sql`''::text` : sql`
    encode(sha256(convert_to(jsonb_build_array(s.title,s.context_summary,t.title,t.description,
      (SELECT max(revision) FROM task_published_briefs WHERE task_id=t.id),
      (SELECT string_agg(encode(sha256(convert_to(jsonb_build_array(ordinal,role,content)::text,'UTF8')),'hex'),'' ORDER BY ordinal)
        FROM messages WHERE session_id=s.id))::text,'UTF8')),'hex')`;
  const [row]=await db.execute<ResumePreview>(sql`
    SELECT ${revision} AS revision,
      coalesce((SELECT jsonb_agg(r ORDER BY ordinal) FROM (
        SELECT ordinal,role,left(content,700) AS content FROM messages WHERE session_id=s.id ORDER BY ordinal DESC LIMIT 5
      ) r),'[]') AS recent, sr.state
    FROM sessions s LEFT JOIN tasks t ON s.task_id=t.id LEFT JOIN sync_receipts sr ON sr.session_id=s.id
    WHERE s.id=${id} AND s.owner_user_id=${owner} AND NOT s.archived AND s.class<>'group'
      ${automatic ? sql`AND s.mode<>'locked'` : sql``}
      AND s.task_id IS NOT DISTINCT FROM ${taskId} AND (s.task_id IS NULL OR t.owner_user_id=${owner})`);
  if (!row || !automatic) return row;
  // Task text and sync state have their own validators. Hash exactly the
  // source metadata and turns returned in this preview, including their order.
  const visible = [id,taskId,automatic.title,automatic.summary,row.recent];
  return {...row,preview_only:true,
    revision:createHash('sha256').update(JSON.stringify(visible)).digest('hex'),
    ...(automatic.verify ? {handoff_revision:row.revision} : {})};
}
