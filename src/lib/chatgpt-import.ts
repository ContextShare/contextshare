import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createId } from './auth';
import { ImportFailure, label, uuid } from './chatgpt-import-http';
import { lockImportToken, markImportUsed } from './chatgpt-import-tokens';
import { db } from './db';
import { lastImportOrdinal } from './import-receipts';
import { events, messages, sessions, tasks } from './schema';
import { uniqueSessionTitle } from './session-store';
import type { LifecycleTx } from './session-writer-lock';
import { resolveTaskGroup } from './task-grouping';
import { nextSiblingPosition } from './task-store';
import { sha256Hex } from './web-session';

export const importSchema = z.object({
  conversation_id:uuid,
  title:label(200).optional(),
  project_label:label(256).optional(),
  project_label_unavailable:z.literal(true).optional(),
  messages:z.array(z.object({
    id:uuid,
    role:z.enum(['user','assistant']),
    content:z.string().min(1).max(100000).refine(s=>!/[\x00\ud800-\udfff]/u.test(s)),
  }).strict()).min(1).max(20),
}).strict().refine(b=>!(b.project_label_unavailable && b.project_label));
type Batch = z.infer<typeof importSchema>;
type Destination = { id:string; topicId:string | null };

async function destination(tx: LifecycleTx, owner: string, actor: string, batch: Batch): Promise<Destination> {
  // Serialize first import across browser tabs and replacement tokens. The
  // private conversation map is the only way to address an existing session.
  const key = JSON.stringify([owner,batch.conversation_id]);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(52,hashtext(${key}))`);
  const [link] = await tx.execute<{session_id:string}>(sql`SELECT session_id FROM chatgpt_conversations
    WHERE owner_id=${owner} AND conversation_id=${batch.conversation_id}::uuid`);
  if (link) {
    const [session] = await tx.execute<Destination>(sql`
      SELECT s.id,s.topic_id AS "topicId" FROM sessions s
      WHERE s.id=${link.session_id} AND s.owner_user_id=${owner} AND s.class='trusted' AND s.principal IS NULL
        AND NOT s.archived AND NOT s.public AND s.mode<>'locked' FOR UPDATE`);
    if (!session) throw new ImportFailure(403,'SESSION_UNAVAILABLE','Import is disabled for this conversation.');
    const writer = await tx.execute(sql`SELECT 1 FROM session_writer_locks WHERE session_id=${session.id}`);
    if (writer.length) throw new ImportFailure(409,'SESSION_LOCKED','A registered writer manages this conversation.');
    return session;
  }

  const taskId = createId('tsk'), id = createId('ses');
  const title = await uniqueSessionTitle(tx,batch.title ?? 'ChatGPT conversation',{pairedTaskId:taskId});
  // A project with a missing or unusable heading is still a project. Keep
  // its sync independent of the default used for unlabelled conversations.
  const group = batch.project_label_unavailable ? null : await resolveTaskGroup(tx,owner,{label:batch.project_label});
  const common = {ownerUserId:owner,title,generatedTitle:title,topicId:group?.topicId ?? null};
  const parentId = group?.id ?? null;
  const position = await nextSiblingPosition(tx,common.topicId,parentId);
  await tx.execute(sql`SELECT set_config('pcp.actor',${actor},true)`);
  await tx.insert(tasks).values({...common,id:taskId,parentId,position});
  await tx.insert(sessions).values({...common,id,taskId,contextTitle:title,sessionClass:'trusted',agentName:'chatgpt'});
  await tx.execute(sql`INSERT INTO chatgpt_conversations(owner_id,conversation_id,session_id)
    VALUES(${owner},${batch.conversation_id}::uuid,${id})`);
  await tx.insert(events).values({id:createId('evt'),sessionId:id,topicId:common.topicId,actor,
    action:'session.created',detailsJson:{task_id:taskId,parent_id:parentId}});
  return {id,topicId:common.topicId};
}

async function append(tx: LifecycleTx, session: Destination, actor: string, batch: Batch) {
  const sessionId = session.id, topicId = session.topicId;
  const ids = batch.messages.map(m=>sql`${m.id}::uuid`);
  const receipts = await tx.execute<{message_id:string; digest:string}>(sql`
    SELECT message_id,digest FROM chatgpt_import_receipts
    WHERE session_id=${sessionId} AND message_id IN (${sql.join(ids,sql`,`)})`);
  const seen = new Map(receipts.map(r=>[r.message_id,r.digest]));
  const fresh = [];
  for (const message of batch.messages) {
    const digest = sha256Hex(JSON.stringify([message.role,message.content]));
    const prior = seen.get(message.id);
    if (prior === digest) continue;
    if (prior) throw new ImportFailure(409,'MESSAGE_CONFLICT','An imported message changed. Check the conversation.');
    seen.set(message.id,digest);
    fresh.push({...message,digest});
  }
  if (!fresh.length) return 0;

  const ordinal = await lastImportOrdinal(tx,sessionId);
  const now = new Date();
  await tx.insert(messages).values(fresh.map((m,i)=>({
    id:createId('msg'),sessionId,topicId,ordinal:ordinal+i+1,role:m.role,content:m.content,
    provider:'chatgpt',observedAt:now,createdAt:now,externalMessageId:'chatgpt:'+m.id,
  })));
  const rows = fresh.map((m,i)=>sql`(${sessionId},${m.id}::uuid,${m.digest},${ordinal+i+1})`);
  await tx.execute(sql`INSERT INTO chatgpt_import_receipts(session_id,message_id,digest,ordinal)
    VALUES ${sql.join(rows,sql`,`)}`);
  await tx.update(sessions).set({lastMessageAt:now,updatedAt:now}).where(eq(sessions.id,sessionId));
  await tx.insert(events).values({id:createId('evt'),sessionId,topicId,actor,action:'message.appended',
    detailsJson:{message_count:fresh.length,first_ordinal:ordinal+1}});
  return fresh.length;
}

export async function importChatGPT(hash: string, batch: Batch) {
  return db.transaction(async tx => {
    const token = await lockImportToken(tx,hash);
    const actor = 'chatgpt:'+token.id;
    const session = await destination(tx,token.owner,actor,batch);
    const accepted = await append(tx,session,actor,batch);
    await markImportUsed(tx,token.id);
    return {ok:true,session_id:session.id,accepted};
  });
}
