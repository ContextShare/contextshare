import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { createHash, randomUUID } from 'node:crypto';
const base=process.env.PCP_TEST_DATABASE_URL || '';
const url=base && /test/i.test(new URL(base).pathname) ? new URL(base) : null;
if (url) { url.pathname+='_assignment';process.env.DATABASE_URL=url.toString(); }

type Browser={sessionValue:string;csrfValue:string};
type Item={id:string;project_id:string|null;revision:string;blocked:string|null;candidates:string[]};
describe.skipIf(!url)('assignment review, registration and board projects (PostgreSQL)',()=>{
  let raw:ReturnType<typeof postgres>,browser:Browser,admin:Browser;
  let lifecycle:typeof import('../src/app/api/v1/plugin/lifecycle/route');
  let review:typeof import('../src/app/api/v1/projects/assignments/route');
  const token='pcpi_'+'3'.repeat(64);
  const req=(auth:Browser|string,body?:object)=>{
    const headers:Record<string,string>={'content-type':'application/json'};
    if (typeof auth==='string') headers.authorization='Bearer '+auth;
    else {headers.cookie='__Host-pcp_session='+auth.sessionValue;headers['x-pcp-csrf']=auth.csrfValue;}
    return new NextRequest('https://pcp.test/api/v1/projects/assignments',
      {headers,...(body ? {method:'POST',body:JSON.stringify(body)} : {})});
  };
  const key=(path:string,instance='pin_p')=>createHash('sha256').update(JSON.stringify([instance,path])).digest('hex');
  const root=key('c:/repo'),nested=key('c:/repo/nested');
  const register=async (extra:object={})=>{
    const native_id=randomUUID(),run_id=randomUUID();
    const body={native_id,run_id,action:'start',title:'Inspect launch root '+native_id.slice(0,7),...extra};
    const result=await lifecycle.POST(req(token,body));
    expect(result.status).toBe(200);
    const {session_id,task_id}=await result.json();
    const [row]=await raw`SELECT project_id FROM sessions WHERE id=${session_id}`;
    return {session_id,task_id,body,project_id:row.project_id};
  };
  const list=async(auth=browser)=>{
    const result=await review.GET(req(auth));
    expect(result.status).toBe(200);
    return await result.json() as {projects:{id:string}[];sessions:Item[]};
  };
  const select=(row:Item,project_id=row.project_id)=>({id:row.id,project_id,revision:row.revision});
  const save=async(assignments:object[],suggested=true,auth=browser)=>{
    const result=await review.POST(req(auth,{assignments,suggested}));
    expect(result.status).toBe(200);
    return result.json();
  };
  beforeAll(async()=>{
    const pg=postgres(base,{max:1,onnotice:()=>{}});
    const name=url!.pathname.slice(1);
    if (!(await pg`SELECT FROM pg_database WHERE datname=${name}`).length) await pg`CREATE DATABASE ${pg(name)}`;
    await pg.end();
    raw=postgres(url!.toString(),{onnotice:()=>{}});
    const {ensureDatabaseSchema}=await import('../src/lib/setup-schema');
    await ensureDatabaseSchema();
    await raw`TRUNCATE users,projects,tasks,sessions,events,plugin_instances,task_versions CASCADE`;
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin)
      VALUES ('u1','https://id.test','one','One',false),('u2','https://id.test','two','Two',true)`;
    await raw`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
      VALUES ('pin_p','u1','win-one','Editor',${createHash('sha256').update(token).digest('hex')},
        ${raw.json({schema_version:1,sync_enabled:true,poll_seconds:30})},now()+interval '1 day')`;
    const {createWebSession}=await import('../src/lib/web-session');
    browser=await createWebSession('u1');admin=await createWebSession('u2');
    lifecycle=await import('../src/app/api/v1/plugin/lifecycle/route');
    review=await import('../src/app/api/v1/projects/assignments/route');
    await raw`INSERT INTO projects(id,canonical_key,display_name,owner_user_id,git_remotes_json) VALUES
      ('p1','git:repo.test/team/a','One','u1','["repo.test/team/shared"]'),
      ('p2','name:local','Two','u1','["repo.test/team/shared"]'),
      ('p3','git:repo.test/other/private','Private','u2','[]'),('p4','name:old','Imported',NULL,'[]')`;
    await raw`INSERT INTO project_aliases(alias_key,project_id) VALUES ('git:repo.test/team/alt','p1')`;
    await raw`INSERT INTO project_workspaces(id,project_id,device_id,device_kind,directory) VALUES
      ('w1','p1','win-one','windows','C:/repo'),('w2','p2','win-one','windows','C:/repo/nested'),
      ('w3','p1','win-other','windows','C:/unrelated')`;
  },30000);
  afterAll(async()=>{await raw?.end();});

  it('deduplicates device identity with one private all-drives default and stronger project evidence wins',async()=>{
    const [device]=await raw`SELECT id FROM projects WHERE owner_user_id='u1' AND maintenance_device_id='win-one'`;
    expect(device).toBeDefined();
    await raw`UPDATE plugin_instances SET revoked=false WHERE id='pin_p'`;
    expect(await raw`SELECT id FROM projects WHERE maintenance_device_id='win-one'`).toEqual([device]);
    const title='Optimize Windows system and manage disk storage',disk=key('<local-disk>');
    const local=await register({title,workspace_keys:[disk]});
    expect(local.project_id).toBe(device.id);
    expect(await raw`SELECT project_id,is_primary FROM task_projects WHERE task_id=${local.task_id}`)
      .toEqual([{project_id:device.id,is_primary:true}]);
    expect((await register({title:'Plan a birthday party',workspace_keys:[disk]})).project_id).toBeNull();
    expect((await register({title,workspace_keys:[root]})).project_id).toBe('p1');
    expect((await register({title,workspace_keys:[disk],project_key:'git:repo.test/team/a'})).project_id).toBe('p1');
    expect((await register({title,workspace_keys:[disk],project_key:'git:other.test/private/work'})).project_id).toBeNull();
    expect((await register({title,workspace_keys:[key('<local-disk>','pin_other')]})).project_id).toBeNull();
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('foreign','Device check','u2')`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,device_id) VALUES ('foreign-device','Work','u1','another-device')`;
    await expect(raw`UPDATE sessions SET project_id=${device.id} WHERE id='foreign-device'`).rejects.toMatchObject({code:'23514'});
    await expect(raw`INSERT INTO project_aliases(alias_key,project_id) VALUES ('name:maintenance',${device.id})`).rejects.toMatchObject({code:'23514'});
    const {setTaskProjects}=await import('../src/lib/task-store');
    await setTaskProjects(local.task_id,[device.id],device.id,'human:u1');
    await expect(setTaskProjects('foreign',[device.id],device.id,'human:u2')).rejects.toThrow(/own device/);
  });
  it('resolves a second origin, refuses ties and uses only this device’s longest directory',async()=>{
    expect((await register({project_key:'git:repo.test/team/alt'})).project_id).toBe('p1');
    expect((await register({project_key:'git:repo.test/team/shared'})).project_id).toBeNull();
    expect((await register({project_key:'git:repo.test/team/shared',workspace_keys:[root,nested]})).project_id).toBe('p2');
    expect((await register({workspace_keys:[root]})).project_id).toBe('p1');
    expect((await register({workspace_keys:[key('c:/unrelated')]})).project_id).toBeNull();
    expect((await register({project_key:'git:repo.test/other/private'})).project_id).toBeNull();
    const invalid=await lifecycle.POST(req(token,{action:'start',native_id:randomUUID(),run_id:randomUUID(),
      title:'Check excluded launch',directory:'C:/repo/../unrelated'}));
    expect(invalid.status).toBe(400);
  });
  it('only advertises authorized, durable workspace keys for the current device',async()=>{
    const {POST}=await import('../src/app/api/v1/plugin/check-in/route');
    await raw`INSERT INTO project_workspaces(id,project_id,device_id,device_kind,directory) VALUES
      ('w4','p3','win-one','windows','C:/secret'),('w5','p1','win-one','windows','C:/Users/example'),
      ('w6','p1','win-one','windows','C:/Users/example/.codex/scratch/trial'),
      ('w7','p1','win-one','windows','C:/Users/example/Documents/Codex/2026-12-01/notes')`;
    const report={protocol:1,plugin_version:'0.4.28',agent_version:'v1',platform:'win32',capabilities:[],
      applied_revision:0,config_state:'pending',effective_model:null,diagnostics:[]};
    const data=await (await POST(req(token,report))).json();
    expect(data.workspace_roots).toEqual({version:1,keys:[root,nested,key('<local-disk>')].sort()});
    expect(JSON.stringify(data)).not.toMatch(/C:|unrelated|secret|repo\/nested/i);
    for (const workspace_keys of [[root,root],['abc'],Array.from({length:65},(_,i)=>key('p'+i))]) {
      const result=await lifecycle.POST(req(token,{workspace_keys,action:'start',native_id:randomUUID(),
        run_id:randomUUID(),title:'Reject invalid workspace evidence'}));
      expect(result.status).toBe(400);
    }
    expect((await register({workspace_keys:[key('c:/repo','another-instance')],project_key:'git:repo.test/team/a'})).project_id).toBeNull();
    await raw`UPDATE projects SET sync_clock_json='{"workspaces":{"device":"web"}}' WHERE id='p1'`;
    expect((await register({project_key:'git:repo.test/team/a',workspace_keys:[]})).project_id).toBeNull();
    expect((await register({project_key:'git:repo.test/team/a'})).project_id).toBe('p1');
    expect((await register({project_key:'git:repo.test/team/a',workspace_keys:[root]})).project_id).toBe('p1');
    await raw`UPDATE projects SET sync_clock_json='{}' WHERE id='p1'`;
  });
  it('reconciles pending children only after the same writer graph resolves',async()=>{
    const native_id=randomUUID();
    const before=await register({parent_native_id:native_id});
    expect(before.project_id).toBeNull();
    await register({native_id,workspace_keys:[root,nested]});
    expect((await raw`SELECT project_id FROM sessions WHERE id=${before.session_id}`)[0].project_id).toBe('p2');
  });
  it('keeps project evidence separate from a context grant, inherits verified parents and preserves existing bindings',async()=>{
    const parent=await register({project_key:'git:repo.test/team/a'});
    const child=await register({parent_native_id:parent.body.native_id});
    expect(child.project_id).toBe('p1');
    expect((await register({resume_from:parent.session_id})).project_id).toBe('p1');
    expect(await raw`SELECT FROM task_context_grants WHERE session_id=${child.session_id}`).toHaveLength(0);
    expect((await lifecycle.POST(req(token,{...parent.body,workspace_keys:[nested,root]}))).status).toBe(200);
    expect((await raw`SELECT project_id FROM sessions WHERE id=${parent.session_id}`)[0].project_id).toBe('p1');
    const {taskDetail}=await import('../src/lib/task-views');
    const actor={kind:'user' as const,userId:'u1',displayName:'One',isAdmin:false};
    expect((await taskDetail(actor,child.task_id))?.task.project?.id).toBe('p1');
    expect(await raw`SELECT FROM task_projects WHERE task_id=${child.task_id}`).toHaveLength(0);
    await raw`INSERT INTO task_projects(task_id,project_id,is_primary) VALUES (${child.task_id},'p2',true)`;
    expect((await taskDetail(actor,child.task_id))?.task.project?.id).toBe('p2');
    await raw`DELETE FROM task_projects WHERE task_id=${child.task_id}`;
    expect((await taskDetail(actor,child.task_id))?.task.project).toBeNull();
  });
  it('assigns unbound tasks once and protects explicit and inferred projects during review',async()=>{
    const {PATCH}=await import('../src/app/api/v1/tasks/[id]/projects/route');
    const {listBoard,taskDetail}=await import('../src/lib/task-views');
    const actor={kind:'user' as const,userId:'u1',displayName:'One',isAdmin:false};
    const assign=(id:string,project:string,condition:unknown=true) => PATCH(new NextRequest(
      'https://pcp.test/api/v1/tasks/'+id+'/projects',{
        method:'PATCH',headers:{cookie:'__Host-pcp_session='+browser.sessionValue,'x-pcp-csrf':browser.csrfValue,
          'content-type':'application/json'},
        body:JSON.stringify({project_ids:[project],primary_project_id:project,only_if_unassigned:condition}),
      }),{params:{id}});
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES
      ('empty','No sessions','u1'),('mixed','Several devices','u1'),('hidden','Other account','u2')`;
    await raw`INSERT INTO sessions(id,title,task_id,owner_user_id,device_id) VALUES
      ('mx1','One','mixed','u1','win-one'),('mx2','Two','mixed','u1','linux-two')`;
    const inferred=await register({workspace_keys:[root]});
    const board=await listBoard(actor);
    const local=board.projects.find(p=>p.maintenance_device_id==='win-one')!;
    expect(board.tasks.find(t=>t.id==='mixed')).toMatchObject({maintenance_device_id:null,maintenance_project_ids:[],session_count:2});
    expect(board.tasks.find(t=>t.id==='empty')?.maintenance_project_ids).toEqual([local.id]);
    await raw`UPDATE sessions SET project_id=${local.id} WHERE id='mx1'`;
    expect((await taskDetail(actor,'mixed'))?.task.project_ids).toEqual([]);
    await raw`UPDATE sessions SET archived=true WHERE id='mx2'`;
    expect((await taskDetail(actor,'mixed'))?.task).toMatchObject({
      maintenance_device_id:'win-one',maintenance_project_ids:[local.id],project_ids:[local.id],
    });
    await raw`UPDATE sessions SET archived=false,owner_user_id='u2',device_id='win-one' WHERE id='mx2'`;
    expect((await taskDetail({...actor,isAdmin:true},'mixed'))?.task).toMatchObject({
      maintenance_device_id:'win-one',maintenance_project_ids:[],project_ids:[],
    });
    expect(board.tasks.find(t=>t.id===inferred.task_id)).toMatchObject({maintenance_device_id:'win-one',project_ids:['p1']});
    expect(board.projects.some(p=>p.maintenance_device_id==='win-one')).toBe(true);
    expect((await assign('hidden','p1')).status).toBe(404);
    expect((await assign('empty','p3')).status).toBe(403);
    expect((await assign('empty','p1','true')).status).toBe(400);
    expect((await assign(inferred.task_id,'p2')).status).toBe(409);
    expect(await raw`SELECT FROM task_projects WHERE task_id=${inferred.task_id}`).toHaveLength(0);
    const responses=await Promise.all([assign('empty','p1'),assign('empty','p2')]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,409]);
    const winner=(await responses.find(r=>r.ok)!.json()).project_ids[0];
    expect(await raw`SELECT project_id,is_primary FROM task_projects WHERE task_id='empty'`)
      .toEqual([{project_id:winner,is_primary:true}]);
    expect((await assign('empty',winner)).status).toBe(409);
  });
  it('uses only authorized task evidence, rejects mismatched choices and skips previously assigned rows',async()=>{
    await raw`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES
      ('t1','Primary','u1',NULL),('t2','Child','u1','t1'),('t3','Other','u2',NULL),('t4','Multiple','u1',NULL)`;
    await raw`INSERT INTO task_projects(task_id,project_id,is_primary) VALUES
      ('t1','p1',true),('t1','p2',false),('t3','p3',true),('t4','p1',false),('t4','p2',false)`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES
      ('s1','Child','u1','t2'),('s2','Private','u2','t3'),('s3','Tie','u1','t4'),('s4','Legacy',NULL,NULL)`;
    const page=await list();
    expect(page.projects).toHaveLength(3);
    expect(page.projects).toContainEqual(expect.objectContaining({maintenance_device_id:'win-one'}));
    expect(page.projects.map(p=>p.id)).toEqual(expect.arrayContaining(['p1','p2']));
    expect(page.sessions.some(s=>['s2','s4'].includes(s.id))).toBe(false);
    const row=page.sessions.find(s=>s.id==='s1')!,tie=page.sessions.find(s=>s.id==='s3')!;
    expect(row.project_id).toBe('p1');expect(tie.project_id).toBeNull();
    expect(tie.candidates).toEqual(['p1','p2']);
    expect(await save([select(row,'p2'),select(tie,'p2')])).toEqual({assigned:[],skipped:['s1','s3']});
    expect(await save([select(row,'p3')],false)).toEqual({assigned:[],skipped:['s1']});
    expect(await save([select(row)])).toEqual({assigned:['s1'],skipped:[]});
    expect(await save([select(row)])).toEqual({assigned:[],skipped:['s1']});
    expect(await save([select(tie,'p2')],false)).toEqual({assigned:['s3'],skipped:[]});
    expect(await raw`SELECT FROM events WHERE session_id='s1' AND action='session.project_assigned'`).toHaveLength(1);
    expect((await raw`SELECT task_id,owner_user_id,sync_clock_json->'project_id'->>'device' AS device FROM sessions WHERE id='s1'`)[0])
      .toEqual({task_id:'t2',owner_user_id:'u1',device:'web'});
  });
  it('requires human auth and a current revision and protects locked, shared, archived and pending sessions',async()=>{
    expect((await review.GET(req(token))).status).toBe(401);
    expect((await review.POST(req({...browser,csrfValue:'invalid'},{assignments:[]}))).status).toBe(403);
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) SELECT 'x'||n,'Review '||n,'u1','t1' FROM generate_series(1,7)n`;
    const old=(await list()).sessions.filter(s=>s.id.startsWith('x'));
    await raw`UPDATE sessions SET mode='locked' WHERE id='x1'`;
    await raw`UPDATE sessions SET public=true WHERE id='x2'`;
    await raw`UPDATE sessions SET archived=true WHERE id='x3'`;
    await raw`UPDATE sessions SET class='group' WHERE id='x4'`;
    await raw`UPDATE sessions SET sync_clock_json='{"project_id":{"device":"web","at":"2026-01-01T00:00:00Z"}}' WHERE id='x5'`;
    await raw`INSERT INTO approval_questions(id,owner_id,session_id,task_id,instance_id,device_id,agent,native_id,run_id,
      grant_created_at,state,can_clarify,request_hash,question,expires_at) VALUES
      (${randomUUID()},'u1','x6','t1','pin_p','win-one','codex','native','run',now(),'open',false,'hash','{}',now()+interval '1 hour')`;
    await raw`UPDATE projects SET display_name='Renamed' WHERE id='p1'`;
    expect((await save(old.map(row=>select(row)))).assigned).toEqual([]);
    const fresh=(await list()).sessions.filter(s=>s.id.startsWith('x'));
    expect(fresh.filter(s=>s.blocked).map(s=>s.id).sort()).toEqual(['x1','x2','x6']);
    expect(fresh.find(s=>s.id==='x5')?.project_id).toBeNull();
    expect((await save(fresh.map(row=>select(row,'p1')))).assigned).toEqual(['x7']);
    expect((await raw`SELECT state FROM approval_questions WHERE session_id='x6'`)[0].state).toBe('open');
    const imports=await list(admin);
    expect(imports.sessions.find(s=>s.id==='x4')?.blocked).toBeTruthy();
    const unowned=imports.sessions.find(s=>s.id==='s4')!;
    expect((await save([select(unowned,'p4')],false,admin)).assigned).toEqual(['s4']);
    expect((await raw`SELECT owner_user_id FROM sessions WHERE id='s4'`)[0].owner_user_id).toBeNull();
  });
});
