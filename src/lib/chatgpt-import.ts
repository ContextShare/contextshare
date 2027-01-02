import { isDeepStrictEqual } from 'node:util';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { channelToolKind } from '../../adapters/openclaw/lib/tool-kinds.mjs';
import { knownActionName } from './action-detail-contract.mjs';
import { createId } from './auth';
import { importMessage, importSchema, sameToolName, type Batch } from './chatgpt-contract';
import type { HistoryCheck } from './chatgpt-history';
import { resolveChatGPTGroup } from './chatgpt-import-groups';
import { ImportFailure } from './chatgpt-import-http';
import { lockImportToken, markImportUsed } from './chatgpt-import-tokens';
import { componentEnabled } from './component-settings';
import { db } from './db';
import { lastImportOrdinal } from './import-receipts';
import { events, messages, sessions, sessionStats, tasks } from './schema';
import { lockTitleAllocation, uniqueSessionTitle } from './session-store';
import type { LifecycleTx } from './session-writer-lock';
import { nextSiblingPosition } from './task-store';
import { sha256Hex } from './web-session';

export { importSchema, type Batch };
type Message = Batch['messages'][number];
type Call = NonNullable<Message['tool_calls']>[number];
type Destination = { id:string; topicId:string | null };

async function existingDestination(tx: LifecycleTx, owner: string, conversationId: string) {
  // Serialize first import across browser tabs and replacement tokens. The
  // private conversation map is the only way to address an existing session.
  const key = JSON.stringify([owner,conversationId]);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(52,hashtext(${key}))`);
  const [link] = await tx.execute<{session_id:string}>(sql`SELECT session_id FROM chatgpt_conversations
    WHERE owner_id=${owner} AND conversation_id=${conversationId}::uuid`);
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
}

async function destination(tx: LifecycleTx, owner: string, actor: string, batch: Batch): Promise<Destination> {
  const existing = await existingDestination(tx,owner,batch.conversation_id);
  if (existing) return existing;
  const taskId = createId('tsk'), id = createId('ses');
  // Resolve the parent under the same lock used for title allocation. Include
  // a newly created root in the names reserved for the session/task pair.
  await lockTitleAllocation(tx);
  const group = await resolveChatGPTGroup(tx,owner,actor,batch);
  const title = await uniqueSessionTitle(tx,batch.title ?? 'ChatGPT conversation',{pairedTaskId:taskId});
  const common = {ownerUserId:owner,title,generatedTitle:title,topicId:group.topicId};
  const parentId = group.id;
  const position = await nextSiblingPosition(tx,common.topicId,parentId);
  await tx.execute(sql`SELECT set_config('pcp.actor',${actor},true)`);
  await tx.insert(tasks).values({...common,id:taskId,parentId,position});
  await tx.insert(sessions).values({...common,id,taskId,contextTitle:title,sessionClass:'trusted',agentName:'chatgpt-web'});
  await tx.execute(sql`INSERT INTO chatgpt_conversations(owner_id,conversation_id,session_id)
    VALUES(${owner},${batch.conversation_id}::uuid,${id})`);
  await tx.insert(events).values({id:createId('evt'),sessionId:id,topicId:common.topicId,actor,
    action:'session.created',detailsJson:{task_id:taskId,parent_id:parentId}});
  return {id,topicId:common.topicId};
}

const digest = (m: {role:string;content:string}) => sha256Hex(JSON.stringify([m.role,m.content]));
// The original UUID stays in the private receipt. Stats joins on the same
// opaque external key as other recorded messages.
const externalId = (id: string) => sha256Hex('chatgpt:'+id)+':0';

function conflict(): never {
  throw new ImportFailure(409,'MESSAGE_CONFLICT','An imported message changed. Check the conversation.');
}

function mergeCalls(saved: Call[], incoming: Call[]) {
  const calls = [...saved];
  for (const [offset,call] of incoming.entries()) {
    let index = call.id ? calls.findIndex(item=>item.id===call.id) : -1;
    // A rendered activity may acquire its provider ID only after it finishes.
    const prior = calls[offset];
    if (index<0 && prior && (!prior.id || !call.id) && sameToolName(prior.name,call.name)) index=offset;
    if (index<0) {
      calls.push(call);
      continue;
    }
    const old = calls[index];
    if (!sameToolName(old.name,call.name)) conflict();
    const advance = !old.state || old.state==='unknown' ||
      (old.state==='running' && call.state && call.state!=='unknown');
    calls[index] = {...call,...old,...(advance && call.state ? {state:call.state} : {})};
  }
  return calls;
}

// Only fill missing fields. An old browser tab cannot reset a terminal call,
// move the original timestamp, replace a known model, or edit any text.
function enrich(saved: Message, incoming: Message) {
  if (saved.content!==incoming.content || saved.role!==incoming.role) conflict();
  if (saved.tool_call_id && incoming.tool_call_id && saved.tool_call_id!==incoming.tool_call_id) conflict();
  if (saved.tool_name && incoming.tool_name && !sameToolName(saved.tool_name,incoming.tool_name)) conflict();
  const merged = {...incoming,...saved};
  if (incoming.usage) merged.usage={...incoming.usage,...saved.usage};
  if (incoming.tool_calls) merged.tool_calls=mergeCalls(saved.tool_calls ?? [],incoming.tool_calls);
  const result = importMessage.safeParse(merged);
  if (!result.success) conflict();
  return result.data;
}

function withoutMetrics(message: Message): Message {
  const {usage, duration_ms, tool_calls, ...body} = message;
  if (!tool_calls) return body;
  return {...body,tool_calls:tool_calls.map(({start_ms,end_ms,duration_ms,...call})=>call)};
}

function fields(message: Message) {
  const {id,role,content,model,provider_timestamp,...metadataJson} = message;
  const at = provider_timestamp ? new Date(provider_timestamp) : undefined;
  return {externalMessageId:externalId(id),BaseModel:model,metadataJson,
    ...(at ? {observedAt:at,providerTimestamp:at,createdAt:at} : {})};
}

function toolKind(name: string) {
  const shared = channelToolKind(name);
  if (shared) return shared;
  if (name==='file_search') return 'search';
  if (/^web(?:[._]|$)/.test(name)) return 'web';
  if (/^image(?:[._]|$)|^view_image$/.test(name)) return 'image';
  if (/^mcp__/.test(name)) return 'mcp';
  if (/^collaboration\./.test(name)) return 'agent';
  if (['agent','approval','plan','mcp'].includes(name)) return name;
  return 'other';
}

type Recorded = {message:Message; messageId:string; ordinal:number};
function measurements(sessionId: string, {message:m,messageId,ordinal}: Recorded) {
  const messageKey = externalId(m.id);
  const event = (index:number) => ({
    sessionId,messageId,messageKey,eventKey:sha256Hex(JSON.stringify(['chatgpt-web',sessionId,m.id,index])),
    sequence:(ordinal-1)*65+index,
  });
  const rows: (typeof sessionStats.$inferInsert)[] = [{
    ...event(0),kind:'message',state:'complete',
    startMs:m.provider_timestamp ? Date.parse(m.provider_timestamp) : null,durationMs:m.duration_ms,
    inputTokens:m.usage?.input_tokens,outputTokens:m.usage?.output_tokens,cachedTokens:m.usage?.cached_tokens,
    reasoningTokens:m.usage?.reasoning_tokens,totalTokens:m.usage?.total_tokens,
  }];
  for (const [index,call] of (m.tool_calls ?? []).entries()) {
    rows.push({...event(index+1),kind:'tool',state:call.state ?? 'unknown',tool:toolKind(call.name),
      startMs:call.start_ms,endMs:call.end_ms,durationMs:call.duration_ms,
      detail:knownActionName(call.name) ? {name:call.name} : null});
  }
  return rows;
}

async function writeStats(tx: LifecycleTx, sessionId: string, changed: Recorded[]) {
  const rows = changed.flatMap(record=>measurements(sessionId,record));
  // Keep the same session cap as the optional Stats component. Enrichment
  // replaces an existing measurement in place and never counts it twice.
  const [count] = await tx.execute<{n:number}>(sql`SELECT count(*)::int AS n FROM session_stats
    WHERE session_id=${sessionId} AND event_key NOT IN (${sql.join(rows.map(r=>sql`${r.eventKey}`),sql`,`)})`);
  if (count.n+rows.length>50_000) return;
  await tx.insert(sessionStats).values(rows).onConflictDoUpdate({
    target:[sessionStats.sessionId,sessionStats.eventKey],
    set:{state:sql`excluded.state`,startMs:sql`excluded.start_ms`,endMs:sql`excluded.end_ms`,
      durationMs:sql`excluded.duration_ms`,inputTokens:sql`excluded.input_tokens`,
      outputTokens:sql`excluded.output_tokens`,cachedTokens:sql`excluded.cached_tokens`,
      reasoningTokens:sql`excluded.reasoning_tokens`,totalTokens:sql`excluded.total_tokens`},
  });
}

async function recordedMessages(tx: LifecycleTx, sessionId: string, requested: string[]) {
  const ids = requested.map(id=>sql`${id}::uuid`);
  const receipts = await tx.execute<{message_id:string; digest:string; ordinal:number}>(sql`
    SELECT message_id,digest,ordinal FROM chatgpt_import_receipts
    WHERE session_id=${sessionId} AND message_id IN (${sql.join(ids,sql`,`)})`);
  const prior = new Map(receipts.map(r=>[r.message_id,r]));
  const stored = receipts.length ? await tx.select().from(messages).where(and(
    eq(messages.sessionId,sessionId),eq(messages.provider,'chatgpt'),
    inArray(messages.ordinal,receipts.map(r=>r.ordinal)))).for('update') : [];
  const byOrdinal = new Map(stored.map(m=>[m.ordinal,m]));
  function original(id: string) {
    const receipt = prior.get(id);
    const row = receipt && byOrdinal.get(receipt.ordinal);
    if (row && (row.externalMessageId==='chatgpt:'+id || row.externalMessageId===externalId(id))) return row;
  }
  function anchor(id: string) {
    const row = original(id);
    if (row && prior.get(id)?.digest===digest(row)) return row.ordinal;
  }
  return {prior,original,anchor};
}

// Only the signed-in owner can ask about positions in their own list. Never
// create a destination on a check or return identifiers from private receipts.
export async function checkChatGPTOrder(tx: LifecycleTx, owner: string, check: HistoryCheck) {
  const session = await existingDestination(tx,owner,check.conversation_id);
  const matched: number[] = [];
  if (session) {
    const {anchor} = await recordedMessages(tx,session.id,check.check_message_ids);
    check.check_message_ids.forEach((id,index)=>{ if (anchor(id)!==undefined) matched.push(index); });
  }
  return {ok:true,matched};
}

async function append(tx: LifecycleTx, session: Destination, actor: string, batch: Batch, stats: boolean) {
  const {id:sessionId,topicId} = session;
  const unique = new Map<string,Message>();
  for (const message of batch.messages) {
    const incoming = stats ? message : withoutMetrics(message);
    const saved = unique.get(message.id);
    unique.set(message.id,saved ? enrich(saved,incoming) : incoming);
  }
  const ids = [...unique.keys(),...(batch.following_message_ids ?? [])];
  const {prior,original,anchor} = await recordedMessages(tx,sessionId,ids);
  const start = await lastImportOrdinal(tx,sessionId);
  const fresh: (Recorded & {before?:number})[] = [], changed: Recorded[] = [];
  // Every run of new rows precedes the next verified overlap, if there
  // is one. Store only the local ordinal, never a provider ID or position.
  let pending = 0, replayTip: string | null = null;
  let intact = true;
  function placeBefore(ordinal: number) {
    while (pending<fresh.length) fresh[pending++].before = ordinal;
  }
  for (const message of unique.values()) {
    const receipt = prior.get(message.id);
    if (!receipt) {
      fresh.push({message,messageId:createId('msg'),ordinal:start+fresh.length+1});
      continue;
    }
    if (receipt.digest!==digest(message)) conflict();
    const row = original(message.id);
    // Never revive a removed or compacted message, or modify an owner's edit.
    if (!row || row.role!==message.role || row.content!==message.content) {
      intact = false;
      continue;
    }
    if (message.id===batch.active_leaf_id) replayTip=message.id;
    placeBefore(row.ordinal);
    const saved = importMessage.safeParse({
      ...(row.metadataJson as object),id:message.id,role:row.role,content:row.content,
      ...(row.BaseModel ? {model:row.BaseModel} : {}),
      ...(row.providerTimestamp ? {provider_timestamp:row.providerTimestamp.toISOString()} : {}),
    });
    if (!saved.success) continue;
    const merged = enrich(saved.data,message);
    if (isDeepStrictEqual(saved.data,merged)) continue;
    await tx.update(messages).set(fields(merged)).where(eq(messages.id,row.id));
    changed.push({message:merged,messageId:row.id,ordinal:row.ordinal});
  }
  if (fresh.length) {
    // A split history import can identify the following turn without
    // sending its content twice. Only a live, unedited receipt qualifies.
    for (const id of batch.following_message_ids ?? []) {
      if (pending===fresh.length) break;
      const ordinal = anchor(id);
      if (ordinal!==undefined) placeBefore(ordinal);
    }
    const now = new Date();
    await tx.insert(messages).values(fresh.map(({message:m,messageId:id,ordinal,before})=>({
      id,sessionId,topicId,ordinal,role:m.role,content:m.content,
      sourceJson:before ? {chatgpt_before_ordinal:before} : null,
      provider:'chatgpt',observedAt:now,createdAt:now,...fields(m),
    })));
    const rows = fresh.map(({message:m,ordinal})=>sql`(${sessionId},${m.id}::uuid,${digest(m)},${ordinal})`);
    await tx.execute(sql`INSERT INTO chatgpt_import_receipts(session_id,message_id,digest,ordinal)
      VALUES ${sql.join(rows,sql`,`)}`);
    await tx.insert(events).values({id:createId('evt'),sessionId,topicId,actor,action:'message.appended',
      detailsJson:{message_count:fresh.length,first_ordinal:start+1}});
    changed.push(...fresh);
  }
  if (stats && changed.length) await writeStats(tx,sessionId,changed);
  // A retained receipt alone cannot select a removed or edited branch tip.
  const freshTip = fresh.find(m=>m.message.id===batch.active_leaf_id);
  return {accepted:fresh.length,changed:changed.length>0,newTip:!!freshTip,tip:freshTip?.message.id ?? replayTip,intact};
}

async function updateSource(tx: LifecycleTx, sessionId: string, batch: Batch,
  {changed,newTip,tip}: Awaited<ReturnType<typeof append>>) {
  // The same snapshot can arrive in multiple chunks. Older chunks must not
  // move the branch tip backwards or bump the session on every poll.
  const links = await tx.execute(sql`WITH incoming AS (
      SELECT session_id,coalesce(source_project_id,${batch.project_id ?? null}::text) AS project,
        least(source_created_at,${batch.created_at ?? null}::timestamptz) AS started,
        greatest(source_updated_at,${batch.updated_at ?? null}::timestamptz) AS updated,
        CASE WHEN source_updated_at>${batch.updated_at ?? null}::timestamptz
          OR (source_updated_at IS NOT NULL AND active_leaf_id IS NOT NULL
            AND ${!batch.updated_at && !newTip}) THEN active_leaf_id
          ELSE coalesce(${tip}::uuid,active_leaf_id) END AS leaf
      FROM chatgpt_conversations WHERE session_id=${sessionId}
    ) UPDATE chatgpt_conversations c SET source_project_id=i.project,source_created_at=i.started,
      source_updated_at=i.updated,active_leaf_id=i.leaf FROM incoming i
    WHERE c.session_id=i.session_id AND (c.source_project_id,c.source_created_at,c.source_updated_at,c.active_leaf_id)
      IS DISTINCT FROM (i.project,i.started,i.updated,i.leaf) RETURNING c.session_id`);
  if (!changed && !links.length) return;

  // A legacy import may have used its upload time for every observation.
  // Prefer provider dates as they become available, retaining local turns.
  await tx.execute(sql`UPDATE sessions s SET
    created_at=least(s.created_at,c.source_created_at,t.first_at,c.source_updated_at),
    last_message_at=coalesce(greatest(c.source_updated_at,t.last_at),
      c.source_created_at,t.observed,s.last_message_at),updated_at=now()
    FROM chatgpt_conversations c,(
      SELECT min(provider_timestamp) AS first_at,
        max(CASE WHEN provider='chatgpt' THEN provider_timestamp
          ELSE coalesce(provider_timestamp,observed_at) END) AS last_at,
        max(observed_at) AS observed FROM messages WHERE session_id=${sessionId}
    ) t WHERE c.session_id=${sessionId} AND c.session_id=s.id AND c.owner_id=s.owner_user_id`);
}

// Both entry points authenticate and lock their own principal before calling.
// The owner and audit actor are always supplied by that transaction, never JSON.
export async function importChatGPTForOwner(tx: LifecycleTx, owner: string, actor: string, batch: Batch, withReceipt = false) {
  const session = await destination(tx,owner,actor,batch);
  const stats = await componentEnabled('contextstats',owner,tx);
  const result = await append(tx,session,actor,batch,stats);
  await updateSource(tx,session.id,batch,result);
  const response = {ok:true,session_id:session.id,accepted:result.accepted};
  if (!withReceipt) return response;
  // A duplicate count alone cannot attest to a branch or an owner's edits.
  // Never disclose IDs outside this request, even when another tip is newer.
  const leaf = batch.active_leaf_id ?? null;
  const matches = result.intact && (!leaf || (result.tip===leaf && (await tx.execute(sql`
    SELECT 1 FROM chatgpt_conversations WHERE session_id=${session.id} AND active_leaf_id=${leaf}::uuid`)).length>0));
  return {...response,receipt:matches ? {
    conversation_id:batch.conversation_id,active_leaf_id:leaf,message_ids:batch.messages.map(message=>message.id),
  } : null};
}

export async function importChatGPT(hash: string, batch: Batch, withReceipt = false) {
  return db.transaction(async tx => {
    const token = await lockImportToken(tx,hash);
    const result = await importChatGPTForOwner(tx,token.owner,'chatgpt:'+token.id,batch,withReceipt);
    await markImportUsed(tx,token.id);
    return result;
  });
}
