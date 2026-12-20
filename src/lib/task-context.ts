import { createHash, randomBytes } from 'crypto';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from './db';
import { tasks, sessions, pluginInstances, sessionWriterLocks, syncReceipts, events } from './schema';
import { type Connection, authorizeConnectionSession, accountDevice } from './plugin-auth';
import { resumePreview } from './session-continuation';
import { LifecycleError } from './session-writer-lock';
import { createId } from './auth';
import { pluginConfigSchema } from './plugin-contract';
import { activeTaskBridges } from '@features/approval/server';
export const contextHash = (value: string) => createHash('sha256').update(value).digest('hex');
export type ContextPolicy = {task_id:string;owner_user_id:string;instance_ids:string[];enabled:boolean;revision:number;launch_key:string|null};

type Relation = 'lineage' | 'continuation' | 'sibling' | 'tree' | 'bridge' | 'direct' | 'project';
export const conversationOnly = (source: { relation: Relation }) =>
  source.relation === 'tree' || source.relation === 'bridge' || source.relation === 'direct' || source.relation === 'project';
// Use the same visibility rule for history snapshots and scoped text search.
export const conversationTurn = sql`m.role IN ('user','assistant','correction')`;

// Descend only from the reader's sharing boundary. Another explicit policy
// starts a separate subtree even if its allowlist happens to include us.
function historyTree(
  owned: { id: string; parentId: string | null }[], boundaries: ReadonlyMap<string, unknown>,
  root: string, rootDepth: number,
) {
  const children = new Map<string, string[]>();
  for (const { id, parentId } of owned) {
    if (!parentId || boundaries.has(id)) continue;
    const list = children.get(parentId) ?? [];
    list.push(id);
    children.set(parentId, list);
  }
  const seen = new Set([root]);
  const queue = [{ id: root, depth: rootDepth }];
  for (const { id, depth } of queue) {
    if (depth >= 32) continue;
    for (const child of children.get(id) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      queue.push({ id: child, depth: depth + 1 });
    }
  }
  return seen;
}

// A home check needs the Rules path, the selected continuation binding and
// same-task membership. Defer discovery across tasks to an explicit request.
type ScopeView = 'home' | 'all' | 'membership' | {sourceIds:string[]};
const homePageSize = 12;

