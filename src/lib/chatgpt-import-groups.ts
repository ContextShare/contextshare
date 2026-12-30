import { sql } from 'drizzle-orm';
import { createId } from './auth';
import { redactSecrets } from './ingest-export';
import { normalizeTitle } from './naming';
import { events, tasks } from './schema';
import type { LifecycleTx } from './session-writer-lock';
import { allowedParent, resolveTaskGroup } from './task-grouping';
import { nextSiblingPosition } from './task-store';

const fallback = 'chat-gpt-web';
type Parent = { id: string; topicId: string | null };

// Called on first import, while the title allocation lock is held. An
// existing conversation keeps its task even after a rename or manual move.
export async function resolveChatGPTGroup(tx: LifecycleTx, owner: string, actor: string,
  batch: { project_label?: string }): Promise<Parent> {
  const name = normalizeTitle(batch.project_label).normalize('NFC');
  const named = name && !redactSecrets(name).redactions.length;
  if (named) {
    const mapped = await resolveTaskGroup(tx,owner,{label:name});
    if (mapped) return mapped;
  }
  const label = named ? name : fallback;
  const key = label.toLowerCase();
  const [existing] = await tx.execute<Parent>(sql`
    SELECT t.id, t.topic_id AS "topicId" FROM chatgpt_web_groups g
    JOIN tasks t ON t.id=g.parent_id
    WHERE g.owner_id=${owner} AND g.label_key=${key} AND ${allowedParent(owner)}
    FOR SHARE OF t,g`);
  if (existing) return existing;

  // A moved or completed root remains intact. Never revive it or give a
  // browser credential the ability to attach children to an arbitrary task.
  const title = label.slice(0,200).replace(/[\ud800-\udbff]$/, '').trimEnd();
  const parent = {id:createId('tsk'),topicId:null};
  const position = await nextSiblingPosition(tx,null,null);
  await tx.execute(sql`SELECT set_config('pcp.actor',${actor},true)`);
  await tx.insert(tasks).values({...parent,title,generatedTitle:title,position,ownerUserId:owner});
  await tx.execute(sql`INSERT INTO chatgpt_web_groups(owner_id,label_key,parent_id)
    VALUES (${owner},${key},${parent.id}) ON CONFLICT (owner_id,label_key)
    DO UPDATE SET parent_id=excluded.parent_id`);
  await tx.insert(events).values({id:createId('evt'),actor,action:'task.created',
    detailsJson:{task_id:parent.id,source:'chatgpt-web'}});
  return parent;
}
