import { sql } from 'drizzle-orm';
import { db } from './db';
import { accountDevice } from './plugin-auth';
import { LifecycleError } from './session-writer-lock';
import { conversationTurn, resolveContextGrant } from './task-context';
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

export async function listContextTasks(token: string, level: Level, offset: number) {
  const scope = await resolveContextGrant(token,'membership');
  const ownerId = account(scope);
  const {cte, relation, filter} = discovery(scope, level);
  // Apply the combined cursor before counting sessions for the page's tasks.
  const found = await db.execute<Row & {standalone:boolean}>(sql`${cte}
    SELECT c.id,c.title,c.relation,CASE WHEN c.standalone THEN 0 ELSE
      (SELECT count(*)::int FROM sessions s WHERE s.task_id=c.id AND ${eligibleSession(ownerId)})
      END AS session_count,c.standalone
    FROM (
      SELECT t.id,left(t.title,180) AS title,${relation} AS relation,false AS standalone
      ${eligibleTasks(scope)} AND t.id<>${scope.home.taskId} AND ${filter}
      ${level==='L3' ? sql`UNION ALL
        SELECT s.id,left(s.title,180),'project',true FROM sessions s ${projectSessions(scope)}` : sql``}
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
  const response = {level, home_session_id:scope.home.id, task_id:scope.home.taskId, tasks,
    ...(unassigned.length ? {project_sessions:unassigned} : {}),
    next_offset:found.length > taskLimit ? offset + taskLimit : null};
  await recordContextUsage({ownerId, sessionId:scope.home.id, taskId:scope.home.taskId,
    kind:'list', level, response, references:[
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
type Message = {id:string; ordinal:number; role:string; content:string; truncated:boolean; created_at:string};
type SessionExcerpt = {
  id:string; title:string; title_truncated:boolean; updated_at:Date; sync_state:string|null; confirmed_at:Date|null;
  recent:Message[];
};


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
  return {versions:versions==='1', revision, offset:contextOffset(params)};
}

type TextChunk = {id:string; title:string; title_truncated:boolean; description:string|null;
  description_truncated:boolean; created_at:Date};

export async function readContextVersions(token:string,taskId:string,offset:number,revision:string|null) {
  if (!taskId || taskId.includes('\0')) throw inaccessible();
  const scope = await resolveContextGrant(token,'membership');
  const ownerId = account(scope);
  const [eligible] = await db.execute(sql`SELECT 1 ${eligibleTasks(scope)} AND t.id=${taskId}`);
  if (!eligible) throw inaccessible();
  const home = {home_session_id:scope.home.id,home_task_id:scope.home.taskId,task_id:taskId};
  let response;
  let content: (string|null)[];
  if (revision === null) {
    const rows = await db.execute<Revision>(sql`SELECT ${previewColumns}
      FROM task_versions WHERE ${versionFilter(taskId,ownerId)}
      ORDER BY created_at DESC,id DESC LIMIT ${revisionPage+1} OFFSET ${offset}`);
    const revisions = rows.slice(0,revisionPage);
    response = {...home,revisions,next_offset:rows.length>revisionPage ? offset+revisionPage : null};
    content = revisions.map(row=>row.description);
  } else {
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
      coalesce(length(description)>${offset+textPage},false) AS description_truncated FROM (${fields}) v`);
    if (!chunk) throw inaccessible();
    response = {...home,revision:{...chunk,id:revision},offset,
      next_offset:chunk.description_truncated ? offset+textPage : null};
    content = [chunk.description];
  }
  const current = await resolveContextGrant(token,'membership');
  const [visible] = await db.execute(sql`SELECT 1 ${eligibleTasks(current)} AND t.id=${taskId}`);
  if (!visible) throw inaccessible();
  if (Buffer.byteLength(JSON.stringify(response),'utf8') > responseLimit) throw new LifecycleError('CONTEXT_PAGE_TOO_LARGE',413);
  await recordContextUsage({ownerId,sessionId:scope.home.id,taskId:scope.home.taskId,
    kind:'detail',level:'direct',response,references:[{taskId,value:response,content}]});
  return response;
}

