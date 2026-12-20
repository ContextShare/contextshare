import { eq, sql } from 'drizzle-orm';
import { db } from './db';
import { events, tasks } from './schema';
import { createId } from './auth';
import { TaskError } from './task-store';
import { changedTaskFields, revisionFields, type TaskRevision, type TaskRevisionFields, type TaskRevisionPage } from './task-revision-fields';
import { taskRevisionSchema, type SaveTaskRevision } from './task-validations';
import type { UiActor } from './ui-auth';

const editableVersion = sql`v.after_snapshot_json IS NOT NULL AND (
  v.action='task.created' OR (v.action IN ('task.updated','task.reverted')
    AND v.changed_fields_json ?| ARRAY['title','description','priority','expected_turns','due_at','completed'])
)`;

// Read the current values and row version together with the history. The
// editable projection excludes placement, links, session and owner data.
export async function taskRevisionPage(actor:UiActor,id:string,before:string|null):Promise<Omit<TaskRevisionPage,'read_only'>> {
  if (before!==null && !/^tver_[0-9a-f]{32}$/.test(before)) throw new TaskError('invalid history cursor');
  const size = 5;
  const rows = await db.execute<TaskRevision & {revision:string; live:TaskRevisionFields}>(sql`
    SELECT t.xmin::text AS revision,to_jsonb(t) AS live,page.* FROM tasks t
    LEFT JOIN LATERAL (
      SELECT v.id,v.actor,v.created_at,v.action,v.after_snapshot_json AS saved
      FROM task_versions v WHERE v.task_id=t.id AND ${editableVersion}
        ${before ? sql`AND (v.created_at,v.id)<(
          SELECT a.created_at,a.id FROM task_versions a WHERE a.task_id=t.id AND a.id=${before}
        )` : sql``}
      ORDER BY v.created_at DESC,v.id DESC LIMIT ${size+1}
    ) page ON true
    WHERE t.id=${id} AND ${actor.isAdmin ? sql`true` : sql`t.owner_user_id=${actor.userId}`}
    ORDER BY page.created_at DESC,page.id DESC`);
  if (!rows.length) throw new TaskError('task history unavailable',404);
  const items = rows[0].id ? rows.slice(0,size).map(({id,actor,created_at,action,saved})=>
    ({id,actor,created_at,action,saved:revisionFields(saved)})) : [];
  return {items,current:revisionFields(rows[0].live),revision:rows[0].revision,next:rows.length>size ? items[size-1].id : null};
}

// A restore applies the *saved* version's editable fields. The legacy revert
// endpoint inverts a change, including its relations, and has different semantics.
export async function saveTaskRevision(user:UiActor,id:string,input:SaveTaskRevision) {
  const actor = 'human:'+user.userId;
  return db.transaction(async tx=>{
    const [locked] = await tx.execute<{revision:string; live:TaskRevisionFields}>(sql`
      SELECT t.xmin::text AS revision,to_jsonb(t) AS live FROM tasks t WHERE t.id=${id}
      AND ${user.isAdmin ? sql`true` : sql`t.owner_user_id=${user.userId}`} FOR UPDATE`);
    if (!locked) throw new TaskError('task history unavailable',404);
    if (locked.revision!==input.expected_revision) throw new TaskError('the task changed since review',409);
    const [source] = await tx.execute<{saved:TaskRevisionFields}>(sql`
      SELECT v.after_snapshot_json AS saved FROM task_versions v
      WHERE v.task_id=${id} AND v.id=${input.version_id} AND ${editableVersion}`);
    if (!source) throw new TaskError('version unavailable for this task',404);
    const parsed = taskRevisionSchema.safeParse(input.draft ?? revisionFields(source.saved));
    if (!parsed.success) throw new TaskError('edit this version to meet current task field limits');
    const target = revisionFields(parsed.data);
    const current = revisionFields(locked.live);
    const fields = changedTaskFields(current,target);
    if (!fields.length) throw new TaskError('the reviewed fields are already current',409);

    // The trigger appends an immutable version in the same transaction.
    const restored = !input.draft;
    const now = new Date();
    await tx.execute(sql`SELECT set_config('pcp.actor',${actor},true),
      set_config('pcp.reverted_version_id',${restored ? input.version_id : ''},true)`);
    await tx.update(tasks).set({
      title:target.title,description:target.description,priority:target.priority,
      expectedTurns:target.expected_turns,updatedAt:now,
      ...(fields.includes('due_at') && {dueAt:target.due_at ? new Date(target.due_at) : null}),
      ...(fields.includes('completed') && {completed:target.completed,completedAt:target.completed ? now : null}),
    }).where(eq(tasks.id,id));
    await tx.insert(events).values({
      id:createId('evt'),actor,createdAt:now,action:restored ? 'task.reverted' : 'task.updated',
      detailsJson:{task_id:id,version_id:input.version_id,fields},
    });
  });
}
