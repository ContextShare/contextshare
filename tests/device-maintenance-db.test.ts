import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const base = process.env.PCP_TEST_DATABASE_URL || '';
const url = base && /test/i.test(new URL(base).pathname) ? new URL(base) : null;
if (url) {
  url.pathname += '_device_maintenance';
  process.env.DATABASE_URL = url.toString();
}

describe.skipIf(!url)('device maintenance projects (PostgreSQL)', () => {
  let raw: ReturnType<typeof postgres>;
  let db: typeof import('../src/lib/db').db;
  let local: string;
  let other: string;
  let browser: { sessionValue:string; csrfValue:string };
  const token = 'pcpi_' + '4'.repeat(64);
  const admin = { kind:'user' as const, userId:'other', displayName:'Other', isAdmin:true };
  const violation = {code:'23514'};
  const migration = () => readFile('drizzle/061_device_maintenance.sql','utf8');
  const request = (body:object, method='POST') => new NextRequest('https://pcp.test/api/v1/projects', {
    method, body:JSON.stringify(body), headers:{'Content-Type':'application/json',
      cookie:'__Host-pcp_session='+browser.sessionValue,'X-PCP-CSRF':browser.csrfValue},
  });
  const device = async (owner:string, id:string) => {
    const rows = await raw`SELECT id FROM projects WHERE owner_user_id=${owner} AND maintenance_device_id=${id}`;
    expect(rows).toHaveLength(1);
    return rows[0].id as string;
  };

  beforeAll(async()=>{
    const pg = postgres(base,{max:1,onnotice:()=>{}});
    const name=url!.pathname.slice(1);
    if (!(await pg`SELECT FROM pg_database WHERE datname=${name}`).length) await pg`CREATE DATABASE ${pg(name)}`;
    await pg.end();
    raw=postgres(url!.toString(),{onnotice:()=>{}});
    const {ensureDatabaseSchema}=await import('../src/lib/setup-schema');
    await ensureDatabaseSchema();
    db=(await import('../src/lib/db')).db;
    await raw`TRUNCATE users,projects,tasks,sessions,events,plugin_instances,task_versions CASCADE`;
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin)
      VALUES ('owner','https://id.test','one','One',false),('other','https://id.test','two','Two',true)`;
    browser=await (await import('../src/lib/web-session')).createWebSession('owner');
    await raw`INSERT INTO sessions(id,title,owner_user_id,device_id)
      VALUES ('legacy','Old recording','owner','workstation'),('spare','Second computer','owner','spare'),
      ('other','Other user','other','workstation'),('missing','Missing device','owner',null)`;
    // Simulate an upgrade. Both the original and rotated credentials predate the trigger.
    await raw`DROP TRIGGER pcp_register_device_project ON plugin_instances`;
    await raw`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,client_type,purpose,scope_session_id,revoked,created_at) VALUES
      ('old','owner','workstation','Old label','old','{}','plugin','upload',NULL,false,now()-interval '1 day'),
      ('new','owner','workstation','Current label','new','{}','helper','upload',NULL,false,now()),
      ('revoked','owner','removed','No project','removed','{}','plugin','upload',NULL,true,now()),
      ('manual','owner','manual','API client','manual','{}','manual','upload',NULL,false,now()),
      ('scoped','owner','once','One recording','once','{}','plugin','upload','legacy',false,now()),
      ('read','owner','read','Transcript','read','{}','plugin','resume',NULL,false,now())`;
    await raw.unsafe(await migration());
    local=await device('owner','workstation');
    await raw`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
      VALUES ('other','other','workstation','Current label','other','{}',now()+interval '1 day'),
      ('spare','owner','spare','Spare',${createHash('sha256').update(token).digest('hex')},'{"schema_version":1,"sync_enabled":true,"poll_seconds":30}',now()+interval '1 day')`;
    other=await device('other','workstation');
  },30000);
  afterAll(async()=>{await raw?.end();});

  it('backfills only account devices, enrolls new devices and keeps the same project through rotation',async()=>{
    expect(local).not.toBe(other);
    const [original]=await raw`SELECT * FROM projects WHERE id=${local}`;
    expect(original).toMatchObject({display_name:'Maintenance · Current label',git_remotes_json:[],archived:false});
    expect(original.canonical_key).toMatch(/^maintenance:/);
    expect(await raw`SELECT FROM projects WHERE maintenance_device_id IS NOT NULL`).toHaveLength(3);
    expect(await device('owner','spare')).not.toBe(local);
    expect(await raw`SELECT FROM sessions WHERE project_id IS NOT NULL`).toHaveLength(0);
    await raw`UPDATE projects SET display_name='My workstation' WHERE id=${local}`;
    await raw`UPDATE plugin_instances SET revoked=true WHERE id IN ('old','new')`;
    await Promise.all(['first','second'].map(id=>raw`
      INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config)
      VALUES (${id},'owner','workstation','Re-enrolled',${id},'{}')`));
    await raw.unsafe(await migration());
    expect(await device('owner','workstation')).toBe(local);
    expect((await raw`SELECT display_name FROM projects WHERE id=${local}`)[0].display_name).toBe('My workstation');
    await raw`UPDATE plugin_instances SET revoked=false WHERE id='revoked'`;
    expect(await device('owner','removed')).not.toBe(local);
  });

  it('requires a local signal and maintenance intent, leaving software work and ambiguous paths alone',async()=>{
    const {suggestProject}=await import('../src/lib/project-assignment');
    const {workspaceRootKey,LOCAL_DISK}=await import('../src/lib/workspace-keys');
    const catalog=[{id:local,name:'My workstation',key:'maintenance:office',owner:'owner',
      maintenanceDevice:'workstation',workspaces:[],remotes:[]}];
    const subject={id:'local',owner:'owner',admin:false,title:'Storage management',task_id:null,device_id:'workstation',
      agent:'codex',blocked:null,cleared:false,parent:null,tagged:[],depth:null,launch:null};
    const hints={instanceId:'new',workspace_keys:[workspaceRootKey('new',LOCAL_DISK)]};
    for (const title of ['Windows system optimization','Windows system ooptimization','Computer maintenance',
      'Storage management','Free disk space','Clean up my laptop','Update GPU drivers']) {
      expect(suggestProject({...subject,title},catalog,hints).project_id,title).toBe(local);
    }
    for (const title of ['Weekly planning','Windows app update','Optimize remote storage',
      'Cloud storage management','Clean up database disk usage','Update the plugin on Windows']) {
      expect(suggestProject({...subject,title},catalog,hints).project_id,title).toBeNull();
    }
    for (const change of [{blocked:'Pending approval'},{cleared:true},{device_id:'spare'},{owner:'other'}]) {
      expect(suggestProject({...subject,...change},catalog,hints).project_id).toBeNull();
    }
    expect(suggestProject(subject,catalog,{}).project_id).toBeNull();
    expect(suggestProject(subject,catalog,{...hints,workspace_keys:[]}).project_id).toBeNull();
    const stale={...hints,workspace_keys:[...hints.workspace_keys,workspaceRootKey('new','/other')]};
    expect(suggestProject(subject,catalog,stale).project_id).toBeNull();
  });

  it('restricts workspace and alias APIs as well as raw imports, preserving name and description edits',async()=>{
    const opts={params:{id:local}};
    const {GET,PATCH,PUT}=await import('../src/app/api/v1/projects/[id]/route');
    const {POST}=await import('../src/app/api/v1/projects/[id]/workspaces/route');
    const detail=await (await GET(request({}),opts)).json();
    expect(detail.project).toMatchObject({maintenance_device_id:'workstation',git_remotes:[],aliases:[]});
    const workspace={device_id:'workstation',device_kind:'windows',directory:'C:/project'};
    const edit={revision:detail.revision,display_name:'Office PC',description:'Maintenance',git_remotes:[],workspaces:[]};
    for (const response of [
      await PATCH(request({add_aliases:['git:example.test/repo']},'PATCH'),opts),
      await PATCH(request({add_git_remotes:['example.test/team/repo']},'PATCH'),opts),
      await PUT(request({...edit,git_remotes:['example.test/team/repo']},'PUT'),opts),
      await PUT(request({...edit,workspaces:[{...workspace,device_label:null,default_branch:null}]},'PUT'),opts),
      await POST(request(workspace),opts),
    ]) {
      expect(response.status).toBe(409);
      expect((await response.json()).code).toBe('DEVICE_LOCAL_PROJECT');
    }
    expect((await PUT(request(edit,'PUT'),opts)).status).toBe(200);
    await expect(raw`INSERT INTO project_aliases(alias_key,project_id) VALUES ('name:office',${local})`).rejects.toMatchObject(violation);
    await expect(raw`INSERT INTO project_workspaces(id,project_id,device_id,device_kind,directory)
      VALUES ('unsafe',${local},'workstation','windows','C:/project')`).rejects.toMatchObject(violation);
    await expect(raw`UPDATE projects SET git_remotes_json='["example.test/repo"]' WHERE id=${local}`).rejects.toMatchObject(violation);
    await expect(raw`UPDATE projects SET maintenance_device_id=NULL WHERE id=${local}`).rejects.toMatchObject(violation);
    await expect(raw`UPDATE projects SET owner_user_id='other' WHERE id=${local}`).rejects.toMatchObject(violation);
    await expect(raw`UPDATE projects SET canonical_key='git:example.test/repo' WHERE id=${local}`).rejects.toMatchObject(violation);
    await expect(raw`UPDATE projects SET archived=true WHERE id=${local}`).rejects.toMatchObject(violation);
  });

  it('offers only the matching owner and device even when an administrator sees both',async()=>{
    const {assignmentReview,applyAssignments}=await import('../src/lib/project-assignment');
    const page=await db.transaction(tx=>assignmentReview(tx,admin));
    const item=page.sessions.find(s=>s.id==='legacy')!;
    expect(item.maintenance_project_id).toBe(local);
    expect(page.sessions.find(s=>s.id==='other')!.maintenance_project_id).toBe(other);
    expect(page.sessions.find(s=>s.id==='missing')!.maintenance_project_id).toBeNull();
    const choose=(project_id:string)=>db.transaction(tx=>applyAssignments(tx,admin,[{...item,project_id}],false));
    expect(await choose(other)).toEqual({assigned:[],skipped:['legacy']});
    expect(await choose(local)).toEqual({assigned:['legacy'],skipped:[]});
    await expect(raw`UPDATE sessions SET project_id=${local} WHERE id='spare'`).rejects.toMatchObject(violation);
    await expect(raw`UPDATE sessions SET project_id=${local} WHERE id='other'`).rejects.toMatchObject(violation);
    await expect(raw`UPDATE sessions SET device_id='spare' WHERE id='legacy'`).rejects.toMatchObject(violation);
  });

  it('validates existing and later task links, unarchiving and cross-device continuations',async()=>{
    const {setTaskProjects,linkTaskSession}=await import('../src/lib/task-store');
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('tsk_task','Disk optimization','owner')`;
    await raw`INSERT INTO sessions(id,task_id,title,owner_user_id,device_id,class) VALUES
      ('ses_source','tsk_task','Source','owner','workstation','trusted'),
      ('remote','tsk_task','Remote','owner','spare','trusted')`;
    const tag=()=>setTaskProjects('tsk_task',[local],local,'human:owner');
    await expect(tag()).rejects.toMatchObject({status:409});
    await raw`UPDATE sessions SET archived=true WHERE id='remote'`;
    await tag();
    await expect(linkTaskSession('tsk_task','spare','human:owner')).rejects.toMatchObject({status:409});
    await expect(linkTaskSession('tsk_task','other','human:other')).rejects.toMatchObject({status:409});
    await expect(raw`UPDATE sessions SET task_id='tsk_task' WHERE id='missing'`).rejects.toMatchObject(violation);
    await expect(raw`UPDATE sessions SET archived=false WHERE id='remote'`).rejects.toMatchObject(violation);
    await expect(raw`UPDATE tasks SET owner_user_id='other' WHERE id='tsk_task'`).rejects.toMatchObject(violation);
    const {POST}=await import('../src/app/api/v1/plugin/lifecycle/route');
    const body={native_id:randomUUID(),run_id:randomUUID(),action:'start',resume_from:'ses_source',expected_parent:'tsk_task'};
    const answer=await POST(new NextRequest('https://pcp.test/api/v1/plugin/lifecycle',{
      method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body),
    }));
    expect(answer.status).toBe(409);
    expect((await answer.json()).code).toBe('MAINTENANCE_DEVICE_REQUIRED');
    await setTaskProjects('tsk_task',[],null,'human:owner');
    await linkTaskSession('tsk_task','spare','human:owner');
    expect((await raw`SELECT task_id FROM sessions WHERE id='spare'`)[0]).toEqual({task_id:'tsk_task'});
  });

  it('serializes a racing task assignment and incompatible attachment',async()=>{
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('race','Concurrent check','owner')`;
    const writes=await Promise.allSettled([
      raw`INSERT INTO task_projects(task_id,project_id) VALUES ('race',${local})`,
      raw`INSERT INTO sessions(id,title,task_id,device_id,owner_user_id) VALUES ('race','Conflict','race','spare','owner')`,
    ]);
    expect(writes.filter(w=>w.status==='fulfilled')).toHaveLength(1);
    expect(writes.find(w=>w.status==='rejected')).toMatchObject({reason:violation});
  });
});
