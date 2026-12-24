import { createHash } from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { createId } from './auth';
import { activeProjectRemotes, curatedProjectField, matchProjectDefinition, type ProjectDefinition } from './project-identity';
import { eligibleWorkspace, resolveWorkspaceKeys, workspaceRootKey, LOCAL_DISK } from './workspace-keys';
import { events, sessions } from './schema';
import { visibleSessionsFilter } from './session-access';
import type { LifecycleTx } from './session-writer-lock';
import type { UiActor } from './ui-auth';

type Definition = ProjectDefinition & { name:string; key:string; owner:string|null; maintenanceDevice?:string|null };
type Subject = {
  id:string; owner:string|null; admin:boolean; title:string; task_id:string|null; device_id:string|null;
  agent:string|null; blocked:string|null; cleared:boolean; parent:string|null;
  tagged:string[]; depth:number|null; launch:string|null;
};
type Hints = { project_key?:string; workspace_keys?:string[]; instanceId?:string };
type Choice = { id:string; project_id:string; revision:string };
const digest = (data:unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

async function definitions(tx:LifecycleTx, userId:string, admin:boolean, lock:boolean) {
  const rows=await tx.execute<{
    id:string; name:string; key:string; owner:string|null; aliases:string[]; maintenance_device_id:string|null;
    remotes:unknown; clocks:unknown; workspaces:ProjectDefinition['workspaces'];
  }>(sql`SELECT p.id,p.display_name AS name,p.canonical_key AS key,p.owner_user_id AS owner,
      p.maintenance_device_id,p.git_remotes_json AS remotes,p.sync_clock_json AS clocks,
      ARRAY(SELECT alias_key FROM project_aliases WHERE project_id=p.id ORDER BY alias_key) AS aliases,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('directory',directory,'deviceId',device_id,
        'deviceKind',device_kind) ORDER BY id) FROM project_workspaces WHERE project_id=p.id),'[]') AS workspaces
    FROM projects p WHERE NOT p.archived AND (${admin} OR p.owner_user_id=${userId})
    ORDER BY p.id ${lock ? sql`FOR SHARE OF p` : sql``}`);
  return rows.map(row => ({
    id:row.id, name:row.name, key:row.key, owner:row.owner, maintenanceDevice:row.maintenance_device_id,
    remotes:activeProjectRemotes({canonicalKey:row.key,gitRemotesJson:row.remotes,syncClockJson:row.clocks},row.aliases),
    workspaces:row.workspaces,
    curatedRemotes:curatedProjectField(row.clocks,'git_remotes'),
    curatedWorkspaces:curatedProjectField(row.clocks,'workspaces'),
  }));
}

// Only an owner can supply evidence for their own private recordings. An
// administrator can classify an unowned import without claiming it. A role,
// a task title or a Rules-only link never establishes a project on its own.
async function subjects(tx:LifecycleTx, actor:UiActor, ids?:string[]) {
  const where=and(visibleSessionsFilter(actor),actor.isAdmin ? undefined : eq(sessions.ownerUserId,actor.userId),
    eq(sessions.archived,false),isNull(sessions.projectId),ids && inArray(sessions.id,ids));
  if (ids) {
    // The approval fence and changes to task bindings also lock this row.
    await tx.select({id:sessions.id}).from(sessions).where(where).orderBy(sessions.id).for('update');
  }
  return tx.execute<Subject>(sql`
    WITH RECURSIVE available AS (
      SELECT id,owner_user_id,task_id,title,device_id,agent_name,class,mode,public,sync_clock_json
      FROM sessions WHERE ${where}
    ), path AS (
      SELECT s.id AS sid,t.id,t.parent_id,t.owner_user_id,0 AS depth
      FROM available s JOIN tasks t ON t.id=s.task_id AND t.owner_user_id IS NOT DISTINCT FROM s.owner_user_id
      UNION ALL
      SELECT a.sid,t.id,t.parent_id,t.owner_user_id,a.depth+1 FROM path a
        JOIN tasks t ON t.id=a.parent_id AND t.owner_user_id=a.owner_user_id
      WHERE a.depth<31 AND NOT EXISTS(SELECT 1 FROM task_context_policies x WHERE x.task_id=a.id)
    ), tags AS (
      SELECT DISTINCT ON (sid) sid,depth,coalesce(array_agg(tp.project_id ORDER BY tp.project_id)
        FILTER (WHERE tp.is_primary),array_agg(tp.project_id ORDER BY tp.project_id)) AS ids
      FROM path a JOIN task_projects tp ON tp.task_id=a.id
      GROUP BY sid,depth ORDER BY sid,depth
    ), launch AS (
      SELECT a.sid,b.launch_key FROM path a JOIN task_context_policies b ON b.task_id=a.id
        AND b.owner_user_id=a.owner_user_id AND b.enabled AND b.launch_key IS NOT NULL
      WHERE EXISTS(SELECT 1 FROM connection_sessions c JOIN plugin_instances i ON c.instance_id=i.id
        WHERE c.session_id=a.sid AND c.purpose='upload' AND b.instance_ids ? c.instance_id
          AND i.owner_user_id=a.owner_user_id AND NOT i.revoked)
    )
    SELECT s.id,s.owner_user_id AS owner,coalesce(u.is_admin,false) AS admin,
      s.title,s.task_id,s.device_id,s.agent_name AS agent,
      CASE WHEN s.class='group' THEN 'Shared group chat'
           WHEN s.public THEN 'Public recording'
           WHEN s.mode='locked' THEN 'Locked recording'
           WHEN EXISTS(SELECT FROM approval_questions q WHERE q.session_id=s.id
             AND q.state IN ('open','clarification','answered','claimed')) THEN 'Pending approval'
      END AS blocked,
      s.sync_clock_json ? 'project_id' AS cleared, p.project_id AS parent,
      coalesce(tags.ids,'{}'::text[]) AS tagged,tags.depth,launch.launch_key AS launch
    FROM available s LEFT JOIN users u ON u.id=s.owner_user_id
      LEFT JOIN tags ON tags.sid=s.id LEFT JOIN launch ON launch.sid=s.id
      LEFT JOIN session_spawns spawn ON spawn.child_id=s.id
      LEFT JOIN session_continuations cont ON cont.destination_id=s.id AND cont.owner_user_id=s.owner_user_id
      LEFT JOIN sessions p ON p.id=coalesce(spawn.parent_id,cont.source_id)
        AND p.owner_user_id=s.owner_user_id AND p.class<>'group' AND NOT p.archived AND NOT p.public AND p.mode<>'locked'
    ORDER BY s.id DESC`);
}

const compatible = (row:Subject, project:Definition) =>
  project.maintenanceDevice
    ? project.owner!==null && project.owner===row.owner && project.maintenanceDevice===row.device_id
    : project.owner===row.owner || (project.owner===null && row.admin);

// Only classify an explicit local maintenance intent. A task about cloud
// storage, a Windows app or a software project's memory use needs review.
export function isMaintenanceTask(title:string) {
  const external=/\b(?:s3|azure|gcs|cloud|remote|nas|network share|server|repository|github|api|database|web ?app|app(?:lication)?s?|plugin|codebase|library|algorithm)\b/i;
  const subject=/\b(?:computers?|devices?|system|pc|laptop|workstation|desktop|windows|linux|macos|ubuntu|disks?|drives?|ssd|storage|volumes?|partitions?|memory|ram|cpu|gpu|drivers?|firmware|os|filesystems?)\b/i;
  const action=/\b(?:maintenance|maintainance|maintain|o+ptimi[sz]\w*|clean(?:up|ing)?|tidy|manag(?:e|ing|ement)|free(?:ing)?|reclaim\w*|usage|space|health|diagnos\w*|repair\w*|defrag\w*|troubleshoot\w*|upgrad\w*|updat\w*|performance|backup\w*|back up|slow|full|tun(?:e|ing))\b/i;
  return !external.test(title) && subject.test(title) && action.test(title);
}

export function suggestProject(row:Subject, catalog:Definition[], hints:Hints={}) {
  const observed=hints.workspace_keys!==undefined;
  let eligible=catalog.filter(p=>compatible(row,p));
  const maintenance=eligible.find(p=>p.maintenanceDevice);
  let localDisk=false;
  let directory='';
  if (observed) {
    const disk=maintenance && hints.instanceId && workspaceRootKey(hints.instanceId,LOCAL_DISK);
    localDisk=!!disk && hints.workspace_keys!.includes(disk);
    const path=hints.instanceId && row.device_id ?
      resolveWorkspaceKeys(eligible,hints.instanceId,row.device_id,hints.workspace_keys!.filter(k=>k!==disk)) : null;
    if (path===null) return {project_id:null,reason:'Workspace list changed',candidates:[] as string[]};
    directory=path;
    eligible=eligible.map(p=>({...p,workspaces:p.workspaces.filter(ws=>
      ws.deviceId===row.device_id && !!eligibleWorkspace(ws,p.curatedWorkspaces))}))
      .filter(p=>!p.curatedWorkspaces || (directory && matchProjectDefinition([p],{deviceId:row.device_id,directory}).id));
  }
  const allowed=new Set(eligible.map(p=>p.id));
  const remote=hints.project_key || row.launch;
  const match=remote || directory ? matchProjectDefinition(eligible,{remotes:remote ? [remote.slice(4)] : [],
    deviceId:row.device_id,directory}) : {id:null,matchedBy:null,candidates:[]};
  const sets:string[][]=[];
  const labels:string[]=[];
  if (row.tagged.length) {
    sets.push(row.tagged);
    labels.push(row.depth ? 'Parent task' : 'Task project');
  }
  if (row.parent) { sets.push([row.parent]); labels.push('Parent session'); }
  if (match.candidates.length) {
    sets.push(match.candidates);
    labels.push(match.matchedBy==='workspace' ? 'Directory' : match.matchedBy==='both' ? 'Remote and directory' : 'Git remote');
  }
  const candidates=[...new Set(sets.flat())].filter(id=>allowed.has(id)).sort();
  const common=candidates.filter(id=>sets.every(ids=>ids.includes(id)));
  let reason=labels.join(' · ');
  let project_id:string|null=null;
  if (row.cleared) reason='Previously cleared';
  else if ((remote || directory) && !match.id) reason=match.candidates.length ? 'Ambiguous workspace or remote' : 'No matching definition';
  else if (!sets.length && localDisk && maintenance && !remote && !directory && !row.blocked
    && isMaintenanceTask(row.title)) {
    // Full-drive coverage is a last resort. Never guess between checkouts or
    // turn an unrelated task into computer maintenance based on its CWD.
    reason='Local device maintenance';
    project_id=maintenance.id;
    candidates.push(maintenance.id);
  }
  else if (!sets.length) reason='No project evidence';
  else if (common.length!==1) reason=common.length ? 'Multiple matches' : 'Conflicting or unavailable project';
  else if (row.tagged.some(id=>!allowed.has(id))) reason='Unavailable task project';
  else if (!row.blocked) project_id=common[0];
  return {project_id,reason,candidates};
}

async function review(tx:LifecycleTx, actor:UiActor, ids?:string[], hints?:Hints) {
  const rows=await subjects(tx,actor,ids);
  const catalog=await definitions(tx,actor.userId,actor.isAdmin,!!ids);
  const version=digest(catalog);
  const items=rows.map(row=>{
    const {id,title,task_id,device_id,agent,blocked}=row;
    const suggestion=suggestProject(row,catalog,hints);
    const maintenance_project_id=catalog.find(p=>p.maintenanceDevice && compatible(row,p))?.id ?? null;
    return {id,title,task_id,device_id,agent,blocked,maintenance_project_id,...suggestion,
      revision:digest([actor.userId,version,row,suggestion])};
  });
  return {catalog,rows,items};
}

export async function assignmentReview(tx:LifecycleTx, actor:UiActor) {
  const {catalog,items}=await review(tx,actor);
  return {projects:catalog.map(({id,name,key,maintenanceDevice})=>({id,name,key,maintenance_device_id:maintenanceDevice ?? null})).sort((a,b)=>a.name.localeCompare(b.name)),sessions:items};
}

async function assign(tx:LifecycleTx, row:Subject, projectId:string, actor:string, reason:string) {
  const now=new Date();
  const clock=JSON.stringify({project_id:{at:now.toISOString(),device:actor.startsWith('plugin:') ? row.device_id : 'web'}});
  const [saved]=await tx.update(sessions).set({projectId,updatedAt:now,
    syncClockJson:sql`${sessions.syncClockJson} || ${clock}::jsonb`})
    .where(and(eq(sessions.id,row.id),isNull(sessions.projectId),eq(sessions.archived,false)))
    .returning({id:sessions.id});
  if (!saved) return false;
  await tx.insert(events).values({id:createId('evt'),sessionId:row.id,actor,action:'session.project_assigned',
    detailsJson:{project_id:projectId,task_id:row.task_id,reason}});
  return true;
}

export async function applyAssignments(tx:LifecycleTx,actor:UiActor, choices:Choice[],suggested:boolean) {
  const {catalog,rows,items}=await review(tx,actor,choices.map(c=>c.id));
  const assigned:string[]=[],skipped:string[]=[];
  for (const choice of choices) {
    const row=rows.find(item=>item.id===choice.id);
    const item=items.find(item=>item.id===choice.id);
    const project=catalog.find(p=>p.id===choice.project_id);
    if (!row || !item || !project || item.blocked || item.revision!==choice.revision ||
        !compatible(row,project) || (suggested && item.project_id!==project.id) ||
        !await assign(tx,row,project.id,'ui:'+actor.userId,suggested ? item.reason : 'Manual selection')) {
      skipped.push(choice.id);
    } else assigned.push(choice.id);
  }
  return {assigned,skipped};
}

// Called after checking the device and registering the actual task, spawn
// or continuation. Never treat a repository or path hint as a grant.
export async function assignNewSession(tx:LifecycleTx,owner:string,instanceId:string,id:string,hints:Hints) {
  const [user]=await tx.execute<{admin:boolean}>(sql`SELECT is_admin AS admin FROM users WHERE id=${owner}`);
  if (!user) return;
  const actor:UiActor={kind:'user',userId:owner,isAdmin:user.admin,displayName:''};
  const {rows,items}=await review(tx,actor,[id],{...hints,instanceId});
  if (rows[0]?.owner!==owner || !items[0]?.project_id) return;
  const projectId=items[0].project_id;
  if (!await assign(tx,rows[0],projectId,'plugin:'+instanceId,items[0].reason)) return;
  // Pin only an auto-created, paired maintenance task. This makes the
  // device constraint effective on the next continuation. A resumed task
  // or a prior human edit must never be reclassified by a new session.
  if (projectId===items[0].maintenance_project_id && rows[0].task_id) {
    await tx.execute(sql`INSERT INTO task_projects(task_id,project_id,is_primary)
      SELECT t.id,${projectId},true FROM tasks t JOIN sessions s ON s.task_id=t.id
      WHERE t.id=${rows[0].task_id} AND s.id=${id} AND t.external_key=s.external_key
        AND NOT EXISTS(SELECT FROM sessions other WHERE other.task_id=t.id AND other.id<>s.id)
        AND NOT EXISTS(SELECT FROM task_projects tp WHERE tp.task_id=t.id)
        AND NOT EXISTS(SELECT FROM task_versions v WHERE v.task_id=t.id
          AND v.action IN ('task.project_linked','task.project_unlinked','task.project_updated'))
      ON CONFLICT DO NOTHING`);
  }
  return projectId;
}