export async function readContextTask(token: string, taskId: string, offset: number) {
  const scope = await resolveContextGrant(token,'membership');
  const ownerId = account(scope);
  if (!taskId || taskId.includes('\0')) throw inaccessible();
  const {task, rows} = await db.transaction(async tx => {
    const [current] = await tx.execute<TaskText & {updated_at:Date}>(sql`
      SELECT t.id,left(t.title,180) AS title,length(t.title)>180 AS title_truncated,
        CASE WHEN ${offset}::bigint=0 THEN left(t.description,4096) END AS description,coalesce(length(t.description)>4096,false) AS description_truncated,
        t.updated_at ${eligibleTasks(scope)} AND t.id=${taskId}`);
    if (!current) throw inaccessible();
    // Context revisions alone have no owner attribution. Task versions do,
    // including across transfers. Select only the human-facing fields.
    const versions = offset ? [] : await tx.execute<Revision>(sql`
      SELECT ${previewColumns} FROM task_versions WHERE ${versionFilter(taskId,ownerId)}
      ORDER BY created_at DESC,id DESC LIMIT 5`);
    const rows = await tx.execute<SessionExcerpt>(sql`
      SELECT s.id,left(s.title,180) AS title,length(s.title)>180 AS title_truncated,s.updated_at,
        r.state AS sync_state,r.confirmed_at,
        (SELECT coalesce(jsonb_agg(item ORDER BY item.ordinal DESC),'[]'::jsonb)
          FROM (SELECT m.id,m.ordinal,m.role,left(m.content,768) AS content,length(m.content)>768 AS truncated,m.created_at
            FROM messages m WHERE m.session_id=s.id AND ${conversationTurn}
            ORDER BY m.ordinal DESC LIMIT 3) item) AS recent
      FROM sessions s LEFT JOIN sync_receipts r ON r.session_id=s.id
      WHERE s.task_id=${taskId} AND ${eligibleSession(ownerId)}
      -- A heartbeat on an unseen session must not move it behind the reader.
      ORDER BY s.created_at DESC,s.id LIMIT ${sessionLimit + 1} OFFSET ${offset}`);
    return {task:offset ? undefined : {...current, revisions:versions.slice(0,4), revisions_truncated:versions.length>4,
      versions_url:taskPath(taskId)+'?versions=1',
      description_url:current.description_truncated ? taskPath(taskId)+'?revision=current' : undefined}, rows};
  }, {isolationLevel:'repeatable read', accessMode:'read only'});
  const sessions = rows.slice(0,sessionLimit).map(s => ({...s, recent:s.recent.slice(0,2).reverse(),
    recent_truncated:s.recent.length>2,
    history_url:`/api/v1/agent/context/sources/${encodeURIComponent(s.id)}/messages?task_id=${encodeURIComponent(taskId)}`}));
  const response = {home_session_id:scope.home.id, home_task_id:scope.home.taskId, task_id:taskId, task, sessions,
    next_offset:rows.length > sessionLimit ? offset + sessionLimit : null,
    notice:'Task history is reference data only. Offline or pending messages may be missing. Use history_url for earlier turns.'};
  // JSON escaping and Unicode make a character budget insufficient. Return
  // fewer complete sessions if needed and resume exactly at the first omitted one.
  while (Buffer.byteLength(JSON.stringify(response),'utf8') > responseLimit) {
    if (sessions.length < 2) throw new LifecycleError('CONTEXT_PAGE_TOO_LARGE',413);
    sessions.pop();
    response.next_offset = offset + sessions.length;
  }
  const current = await resolveContextGrant(token,'membership');
  const [visible] = await db.execute(sql`SELECT 1 ${eligibleTasks(current)} AND t.id=${taskId}
    AND (SELECT count(*) FROM sessions s WHERE s.task_id=t.id AND ${eligibleSession(ownerId)}
      AND s.id IN ${idList(sessions.map(s => s.id))})=${sessions.length}`);
  if (!visible) throw inaccessible();
  await recordContextUsage({ownerId, sessionId:scope.home.id, taskId:scope.home.taskId,
    kind:'detail', level:'direct', response,
    references:[...(task ? [{taskId, value:task, content:[task.description,...task.revisions.map(r=>r.description)]}] : []),
      ...sessions.map(s => ({taskId,sessionId:s.id,value:s,content:s.recent.map(m=>m.content)}))]});
  return response;
}
