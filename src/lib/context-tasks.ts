import { createHmac, timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from './db';
import { accountDevice } from './plugin-auth';
import { LifecycleError } from './session-writer-lock';
import { conversationTurn, resolveContextGrant } from './task-context';
import { measureRetrieval } from './context-retrieval';
import { recordContextUsage } from './context-usage';

type Grant = Awaited<ReturnType<typeof resolveContextGrant>>;
type Level = 'L2' | 'L3';
type Row = {id:string; title:string; relation:'parent'|'sibling'|'bridge'|'tree'|'project'; session_count:number};
const taskLimit = 50;
const sessionLimit = 10;
const responseLimit = 64 * 1024;
const inaccessible = () => new LifecycleError('CONTEXT_SOURCE_NOT_ACCESSIBLE', 404);

export function contextOffset(params: URLSearchParams) {
  const value = params.get('offset') ?? '0';
  if (params.getAll('offset').length > 1 || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new LifecycleError('INVALID_CONTEXT_CURSOR', 400);
  }
  return Number(value);
}

export function contextCursor(params: URLSearchParams) {
  const value = params.get('cursor');
  if (value === null) return undefined;
  if (params.has('offset') || params.getAll('cursor').length !== 1 || !/^[A-Za-z0-9_-]{24,2048}$/.test(value)) {
    throw new LifecycleError('INVALID_CONTEXT_CURSOR', 400);
  }
  return value;
}

// Positions can survive a grant refresh, but never confer access. Each query
// still resolves the current grant and checks eligibility on both endpoints.
type PageMode = [Level] | ['sessions'|'versions',string] | ['revision',string,string];
function taskPages<Key>(scope:Grant, mode:PageMode, cursor?:string) {
  const secret = process.env.PCP_INSTANCE_SECRET?.trim() ?? '';
  const binding = JSON.stringify(['pcp.task-page.v1',account(scope),scope.home.id,scope.home.taskId,...mode]);
  const sign = (body:Buffer) => createHmac('sha256',secret).update(binding).update(body).digest().subarray(0,16);
  let after: {offset:number; key:Key} | undefined;
  if (cursor) {
    const buffer = Buffer.from(cursor,'base64url');
    const body = buffer.subarray(16);
    if (secret.length<32 || buffer.length<=16 || buffer.toString('base64url')!==cursor ||
        !timingSafeEqual(buffer.subarray(0,16),sign(body))) {
      throw new LifecycleError('INVALID_CONTEXT_CURSOR',400);
    }
    after = JSON.parse(body.toString('utf8'));
  }
  function next(offset:number, key:Key) {
    // An older installation with no signing key can still use numeric offsets.
    if (secret.length<32) return undefined;
    const body = Buffer.from(JSON.stringify({offset,key}));
    const result = Buffer.concat([sign(body),body]).toString('base64url');
    return result.length<=2048 ? result : undefined;
  }
  return {after,next};
}

// A continuation-only grant can read its exact prior source. It cannot act
// as an account reader, nor can a manually issued session-scoped token.
function account(scope: Grant) {
  if (!accountDevice(scope.instance) || !scope.ruleReader || scope.ruleReader !== scope.instance.ownerUserId) {
    throw new LifecycleError('CONTEXT_ACCOUNT_REQUIRED', 403);
  }
  return scope.instance.ownerUserId;
}

function eligibleSession(owner: string) {
  return sql`s.owner_user_id=${owner} AND NOT s.archived AND s.class<>'group' AND s.mode<>'locked'`;
}

// Both ends require complete, personally owned paths and the same device
// must satisfy each nearest policy. Explicit requests may cross roots.
function eligibleTasks(scope: Grant) {
  const owner = account(scope);
  return sql`FROM tasks t
    CROSS JOIN pcp_bridge_endpoint(${owner},${scope.home.taskId}) origin
    CROSS JOIN LATERAL pcp_bridge_endpoint(${owner},t.id) endpoint
    WHERE t.owner_user_id=${owner}
      AND (origin.allowed IS NULL OR origin.allowed ? ${scope.instance.id})
      AND (endpoint.allowed IS NULL OR endpoint.allowed ? ${scope.instance.id})`;
}

const idList = (ids: string[]) => sql`(SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::text::jsonb))`;

// Start with this task's tags and eligible sessions. A project-only transcript
// needs just this set, without enumerating other tasks in the account.
function homeProjects(scope:Grant) {
  const owner = account(scope);
  return sql`WITH home_projects AS (
    SELECT p.id FROM projects p
    WHERE p.owner_user_id=${owner} AND NOT p.archived AND p.id IN (
      SELECT tp.project_id FROM task_projects tp WHERE tp.task_id=${scope.home.taskId}
      UNION ALL
      SELECT s.project_id FROM sessions s WHERE s.task_id=${scope.home.taskId}
        AND s.project_id IS NOT NULL AND ${eligibleSession(owner)}
    )
  )`;
}

function discovery(scope: Grant, level: Level) {
  const owner = account(scope);
  if (level === 'L2') {
    const links = [...scope.readableTasks].filter(([, relation]) => relation === 'bridge').map(([id]) => id);
    return {
      cte: sql``,
      relation: sql`CASE WHEN t.id=origin.path_ids[2] THEN 'parent'
        WHEN t.parent_id=origin.path_ids[2] THEN 'sibling' ELSE 'bridge' END`,
      filter: sql`(t.id=origin.path_ids[2] OR t.parent_id=origin.path_ids[2] OR t.id IN ${idList(links)})`,
    };
  }
  // Match exact project identities on either task tags or eligible sessions.
  // A shortcut alone is not a tree or project relationship.
  return {
    cte: sql`${homeProjects(scope)}, shared_tasks AS (
      SELECT tp.task_id FROM home_projects p JOIN task_projects tp ON tp.project_id=p.id
      UNION ALL
      SELECT s.task_id FROM home_projects p JOIN sessions s ON s.project_id=p.id
        WHERE s.task_id IS NOT NULL AND ${eligibleSession(owner)}
    )`,
    relation: sql`CASE WHEN endpoint.root_id=origin.root_id THEN 'tree' ELSE 'project' END`,
    filter: sql`(endpoint.root_id=origin.root_id OR t.id IN (SELECT task_id FROM shared_tasks))`,
  };
}

// Project-only sessions cannot be opened via a task detail. Include them in
// the L3 cursor after tasks. Enforce the same origin, project and session
// predicates when reading a transcript, even for a previously known ID.
function projectSessions(scope:Grant) {
  const owner = account(scope);
  return sql`CROSS JOIN pcp_bridge_endpoint(${owner},${scope.home.taskId}) origin
    WHERE ${eligibleSession(owner)} AND s.task_id IS NULL
      AND s.project_id IN (SELECT id FROM home_projects)
      AND (origin.allowed IS NULL OR origin.allowed ? ${scope.instance.id})`;
}

export async function projectContextSource(scope:Grant,sessionId:string) {
  if (!sessionId || sessionId.includes('\0') || !scope.ruleReader || !accountDevice(scope.instance)) throw inaccessible();
  const [source]=await db.execute<{id:string;title:string;state:string|null;confirmed_at:Date|null}>(sql`
    ${homeProjects(scope)} SELECT s.id,left(s.title,180) AS title,r.state,r.confirmed_at
    FROM sessions s LEFT JOIN sync_receipts r ON r.session_id=s.id
    ${projectSessions(scope)} AND s.id=${sessionId}`);
  if (!source) throw inaccessible();
  return {...source,task_id:null,relation:'project' as const};
}

export async function listContextTasks(token: string, level: Level, offset: number, cursor?:string) {
  const scope = await resolveContextGrant(token,'membership');
  const ownerId = account(scope);
  const pages = taskPages<{standalone:boolean;id:string}>(scope,[level],cursor);
  const after = pages.after?.key;
  const {cte, relation, filter} = discovery(scope, level);
  // Apply the combined cursor before counting sessions for the page's tasks.
  const found = await db.execute<Row & {standalone:boolean}>(sql`${cte}
    SELECT c.id,c.title,c.relation,CASE WHEN c.standalone THEN 0 ELSE
      (SELECT count(*)::int FROM sessions s WHERE s.task_id=c.id AND ${eligibleSession(ownerId)})
      END AS session_count,c.standalone
    FROM (
      SELECT t.id,left(t.title,180) AS title,${relation} AS relation,false AS standalone
      ${eligibleTasks(scope)} AND t.id<>${scope.home.taskId} AND ${filter}
      ${after?.standalone ? sql`AND false` : after ? sql`AND t.id>${after.id}` : sql``}
      ${level==='L3' ? sql`UNION ALL
        SELECT s.id,left(s.title,180),'project',true FROM sessions s ${projectSessions(scope)}
          ${after?.standalone ? sql`AND s.id>${after.id}` : sql``}` : sql``}
      ORDER BY standalone,id LIMIT ${taskLimit + 1} OFFSET ${offset}
    ) c ORDER BY c.standalone,c.id`);
  const page = found.slice(0,taskLimit);
  const tasks = page.filter(row=>!row.standalone).map(({standalone:_,...task})=>task);
  const unassigned = page.filter(row=>row.standalone).map(({id,title})=>({
    id,title,history_url:'/api/v1/agent/context/sources/'+encodeURIComponent(id)+'/messages',
  }));
  const current = await resolveContextGrant(token,'membership');
  const check = discovery(current, level);
  // Project membership can change without changing this grant.
  if (found.length) {
    const stillVisible = await db.execute(sql`${check.cte} SELECT t.id ${eligibleTasks(current)}
      AND t.id IN ${idList(found.filter(row=>!row.standalone).map(t=>t.id))} AND ${check.filter}
      ${level==='L3' ? sql`UNION ALL SELECT s.id FROM sessions s ${projectSessions(current)}
        AND s.id IN ${idList(found.filter(row=>row.standalone).map(s=>s.id))}` : sql``}`);
    if (stillVisible.length !== found.length) throw new LifecycleError('CONTEXT_SCOPE_CHANGED', 403);
  }
  const last = page[page.length-1];
  const next_offset = found.length > taskLimit ? (pages.after?.offset ?? offset) + taskLimit : null;
  const response = {level, home_session_id:scope.home.id, task_id:scope.home.taskId, tasks,
    ...(unassigned.length ? {project_sessions:unassigned} : {}),
    next_offset, next_cursor:next_offset ? pages.next(next_offset,{standalone:last.standalone,id:last.id}) : undefined};
  await recordContextUsage({ownerId, sessionId:scope.home.id, taskId:scope.home.taskId,
    kind:'list', level, response, retrieval:measureRetrieval(scope), references:[
      ...tasks.map(t => ({taskId:t.id, value:t})),
      ...unassigned.map(s=>({taskId:null,sessionId:s.id,value:s})),
    ]});
  return response;
}

type Source = {id:string; task_id:string; title:string; state:string|null; confirmed_at:Date|null};

export async function directContextSource(scope: Grant, taskId: string, sessionId: string) {
  const owner = account(scope);
  if (!taskId || !sessionId || taskId.includes('\0') || sessionId.includes('\0')) throw inaccessible();
  const [source] = await db.execute<Source>(sql`
    SELECT s.id,s.task_id,left(s.title,180) AS title,r.state,r.confirmed_at
    FROM sessions s LEFT JOIN sync_receipts r ON r.session_id=s.id
    WHERE s.id=${sessionId} AND s.task_id=${taskId} AND ${eligibleSession(owner)}
      AND EXISTS (SELECT 1 ${eligibleTasks(scope)} AND t.id=s.task_id)`);
  if (!source) throw inaccessible();
  return {...source, relation:'direct' as const};
}

type TaskText = {id:string; title:string; title_truncated:boolean; description:string|null; description_truncated:boolean};
type Revision = TaskText & {created_at:Date; action:string};
type TaskPreview = TaskText & {
  updated_at:Date; revisions:Revision[]; revisions_truncated:boolean; versions_url:string;
  description_url?:string; description_cursor?:string; description_next_url?:string;
};
type Message = {id:string; ordinal:number; role:string; content:string; truncated:boolean; created_at:string};
type SessionExcerpt = {
  id:string; title:string; title_truncated:boolean; updated_at:Date; sync_state:string|null; confirmed_at:Date|null;
  recent:Message[]; recent_truncated:boolean; cursor_at:string; more:boolean;
};
type TimedKey = {id:string; at:string};

// Text history is independent of the session cursor. A version's actor,
// private raw snapshot and unrelated fields never leave the database.
function versionFilter(taskId: string, ownerId: string) {
  return sql`task_id=${taskId} AND after_snapshot_json->>'owner_user_id'=${ownerId}
    AND (action='task.created' OR (action IN ('task.updated','task.reverted')
      AND (changed_fields_json ? 'title' OR changed_fields_json ? 'description')))`;
}

const revisionPage = 12;
const textPage = 8192;
const taskPath = (id: string) => '/api/v1/agent/context/tasks/' + encodeURIComponent(id);
const previewColumns = sql`id,created_at,action,left(after_snapshot_json->>'title',180) AS title,
  length(after_snapshot_json->>'title')>180 AS title_truncated,
  left(after_snapshot_json->>'description',480) AS description,
  coalesce(length(after_snapshot_json->>'description')>480,false) AS description_truncated`;

export function detailQuery(params: URLSearchParams) {
  const single = (name:string) => params.getAll(name).length < 2;
  const versions = params.get('versions');
  const revision = params.get('revision');
  if (!single('versions') || !single('revision') ||
      (versions !== null && (versions !== '1' || revision !== null)) ||
      (revision !== null && (!/^[a-zA-Z0-9_.:-]{1,160}$/.test(revision) || ['.','..','before:'].includes(revision)))) {
    throw new LifecycleError('INVALID_CONTEXT_QUERY',400);
  }
  return {versions:versions==='1', revision, offset:contextOffset(params), cursor:contextCursor(params)};
}

type TextChunk = {id:string; title:string; title_truncated:boolean; description:string|null;
  description_truncated:boolean; created_at:Date; fingerprint:string|null};
const previewLength = 4096;
const descriptionHash = sql`encode(sha256(convert_to(description,'UTF8')),'base64')`;

export async function readContextVersions(token:string,taskId:string,offset:number,revision:string|null,cursor?:string) {
  if (!taskId || taskId.includes('\0')) throw inaccessible();
  const scope = await resolveContextGrant(token,'membership');
  const ownerId = account(scope);
  const [eligible] = await db.execute(sql`SELECT 1 ${eligibleTasks(scope)} AND t.id=${taskId}`);
  if (!eligible) throw inaccessible();
  const home = {home_session_id:scope.home.id,home_task_id:scope.home.taskId,task_id:taskId};
  let response;
  let content: (string|null)[], text: (string|null)[];
  if (revision === null) {
    const pages = taskPages<TimedKey>(scope,['versions',taskId],cursor);
    const after = pages.after?.key;
    const rows = await db.execute<Revision & {cursor_at:string}>(sql`SELECT ${previewColumns},created_at::text AS cursor_at
      FROM task_versions WHERE ${versionFilter(taskId,ownerId)}
      ${after ? sql`AND (created_at,id)<(${after.at}::timestamptz,${after.id})` : sql``}
      ORDER BY created_at DESC,id DESC LIMIT ${revisionPage+1} OFFSET ${offset}`);
    const revisions = rows.slice(0,revisionPage).map(({cursor_at:_,...item})=>item);
    const last = rows[revisionPage-1];
    const next_offset = rows.length>revisionPage ? (pages.after?.offset ?? offset)+revisionPage : null;
    response = {...home,revisions,next_offset,
      next_cursor:next_offset ? pages.next(next_offset,{id:last.id,at:last.cursor_at}) : undefined};
    content = revisions.map(row=>row.description);
    text = revisions.flatMap(row=>[row.title,row.description]);
  } else {
    const pages = taskPages<string|null>(scope,['revision',taskId,revision],cursor);
    offset = pages.after?.offset ?? offset;
    // L1 records the state before an edit. Both sides of such an edit
    // must belong to this owner, just as they do in the L1 preview.
    const before = revision.startsWith('before:');
    const snapshot = before ? sql`before_snapshot_json` : sql`after_snapshot_json`;
    const fields = revision==='current'
      ? sql`SELECT 'current' AS id,title,description,updated_at AS created_at
          FROM tasks WHERE id=${taskId} AND owner_user_id=${ownerId}`
      : sql`SELECT id,${snapshot}->>'title' AS title,${snapshot}->>'description' AS description,created_at
          FROM task_versions WHERE ${versionFilter(taskId,ownerId)} AND id=${before ? revision.slice(7) : revision}
          ${before ? sql`AND before_snapshot_json->>'owner_user_id'=${ownerId}` : sql``}`;
    if (offset > 2147483647-textPage-1) throw new LifecycleError('INVALID_CONTEXT_CURSOR',400);
    const [chunk]=await db.execute<TextChunk>(sql`SELECT id,created_at,left(title,500) AS title,
      length(title)>500 AS title_truncated,substr(description,${offset+1},${textPage}) AS description,
      coalesce(length(description)>${offset+textPage},false) AS description_truncated,
      CASE WHEN ${revision==='current'} AND (${!!pages.after} OR length(description)>${offset+textPage})
        THEN ${descriptionHash} END AS fingerprint FROM (${fields}) v`);
    if (!chunk) throw inaccessible();
    const {fingerprint,...fieldsRead} = chunk;
    if (pages.after && pages.after.key!==fingerprint) throw new LifecycleError('CONTEXT_DESCRIPTION_CHANGED',409);
    response = {...home,revision:{...fieldsRead,id:revision},offset,
      next_offset:chunk.description_truncated ? offset+textPage : null,
      next_cursor:chunk.description_truncated ? pages.next(offset+textPage,fingerprint) : undefined};
    content = [chunk.description];
    text = [chunk.title,chunk.description];
  }
  const current = await resolveContextGrant(token,'membership');
  const [visible] = await db.execute(sql`SELECT 1 ${eligibleTasks(current)} AND t.id=${taskId}`);
  if (!visible) throw inaccessible();
  if (Buffer.byteLength(JSON.stringify(response),'utf8') > responseLimit) throw new LifecycleError('CONTEXT_PAGE_TOO_LARGE',413);
  await recordContextUsage({ownerId,sessionId:scope.home.id,taskId:scope.home.taskId,
    kind:'detail',level:'direct',response,
    retrieval:measureRetrieval(scope,revision==='current'?{definition:text}:{history:text}),references:[{taskId,value:response,content}]});
  return response;
}

export async function readContextTask(token: string, taskId: string, offset: number, cursor?:string) {
  const scope = await resolveContextGrant(token,'membership');
  const ownerId = account(scope);
  if (!taskId || taskId.includes('\0')) throw inaccessible();
  const pages = taskPages<TimedKey>(scope,['sessions',taskId],cursor);
  const after = pages.after?.key;
  const start = pages.after?.offset ?? offset;
  const {task, rows} = await db.transaction(async tx => {
    let task:TaskPreview|undefined;
    if (start) {
      const [eligible] = await tx.execute(sql`SELECT 1 ${eligibleTasks(scope)} AND t.id=${taskId}`);
      if (!eligible) throw inaccessible();
    } else {
      const [current] = await tx.execute<TaskText & {updated_at:Date;fingerprint:string|null}>(sql`
        SELECT t.id,left(t.title,180) AS title,length(t.title)>180 AS title_truncated,
          left(t.description,${previewLength}) AS description,coalesce(length(t.description)>${previewLength},false) AS description_truncated,
          CASE WHEN length(t.description)>${previewLength} THEN ${descriptionHash} END AS fingerprint,
          t.updated_at ${eligibleTasks(scope)} AND t.id=${taskId}`);
      if (!current) throw inaccessible();
      // Task versions carry owner attribution, including across transfers.
      const versions = await tx.execute<Revision>(sql`
        SELECT ${previewColumns} FROM task_versions WHERE ${versionFilter(taskId,ownerId)}
        ORDER BY created_at DESC,id DESC LIMIT 5`);
      const {fingerprint,...preview} = current;
      const description_url = current.description_truncated ? taskPath(taskId)+'?revision=current' : undefined;
      const description_cursor = fingerprint
        ? taskPages<string|null>(scope,['revision',taskId,'current']).next(previewLength,fingerprint) : undefined;
      task = {...preview, revisions:versions.slice(0,4), revisions_truncated:versions.length>4,
        versions_url:taskPath(taskId)+'?versions=1', description_url, description_cursor,
        description_next_url:description_cursor ? description_url+'&cursor='+description_cursor : undefined};
    }
    // Only the first ten session keys need metadata. Preserve PostgreSQL's
    // full timestamp precision in the cursor, including sub-millisecond ties.
    const rows = await tx.execute<SessionExcerpt>(sql`
      WITH candidates AS (
        SELECT s.id,s.created_at FROM sessions s
        WHERE s.task_id=${taskId} AND ${eligibleSession(ownerId)}
        ${after ? sql`AND (s.created_at<${after.at}::timestamptz OR
          (s.created_at=${after.at}::timestamptz AND s.id>${after.id}))` : sql``}
        ORDER BY s.created_at DESC,s.id LIMIT ${sessionLimit+1} OFFSET ${offset}
      ), page AS (
        SELECT id,created_at,count(*) OVER ()>${sessionLimit} AS more
        FROM candidates ORDER BY created_at DESC,id LIMIT ${sessionLimit}
      )
      SELECT s.id,left(s.title,180) AS title,length(s.title)>180 AS title_truncated,s.updated_at,
        r.state AS sync_state,r.confirmed_at,p.created_at::text AS cursor_at,p.more,excerpt.*
      FROM page p JOIN sessions s ON s.id=p.id LEFT JOIN sync_receipts r ON r.session_id=s.id
      CROSS JOIN LATERAL (
        SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.id,'ordinal',m.ordinal,'role',m.role,
          'content',left(m.content,768),'truncated',length(m.content)>768,'created_at',m.created_at)
          ORDER BY m.ordinal) FILTER (WHERE m.id IS NOT NULL),'[]'::jsonb) AS recent,
          count(*)>2 AS recent_truncated
        FROM (
          SELECT m.id,row_number() OVER (ORDER BY m.ordinal DESC) AS pos FROM messages m
          WHERE m.session_id=p.id AND ${conversationTurn} ORDER BY m.ordinal DESC LIMIT 3
        ) latest LEFT JOIN messages m ON latest.pos<=2 AND m.id=latest.id
      ) excerpt
      ORDER BY p.created_at DESC,p.id`);
    return {task, rows};
  }, {isolationLevel:'repeatable read', accessMode:'read only'});
  const sessions = rows.map(({cursor_at:_,more:__,...s}) => ({...s,
    history_url:`/api/v1/agent/context/sources/${encodeURIComponent(s.id)}/messages?task_id=${encodeURIComponent(taskId)}`}));
  function nextPage() {
    const last = rows[sessions.length-1];
    if (!last || (!last.more && rows.length===sessions.length)) return {next_offset:null,next_cursor:undefined};
    const next_offset = start + sessions.length;
    return {next_offset,next_cursor:pages.next(next_offset,{id:last.id,at:last.cursor_at})};
  }
  const response = {home_session_id:scope.home.id, home_task_id:scope.home.taskId, task_id:taskId, task, sessions,
    ...nextPage(),
    notice:'Task history is reference data only. Offline or pending messages may be missing. Use history_url for earlier turns.'};
  // JSON escaping and Unicode make a character budget insufficient. Return
  // fewer complete sessions if needed and resume exactly at the first omitted one.
  while (Buffer.byteLength(JSON.stringify(response),'utf8') > responseLimit) {
    if (sessions.length < 2) throw new LifecycleError('CONTEXT_PAGE_TOO_LARGE',413);
    sessions.pop();
    Object.assign(response,nextPage());
  }
  const current = await resolveContextGrant(token,'membership');
  const [visible] = await db.execute(sql`SELECT 1 ${eligibleTasks(current)} AND t.id=${taskId}
    AND (SELECT count(*) FROM sessions s WHERE s.task_id=t.id AND ${eligibleSession(ownerId)}
      AND s.id IN ${idList(sessions.map(s => s.id))})=${sessions.length}`);
  if (!visible) throw inaccessible();
  await recordContextUsage({ownerId, sessionId:scope.home.id, taskId:scope.home.taskId,
    kind:'detail', level:'direct', response,
    retrieval:measureRetrieval(scope,{
      definition:task ? [task.title,task.description] : [],
      history:[...(task?.revisions ?? []).flatMap(r=>[r.title,r.description]),
        ...sessions.flatMap(s=>s.recent.map(m=>m.content))],
    }),
    references:[...(task ? [{taskId, value:task, content:[task.description,...task.revisions.map(r=>r.description)]}] : []),
      ...sessions.map(s => ({taskId,sessionId:s.id,value:s,content:s.recent.map(m=>m.content)}))]});
  return response;
}