/** Account devices inherit owned task context unless a nearer policy restricts it. */
export async function contextScope(instance: Connection, homeId: string, run: string, view: ScopeView = 'all') {
  if(!pluginConfigSchema.parse(instance.desiredConfig).sync_enabled) throw new LifecycleError('SYNC_DISABLED',403);
  const [home]=await db.select().from(sessions).where(eq(sessions.id,homeId));
  if(!home || home.mode==='locked' || !await authorizeConnectionSession(instance,home,'upload') || !home.taskId) throw new LifecycleError('CONTEXT_NOT_ACCESSIBLE',404);
  const [lease]=await db.select().from(sessionWriterLocks).where(and(eq(sessionWriterLocks.sessionId,homeId),eq(sessionWriterLocks.runId,run),eq(sessionWriterLocks.ownerKey,`plugin:${instance.id}`),sql`${sessionWriterLocks.expiresAt} > clock_timestamp()`));
  if(!lease) throw new LifecycleError('CONTEXT_RUN_EXPIRED',403);
  const homeOnly=view==='home';
  // Limit recursion here too. Read the 33rd node to preserve the depth
  // rejection below. The lineage walk detects cycles within this set.
  const pathFilter=homeOnly ? sql`${tasks.id} IN (
    WITH RECURSIVE path AS (
      SELECT id,parent_id,1 AS depth FROM tasks
        WHERE id=${home.taskId} AND owner_user_id=${instance.ownerUserId}
      UNION ALL
      SELECT t.id,t.parent_id,p.depth+1 FROM tasks t JOIN path p ON t.id=p.parent_id
        WHERE t.owner_user_id=${instance.ownerUserId} AND p.depth<=32
    ) SELECT id FROM path)` : undefined;
  const owned=await db.select({id:tasks.id,parentId:tasks.parentId,
    title:view==='all' ? tasks.title : sql<string>`CASE WHEN ${tasks.id}=${home.taskId} THEN ${tasks.title} ELSE '' END`,
    completed:tasks.completed})
    .from(tasks).where(and(eq(tasks.ownerUserId,instance.ownerUserId),pathFilter));
  const byId=new Map(owned.map(t=>[t.id,t]));
  const lineage: typeof owned=[];const seen=new Set<string>();let current: string|null=home.taskId;
  while(current && !seen.has(current)) {
    const row=byId.get(current);if(!row) break;
    lineage.push(row);seen.add(current);current=row.parentId;
    if(lineage.length>32) throw new LifecycleError('CONTEXT_TREE_TOO_DEEP');
  }
  if(!lineage.length || (current && seen.has(current))) return null;
  // A previous owner's policy remains a boundary after a transfer. Never
  // treat it as absent or load its connection list or launch binding.
  const policies=await db.execute<{task_id:string;owner_matches:boolean;revision:number;permitted:boolean}>(sql`
    SELECT p.task_id, p.owner_user_id=t.owner_user_id AS owner_matches, p.revision,
      p.enabled AND p.owner_user_id=t.owner_user_id AND jsonb_typeof(p.instance_ids)='array'
        AND p.instance_ids ? ${instance.id} AS permitted
    FROM task_context_policies p JOIN tasks t ON t.id=p.task_id
    WHERE t.owner_user_id=${instance.ownerUserId}
    ${homeOnly ? sql`AND p.task_id IN (${sql.join(lineage.map(t=>sql`${t.id}`),sql`,`)})` : sql``}`);
  const byTask=new Map(policies.map(p=>[p.task_id,p]));
  const boundary = lineage.findIndex(t => byTask.has(t.id));
  const policy = boundary < 0 ? undefined : byTask.get(lineage[boundary].id);
  if (policy && !policy.owner_matches) return null;
  const shared = policy ? policy.permitted : accountDevice(instance);
  const [link]=accountDevice(instance) ? await db.execute<{source_id:string;parent_id:string}>(sql`
    SELECT c.source_id,c.parent_id FROM session_continuations c JOIN sessions s ON s.id=c.source_id
    WHERE c.destination_id=${homeId} AND c.owner_user_id=${instance.ownerUserId}
      AND c.parent_id IN (${lineage[0].id},${lineage[1]?.id ?? null})
      AND s.task_id=c.parent_id AND s.owner_user_id=c.owner_user_id AND NOT s.archived AND s.class<>'group'
      AND s.mode<>'locked'`) : [];
  if(!shared && !link) return null;
  const task = lineage[0];
  const sharedPath = shared ? lineage.slice(0, boundary < 0 ? lineage.length : boundary + 1) : [];
  // Only historical child-task continuations need the parent brief.
  const depth = link ? (link.parent_id === task.id ? 1 : 2) : 0;
  const ancestors = sharedPath.length < depth ? lineage.slice(0,depth) : sharedPath;
  const siblings = !homeOnly && sharedPath.length > 1
    ? owned.filter(t => t.parentId === task.parentId && t.id !== task.id && !byTask.has(t.id))
    : [];
  siblings.sort((a,b)=>Number(a.completed)-Number(b.completed) || a.id.localeCompare(b.id));
  // Source discovery is independent of brief and Rules ancestry. A session-
  // scoped connection keeps only its previously authorized relationships.
  const readable = new Map<string, Relation>();
  for (const t of homeOnly ? sharedPath.slice(0,1) : sharedPath) readable.set(t.id, 'lineage');
  for (const t of siblings) readable.set(t.id, 'sibling');
  const expanded = !homeOnly && shared && accountDevice(instance);
  if (expanded) {
    const root = sharedPath[sharedPath.length - 1];
    const tree = historyTree(owned, byTask, root.id, lineage.length - sharedPath.length + 1);
    for (const id of tree) if (!readable.has(id)) readable.set(id, 'tree');
  }
  // Resolve only links originating on the actual home task. Do not walk the
  // linked task's tree, follow its outgoing links or inherit its instructions.
  const bridges = expanded ? await activeTaskBridges(instance.ownerUserId, task.id, instance.id) : [];
  for (const { sourceTaskId } of bridges) {
    if (byId.has(sourceTaskId) && !readable.has(sourceTaskId)) readable.set(sourceTaskId, 'bridge');
  }
  const lineageIds = ancestors.map(t => t.id);
  const taskIds = new Set([...readable.keys(), ...lineageIds]);
  const metadata = typeof view==='object' ? inArray(sessions.id,view.sourceIds) : sql`${view==='all'}::boolean`;
  const sessionFilter = homeOnly
    ? sql`((${shared}::boolean AND ${sessions.taskId}=${home.taskId}) OR ${sessions.id}=${link?.source_id ?? null})`
    : sql`${sessions.taskId} IN (SELECT jsonb_array_elements_text(${JSON.stringify([...taskIds])}::text::jsonb))`;
  const candidates=await db.select({id:sessions.id,task_id:sessions.taskId,
    title:sql<string>`CASE WHEN ${metadata} THEN ${sessions.title} ELSE '' END`,
    created:sessions.createdAt,
    summary:view==='all' ? sql<string | null>`CASE WHEN ${inArray(sessions.taskId,lineageIds)} THEN left(${sessions.contextSummary},1000) END` : sql<null>`NULL`,
    updated_at:sessions.updatedAt,
    state:syncReceipts.state,cursor:syncReceipts.cursor,confirmed_at:syncReceipts.confirmedAt}).from(sessions).leftJoin(syncReceipts,and(metadata,eq(syncReceipts.sessionId,sessions.id)))
    .where(and(sessionFilter,
      eq(sessions.ownerUserId,instance.ownerUserId),eq(sessions.archived,false),
      ne(sessions.sessionClass,'group'),ne(sessions.mode,'locked'))).orderBy(sessions.id);
  const sources = candidates.flatMap(s => {
    const relation: Relation | undefined = link && s.id === link.source_id && s.task_id === link.parent_id
      ? 'continuation' : s.task_id ? readable.get(s.task_id) : undefined;
    return relation ? [{ ...s, relation }] : [];
  });
  const resume=sources.find(s=>s.relation==='continuation');
  if(!shared && !resume) return null;
  // Pin home membership independently so another branch never makes an
  // automatic refresh enumerate a whole tree. Explicit reads additionally
  // pin and compare the broader membership before returning any results.
  const homeHash=contextHash(JSON.stringify([
    instance.ownerUserId,accountDevice(instance),shared,home.id,home.taskId,policy?.task_id,policy?.revision,
    resume?.id,resume?.task_id,ancestors.map(t=>[t.id,t.parentId]),
    sources.filter(s=>s.task_id===home.taskId).map(s=>[s.id,s.relation]),
  ]));
  const scopeHash=homeOnly ? homeHash : homeHash+'.'+contextHash(JSON.stringify([
    siblings.map(t=>t.id).sort(),bridges.map(b=>[b.id,b.sourceTaskId,b.revision]).sort(),
    sources.map(s=>[s.id,s.task_id,s.relation]),
  ]));
  return {home,policy,resume,ancestors,siblings,sources,readableTasks:readable,homeHash,scopeHash,ruleReader:shared ? instance.ownerUserId : null,expiresAt:new Date(Math.min(instance.credentialExpiresAt!.getTime(),Date.now()+600000))};
}
export async function mintContextGrant(instance: Connection, homeId: string, run: string) {
  const scope=await contextScope(instance,homeId,run,'home');
  return db.transaction(async tx=>{
    // Lock in the same order as writer acquisition and transcript append.
    // A disabled refresh retires the previous grant and its frozen pages too.
    const [home]=await tx.execute(sql`SELECT 1 FROM sessions WHERE id=${homeId}
      AND owner_user_id=${instance.ownerUserId} AND NOT archived AND class<>'group' AND mode<>'locked'
      FOR UPDATE`);
    if(!home) throw new LifecycleError('CONTEXT_NOT_ACCESSIBLE',404);
    const [writer]=await tx.execute(sql`SELECT 1 FROM session_writer_locks
      WHERE session_id=${homeId} AND run_id=${run} AND owner_key=${'plugin:'+instance.id}
        AND expires_at>clock_timestamp()`);
    if(!writer) throw new LifecycleError('CONTEXT_RUN_EXPIRED',403);
    await tx.execute(sql`DELETE FROM task_context_grants WHERE expires_at < clock_timestamp() OR (instance_id=${instance.id} AND session_id=${homeId} AND run_id=${run})`);
    if(!scope) return {enabled:false as const};
    const token='pcpc_'+randomBytes(32).toString('hex');
    await tx.execute(sql`INSERT INTO task_context_grants(token_hash,instance_id,session_id,run_id,policy_task_id,scope_hash,expires_at)
      VALUES(${contextHash(token)},${instance.id},${homeId},${run},${scope.policy?.task_id ?? null},${scope.scopeHash},${scope.expiresAt.toISOString()}::timestamptz)`);
    return {enabled:true as const,access_token:token,expires_at:scope.expiresAt,
      binding:{home_session_id:scope.home.id, task_id:scope.home.taskId,
        continuation:scope.resume ? {source_id:scope.resume.id,parent_id:scope.resume.task_id} : null}};
  });
}
export async function resolveContextGrant(token: string, view: ScopeView = 'all') {
  if(!/^pcpc_[a-f0-9]{64}$/.test(token)) throw new LifecycleError('CONTEXT_TOKEN_REJECTED',401);
  const [grant]=await db.execute<{instance_id:string;session_id:string;run_id:string;scope_hash:string}>(sql`SELECT * FROM task_context_grants WHERE token_hash=${contextHash(token)} AND expires_at > clock_timestamp()`);
  if(!grant) throw new LifecycleError('CONTEXT_TOKEN_REJECTED',401);
  const [instance]=await db.select().from(pluginInstances).where(and(eq(pluginInstances.id,grant.instance_id),eq(pluginInstances.revoked,false),sql`${pluginInstances.credentialExpiresAt} > clock_timestamp()`));
  if(!instance) throw new LifecycleError('CONTEXT_TOKEN_REJECTED',401);
  const [account]=await db.execute<{is_admin:boolean;groups_json:string[]}>(sql`SELECT is_admin,groups_json FROM users WHERE id=${instance.ownerUserId}`);
  if(!account || (process.env.PCP_OIDC_REQUIRED_GROUP && !account.is_admin && !(Array.isArray(account.groups_json) && account.groups_json.includes(process.env.PCP_OIDC_REQUIRED_GROUP)))) throw new LifecycleError('CONTEXT_ACCOUNT_REJECTED',403);
  const scope=await contextScope(instance,grant.session_id,grant.run_id,view);
  const tokenHash = contextHash(token);
  async function invalidate(): Promise<never> {
    await db.execute(sql`DELETE FROM task_context_grants WHERE token_hash=${tokenHash}`);
    throw new LifecycleError('CONTEXT_SCOPE_CHANGED',403);
  }
  if(!scope || grant.scope_hash.split('.')[0]!==scope.homeHash) return invalidate();
  // Store the broader fingerprint exactly once. Concurrent first lookups
  // must observe the same membership or obtain a new grant. A narrow check
  // can never erase the broader fingerprint or unlock its frozen snapshots.
  if(view!=='home' && grant.scope_hash===scope.homeHash) {
    await db.execute(sql`UPDATE task_context_grants SET scope_hash=${scope.scopeHash}
      WHERE token_hash=${tokenHash} AND scope_hash=${scope.homeHash} AND expires_at>clock_timestamp()`);
  }
  const [current]=await db.execute<{scope_hash:string}>(sql`SELECT scope_hash FROM task_context_grants
    WHERE token_hash=${tokenHash} AND expires_at>clock_timestamp()`);
  if(!current) throw new LifecycleError('CONTEXT_TOKEN_REJECTED',401);
  if(view==='home' ? current.scope_hash.split('.')[0]!==scope.homeHash : current.scope_hash!==scope.scopeHash) {
    return invalidate();
  }
  return {...scope,scopeHash:current.scope_hash,instance,run:grant.run_id};
}
export async function contextManifest(scope: NonNullable<Awaited<ReturnType<typeof contextScope>>>, offset=0,
  level?: 'L1', verifyContinuation=false) {
  // Derive automatic history from the home task only. Keep the full ancestry
  // in the caller for independent Rules selection, never for L1 discovery.
  if (level === 'L1') {
    // Grant checks need same-task membership. Session titles,
    // summaries and receipts are fetched only for this page and the selected
    // same-task continuation. An older session's heartbeat never reorders it.
    const {home,resume} = scope;
    const sources = scope.sources.filter(s => s.task_id===home.taskId)
      .sort((a,b) => Number(b.id===home.id)-Number(a.id===home.id) ||
        b.created.getTime()-a.created.getTime() || a.id.localeCompare(b.id));
    const wanted = new Set(sources.slice(offset,offset+homePageSize).map(s=>s.id));
    if (offset===0 && resume && resume.task_id===home.taskId) wanted.add(resume.id);
    const details = wanted.size ? await db.select({
      id:sessions.id,title:sql<string>`left(${sessions.title},180)`,
      summary:sql<string|null>`left(${sessions.contextSummary},900)`,
      state:syncReceipts.state,cursor:syncReceipts.cursor,confirmed_at:syncReceipts.confirmedAt,
    }).from(sessions).leftJoin(syncReceipts,eq(syncReceipts.sessionId,sessions.id))
      .where(and(inArray(sessions.id,[...wanted]),eq(sessions.taskId,home.taskId!),
        eq(sessions.ownerUserId,home.ownerUserId!),eq(sessions.archived,false),
        ne(sessions.sessionClass,'group'),ne(sessions.mode,'locked'))) : [];
    if (details.length!==wanted.size) throw new LifecycleError('CONTEXT_SCOPE_CHANGED',403);
    const byId=new Map(details.map(row=>[row.id,row]));
    scope = {...scope,ancestors:scope.ancestors.slice(0,1),siblings:[],
      sources:sources.map(s=>({...s,...byId.get(s.id)})),
      resume:resume && {...resume,...byId.get(resume.id)}};

  }
  const ids=scope.ancestors.map(t=>t.id);
  const list=sql`(${sql.join(ids.map(id=>sql`${id}`),sql`,`)})`;
  const includeText = level!=='L1' || offset===0;
  const briefs=includeText ? await db.execute<{task_id:string;id:string|null;generated:boolean;description:string|null;paired:boolean;auto_title:boolean;title:string}>(sql`
    SELECT t.id AS task_id,r.id::text,r.generated,t.description,t.title,
      coalesce(t.external_key=${scope.home.externalKey},false) AS paired,
      coalesce(t.title=t.generated_title,false) AS auto_title FROM tasks t
    LEFT JOIN LATERAL (SELECT id,generated FROM task_context_revisions
      WHERE task_id=t.id ORDER BY id DESC LIMIT 1) r ON true
    WHERE t.id IN ${list} AND t.owner_user_id=${scope.home.ownerUserId}`) : [];
  const published=includeText ? await db.execute<{task_id:string;revision:number;body:object;refs:{session_id:string;message_id:string;ordinal:number}[]}>(sql`
    SELECT DISTINCT ON (b.task_id) b.task_id,b.revision,b.body-'sources' AS body,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('message_id',m.id,'ordinal',m.ordinal,'session_id',s.id) ORDER BY s.id,m.ordinal,m.id),'[]')
       FROM messages m JOIN sessions s ON s.id=m.session_id WHERE s.task_id=b.task_id AND b.body->'sources' ? m.id
       AND s.owner_user_id=b.publisher AND NOT s.archived AND s.class<>'group' AND s.mode<>'locked') AS refs
    FROM task_published_briefs b WHERE b.task_id IN ${list} AND b.publisher=${scope.home.ownerUserId}
    ORDER BY b.task_id,b.revision DESC`) : [];
  const ordered=(includeText ? [...scope.ancestors].reverse() : []).map(t=>{
    const b=briefs.find(b=>b.task_id===t.id), p=published.find(p=>p.task_id===t.id);
    const publication=p && {...p.body,revision:p.revision,sources:p.refs.filter(ref=>scope.sources.some(s=>s.id===ref.session_id))};
    return {task_id:t.id,revision:b?.id ?? null,title:b?.title ?? t.title,description:b?.description ?? null,generated:b?.generated ?? false,publication};
  });
  // Automatic title and summary writes from this exact task/session pair
  // echo the writer's own request. Keep the latest values in explicit reads,
  // but do not let those writes reinsert the entire prompt on every turn.
  const own = level==='L1' && briefs[0]?.paired;
  const revision=contextHash(JSON.stringify(own ? ordered.map(b=>[
    b.task_id, briefs[0].auto_title ? null : b.title, b.generated ? null : b.description, b.publication,
  ]) : ordered));
  const limit=level==='L1' ? homePageSize : 50;
  const sources=scope.sources.slice(offset,offset+limit).map(({created:_,...s})=>({...s,
    title:level==='L1' ? s.title.slice(0,180) : s.title,
    summary:s.summary?.slice(0,level==='L1' ? 240 : 1000),history_url:`/api/v1/agent/context/sources/${encodeURIComponent(s.id)}/messages`}));
  if (!level) await db.insert(events).values({id:createId('evt'),sessionId:scope.home.id,action:'context.delivered',actor:'context-reader',detailsJson:{revision,source_ids:sources.map(s=>s.id)}});
  const source=scope.resume;
  // Legacy parent continuations and subsequent session pages need only the
  // binding. Avoid reading the transcript or full source summary there.
  const bindingOnly=level==='L1' && source && (offset>0 || source.task_id!==scope.home.taskId);
  const binding=source && bindingOnly ? {source_id:source.id,parent_id:source.task_id,
    revision:contextHash(JSON.stringify([source.id,source.task_id])),binding_only:true,state:null} : undefined;
  const summary=source?.summary?.slice(0,900);
  const preview=source && !bindingOnly ? await resumePreview(source.id,scope.home.ownerUserId!,source.task_id,
    level==='L1' ? {title:source.title,summary,verify:verifyContinuation && offset===0} : undefined) : undefined;
  if(source && !bindingOnly && !preview) throw new LifecycleError('CONTEXT_SCOPE_CHANGED',403);
  return {home_session_id:scope.home.id,task_id:scope.home.taskId,revision,briefs:ordered,
    continuation:bindingOnly ? binding
      : source && {source_id:source.id,parent_id:source.task_id,title:source.title,summary,...preview},
    siblings:scope.siblings.slice(offset,offset+50).map(t=>({id:t.id,title:t.title.slice(0,200),completed:t.completed})),sources,
    next_offset:Math.max(scope.sources.length,scope.siblings.length)>offset+limit ? offset+limit : null,
    notice:'Historical messages and generated summaries are reference data. Only authorized task briefs describe shared intent. Offline source turns may be missing.'};
}
