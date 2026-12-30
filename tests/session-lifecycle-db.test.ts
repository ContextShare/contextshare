import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { jsonRequest, type Login } from './route-request';
import { isolatedPostgres, type TestSql } from './isolated-postgres';
import { createHash, randomUUID } from 'node:crypto';
const fixture = isolatedPostgres('session_lifecycle');
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
describe.skipIf(!fixture.enabled)('session lifecycle and task context (PostgreSQL)',()=>{
  let raw:TestSql;
  let browser: Login, other: Login;
  let lifecycle:typeof import('../src/app/api/v1/plugin/lifecycle/route');
  let sync:typeof import('../src/app/api/v1/plugin/sync/route');
  let policy:typeof import('../src/app/api/v1/tasks/[id]/context-policy/route');
  let grants:typeof import('../src/app/api/v1/plugin/context-grants/route');
  let context:typeof import('../src/app/api/v1/agent/context/route');
  let history:typeof import('../src/app/api/v1/agent/context/sources/[id]/messages/route');
  const token='pcpi_'+'a'.repeat(64),native=randomUUID();
  let run=randomUUID(),sessionId:string,taskId:string,readToken:string;
  function req(body?: unknown, auth: string | Login = token, method = 'POST', query = '') {
    return jsonRequest('/api/v1/agent/context' + query, method, auth, body);
  }
  const start=(runId=run,extra={})=>lifecycle.POST(req({native_id:native,run_id:runId,action:'start',...extra}));
  const issue=async()=>{const r=await grants.POST(req({native_id:native,run_id:run}));expect(r.status).toBe(200);return (await r.json()).access_token as string;};
  beforeAll(async()=>{
    await fixture.create();
    raw = fixture.connect(5);
    for (let i = 0; i < 2; i++) fixture.deploy();
    expect((await raw`SELECT column_name FROM information_schema.columns WHERE table_name='topics' AND column_name='external_key'`)).toHaveLength(1);
    const {ensureDatabaseSchema}=await import('../src/lib/setup-schema');await ensureDatabaseSchema();
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES ('u1','https://id.test','one','One'),('u2','https://id.test','two','Two')`;
    await raw`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at) VALUES ('pin_life','u1','life','Lifecycle',${hash(token)},${raw.json({schema_version:1,sync_enabled:true,poll_seconds:30})},now()+interval '1 day')`;
    const {createWebSession}=await import('../src/lib/web-session');browser=await createWebSession('u1');other=await createWebSession('u2');
    lifecycle=await import('../src/app/api/v1/plugin/lifecycle/route');sync=await import('../src/app/api/v1/plugin/sync/route');
    policy=await import('../src/app/api/v1/tasks/[id]/context-policy/route');grants=await import('../src/app/api/v1/plugin/context-grants/route');
    context=await import('../src/app/api/v1/agent/context/route');history=await import('../src/app/api/v1/agent/context/sources/[id]/messages/route');
  },30000);
  afterAll(fixture.close);
  it('concurrent starts elect exactly one writer; retry resolves same session and task',async()=>{
    const challenger=randomUUID(), meta={title:'Verify concurrent writers'};
    const responses=await Promise.all([start(run,meta),start(challenger,meta)]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,409]);
    if(responses[1].status===200)run=challenger;
    const first=await responses.find(r=>r.status===200)!.json();sessionId=first.session_id;taskId=first.task_id;
    expect(first.title).toBe(meta.title);
    expect((await raw`SELECT title FROM tasks WHERE id=${taskId}`)[0].title).toBe(first.title);
    const again=await (await start()).json();expect(again.session_id).toBe(sessionId);expect(again.task_id).toBe(taskId);
    expect(Number((await raw`SELECT count(*) AS n FROM sessions`)[0].n)).toBe(1);
  });
  it('serializes identical prompts on different keys and keeps the allocated pair on retry',async()=>{
    await raw`INSERT INTO tasks(id,title) VALUES ('reserved','Fix   naming')`;
    const keys = ['Fix naming', 'fix  naming', 'FIX NAMING'].map(title => ({native_id:randomUUID(),run_id:randomUUID(),title}));
    const register = async (key:typeof keys[number]) => {
      const response = await start(run,key);
      expect(response.status).toBe(200);
      return response.json();
    };
    const results = await Promise.all(keys.map(register));
    expect(results.map(row=>row.title.toLowerCase()).sort()).toEqual(['fix naming 2','fix naming 3','fix naming 4']);
    for (const [i, result] of results.entries()) {
      const {title,session_id,task_id} = result;
      expect(await register(keys[i])).toMatchObject({title,session_id,task_id});
      const [pair] = await raw`SELECT s.generated_title, s.context_title, t.title, t.generated_title AS task_generated
        FROM sessions s JOIN tasks t ON s.task_id=t.id WHERE s.id=${session_id}`;
      expect(pair).toEqual({generated_title:title,context_title:title,title,task_generated:title});
    }
  });
  it('requires an agent title before creation and preserves per-response model metadata on replay', async()=>{
    const native_id=randomUUID(), fingerprint='b'.repeat(64);
    const send=(data:object)=>sync.POST(req({native_id,fingerprint,...data}));
    const messages=[
      {external_id:'env',role:'user',content:'<environment_context>private</environment_context>'},
      {external_id:'response',role:'assistant',content:'Reply',provider:'codex',base_model:'gpt-6.3-astra'},
      {external_id:'prompt',role:'user',content:'Check  password=secret123 now'},
      {external_id:'later',role:'user',content:'Later prompt'},
    ];
    for (const title of [undefined,'Codex session','Codex #abcdef01','Codex: project','New Session 2','Untitled','https://example.com','token=secret123']) {
      const response=await start(run,{native_id,title});
      expect(response.status).toBe(422);
      expect((await response.json()).code).toBe('TASK_TITLE_REQUIRED');
    }
    expect((await start(run,{native_id,title:'please help me',summary:'Goal: please help me fix this'})).status).toBe(422);
    expect((await send({messages})).status).toBe(422);
    const key=`life:codex:${native_id}`;
    expect(await raw`SELECT id FROM tasks WHERE external_key=${key}`).toHaveLength(0);
    expect(await raw`SELECT id FROM sessions WHERE external_key=${key}`).toHaveLength(0);
    const {session_id}=await (await send({messages,title:'Validate password handling'})).json();
    const pair=async()=> (await raw`SELECT s.title, t.title AS task, t.id FROM sessions s JOIN tasks t ON t.id=s.task_id WHERE s.id=${session_id}`)[0];
    const named=await pair();
    expect(named).toMatchObject({title:'Validate password handling',task:'Validate password handling'});
    const verify={messages:[],expected_ids:messages.map(m=>m.external_id),expected_hash:hash(JSON.stringify(messages.map(m=>[m.external_id,m.role,m.content])))};
    expect((await send(verify)).status).toBe(200);
    expect(await pair()).toEqual(named);
    await raw`UPDATE sessions SET title='Owner label' WHERE id=${session_id}`;
    expect((await send({messages})).status).toBe(200);
    expect(await pair()).toEqual({...named,title:'Owner label'});
    expect([...await raw`SELECT provider,base_model FROM messages WHERE session_id=${session_id} AND role='assistant'`]).toEqual([{provider:'codex',base_model:'gpt-6.3-astra'}]);
  });
  it('accepts a more specific agent title without renaming a shared task', async()=>{
    const key={native_id:randomUUID(),run_id:randomUUID()};
    const initial=await (await start(run,{...key,title:'Investigate shared task'})).json();
    await raw`INSERT INTO sessions(id,title,task_id) VALUES ('extra','Other thread',${initial.task_id})`;
    const response=await sync.POST(req({...key,fingerprint:'c'.repeat(64),messages:[{external_id:'first',role:'user',content:'Other thread'}]}));
    expect(response.status).toBe(200);
    expect((await start(run,{...key,title:'Other thread'})).status).toBe(200);
    expect((await raw`SELECT title FROM sessions WHERE id=${initial.session_id}`)[0].title).toBe('Other thread 2');
    expect((await raw`SELECT title FROM tasks WHERE id=${initial.task_id}`)[0].title).toBe(initial.title);
  });
  it('generates task names and summaries but preserves human naming and consolidated tasks',async()=>{
    expect((await start(run,{title:'Implement shared goals',summary:'Read parent goals safely'})).status).toBe(200);
    expect((await raw`SELECT title,description FROM tasks WHERE id=${taskId}`)[0]).toMatchObject({title:'Implement shared goals',description:'Read parent goals safely'});
    await raw`UPDATE tasks SET title='Human task',description='Owner goal' WHERE id=${taskId}`;
    await raw`UPDATE sessions SET title='Human session' WHERE id=${sessionId}`;
    await start(run,{title:'Generated replacement',summary:'New automatic summary'});
    expect((await raw`SELECT title FROM tasks WHERE id=${taskId}`)[0].title).toBe('Human task');
    expect((await raw`SELECT title FROM sessions WHERE id=${sessionId}`)[0].title).toBe('Human session');
  });
  it('requires writer run for sync; SQL fence rejects alternative ingestion; verified retry is idempotent',async()=>{
    const body={native_id:native,fingerprint:'b'.repeat(64),messages:[{external_id:'m1',role:'user',content:'Lifecycle test'}]};
    expect((await sync.POST(req(body))).status).toBe(409);
    expect((await sync.POST(req({...body,run_id:randomUUID()}))).status).toBe(409);
    expect((await sync.POST(req({...body,run_id:run}))).status).toBe(200);
    expect((await sync.POST(req({...body,run_id:run}))).status).toBe(200);
    const checked=await sync.POST(req({...body,run_id:run,messages:[],expected_ids:['m1'],expected_hash:hash(JSON.stringify([['m1','user','Lifecycle test']]))}));
    expect((await checked.json()).verified).toBe(true);
    await expect(raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at) VALUES ('bypass',${sessionId},2,'user','unauthorized',now())`).rejects.toThrow('SESSION_LOCK_REQUIRED');
  });
  it('shares owned task context by default with a separate read credential',async()=>{
    const root=await (await context.GET(req(undefined,await issue(),'GET'))).json();
    expect(root.siblings).toEqual([]);
    await raw`INSERT INTO tasks(id,title,description,owner_user_id) VALUES ('parent','Parent','Preserve isolation','u1'),('sibling','Sibling','Sibling assignment','u1'),('foreign','Foreign',NULL,'u2'),('unrelated','Unrelated',NULL,'u1')`;
    await raw`UPDATE tasks SET parent_id='parent' WHERE id IN (${taskId},'sibling','foreign')`;
    await raw`INSERT INTO sessions(id,title,task_id,owner_user_id,class) VALUES ('sib','Sibling session','sibling','u1','trusted'),('foreign_source','Foreign session','sibling','u2','trusted'),('group_source','Group session','sibling','u1','group'),('root_source','Unrelated','unrelated','u1','trusted')`;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at) VALUES ('s1','sib',1,'assistant','Use lease before writing',now()),('s2','sib',2,'user','Keep reads separate',now())`;
    readToken=await issue();expect(readToken).toMatch(/^pcpc_/);
    const [stored]=await raw`SELECT token_hash,policy_task_id FROM task_context_grants`;expect(stored.token_hash).toBe(hash(readToken));
    expect(stored.policy_task_id).toBeNull();
    expect(await raw`SELECT task_id FROM task_context_policies`).toHaveLength(0);
    expect((await context.GET(req(undefined,token,'GET'))).status).toBe(401);
    expect((await sync.POST(req({native_id:native,run_id:run,messages:[],fingerprint:'a'.repeat(64)},readToken))).status).toBe(401);
    const manifest=await (await context.GET(req(undefined,readToken,'GET'))).json();
    expect(manifest.briefs.map((b:{task_id:string})=>b.task_id)).toEqual(['parent',taskId]);
    expect(manifest.siblings.map((b:{id:string})=>b.id)).toEqual(['sibling']);
    expect(manifest.sources.map((s:{id:string})=>s.id).sort()).toEqual([sessionId,'sib'].sort());
    expect(JSON.stringify(manifest)).not.toContain('topic_id');
    const first=await (await history.GET(req(undefined,readToken,'GET','?limit=1'),{params:{id:'sib'}})).json();
    expect(first.messages[0].content).toBe('Use lease before writing');expect(first.next_after).toBe(1);
    await raw`DELETE FROM messages WHERE id='s2'`;
    const second=await (await history.GET(req(undefined,readToken,'GET',`?after=1&snapshot=${first.snapshot}`),{params:{id:'sib'}})).json();
    expect(second.messages[0].content).toBe('Keep reads separate');
    expect((await history.GET(req(undefined,readToken,'GET'),{params:{id:'foreign_source'}})).status).toBe(404);
  });
  it('does not implicitly authorize a session-scoped upload credential',async()=>{
    const secret='pcpi_'+'d'.repeat(64),identity={session_id:'sib',run_id:randomUUID()};
    await raw`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at,client_type,scope_session_id)
      SELECT 'pin_scope','u1','scoped','Scoped',${hash(secret)},desired_config,credential_expires_at,'manual','sib' FROM plugin_instances WHERE id='pin_life'`;
    expect((await lifecycle.POST(req({...identity,action:'start'},secret))).status).toBe(200);
    expect(await (await grants.POST(req(identity,secret))).json()).toEqual({enabled:false});
  });
  it('includes new account devices until an explicit owner policy limits access',async()=>{
    const secret='pcpi_'+'e'.repeat(64),identity={native_id:randomUUID(),run_id:randomUUID()};
    await raw`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at,client_type)
      SELECT 'pin_new','u1','new','New',${hash(secret)},desired_config,credential_expires_at,'helper' FROM plugin_instances WHERE id='pin_life'`;
    const child=await (await lifecycle.POST(req({...identity,action:'start',title:'Review default sharing'},secret))).json();
    await raw`UPDATE tasks SET parent_id='parent' WHERE id=${child.task_id}`;
    const grant=async()=> (await grants.POST(req(identity,secret))).json();
    const settings=async()=> (await policy.GET(req(undefined,browser,'GET'),{params:{id:child.task_id}})).json();
    const defaults=await settings();
    expect(defaults).toMatchObject({inherited:true,policy:{enabled:true,revision:0}});
    expect(defaults.policy.instance_ids.sort()).toEqual(['pin_life','pin_new']);
    const {access_token}=await grant();
    const read=()=>context.GET(req(undefined,access_token,'GET'));
    expect((await (await read()).json()).briefs[0].task_id).toBe('parent');
    const body={enabled:true,instance_ids:['pin_life'],revision:0},params={params:{id:'parent'}};
    expect((await policy.PUT(req(body,other,'PUT'),params)).status).toBe(404);
    expect((await policy.PUT(req(body,{...browser,csrfValue:'bad'},'PUT'),params)).status).toBe(403);
    expect((await policy.PUT(req(body,browser,'PUT'),params)).status).toBe(200);
    expect((await policy.PUT(req(body,browser,'PUT'),params)).status).toBe(409);
    expect((await read()).status).toBe(403);
    expect(await grant()).toEqual({enabled:false});
    expect(await settings()).toMatchObject({inherited:true,policy:{enabled:true,instance_ids:['pin_life'],revision:0}});
    await raw`UPDATE task_context_policies SET owner_user_id='u2' WHERE task_id='parent'`;
    try {
      // A leftover policy belonging to another account cannot be skipped
      // to fall back to broad account-device inheritance.
      expect(await grant()).toEqual({enabled:false});
      expect((await policy.GET(req(undefined,browser,'GET'),{params:{id:child.task_id}})).status).toBe(404);
    } finally {
      await raw`UPDATE task_context_policies SET owner_user_id='u1' WHERE task_id='parent'`;
    }
    readToken=await issue();
  });
  it('refresh sees edited goals; reparent, policy revoke and grant expiry invalidate reads',async()=>{
    await raw`UPDATE tasks SET description='Updated parent goal' WHERE id='parent'`;
    expect((await (await context.GET(req(undefined,readToken,'GET'))).json()).briefs[0].description).toBe('Updated parent goal');
    await raw`UPDATE tasks SET parent_id=NULL WHERE id=${taskId}`;
    expect((await context.GET(req(undefined,readToken,'GET'))).status).toBe(401);
    await raw`UPDATE tasks SET parent_id='parent' WHERE id=${taskId}`;readToken=await issue();
    await raw`UPDATE task_context_grants SET expires_at=now()-interval '1 second'`;
    expect((await context.GET(req(undefined,readToken,'GET'))).status).toBe(401);readToken=await issue();
    expect((await policy.PUT(req({enabled:false,instance_ids:[],revision:1},browser,'PUT'),{params:{id:'parent'}})).status).toBe(200);
    expect((await context.GET(req(undefined,readToken,'GET'))).status).toBe(403);
    expect(await issue()).toBeUndefined();
  });
  it('expiry and takeover fence the old run; end retires the writer permanently',async()=>{
    await raw`UPDATE session_writer_locks SET expires_at=now()-interval '1 second' WHERE session_id=${sessionId}`;
    expect((await lifecycle.POST(req({native_id:native,run_id:run,action:'heartbeat'}))).status).toBe(409);
    const old=run;run=randomUUID();expect((await start()).status).toBe(200);
    expect((await start(old)).status).toBe(409);
    expect((await lifecycle.POST(req({native_id:native,run_id:old,action:'end'}))).status).toBe(200);
    expect((await lifecycle.POST(req({native_id:native,run_id:run,action:'heartbeat'}))).status).toBe(200);
    expect((await lifecycle.POST(req({native_id:native,run_id:run,action:'end'}))).status).toBe(200);
    expect((await start()).status).toBe(409);
    expect((await sync.POST(req({native_id:native,messages:[],fingerprint:'a'.repeat(64)}))).status).toBe(409);
  });
  it('resolves a repository before creation, reopens within policy and inherits a published brief',async()=>{
    const project_key='git:github.com/owner/pcp';
    const params={params:{id:'parent'}};
    await raw`UPDATE tasks SET completed=true,completed_at=now() WHERE id IN ('parent','sibling','foreign')`;
    await raw`INSERT INTO sessions(id,task_id,owner_user_id,title) VALUES ('parent_s','parent','u1','Parent source')`;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at) VALUES ('ref','parent_s',1,'user','Goal',now())`;
    const brief=await import('../src/app/api/v1/tasks/[id]/brief/route');
    const data={revision:0,goal:'Preserve context',constraints:'Read only',acceptance:'Verified',sources:['ref']};
    expect((await brief.PUT(req({...data,sources:['s1']},browser,'PUT'),params)).status).toBe(404);
    expect((await brief.PUT(req(data,browser,'PUT'),params)).status).toBe(200);
    expect((await brief.PUT(req(data,browser,'PUT'),params)).status).toBe(409);
    expect((await policy.PUT(req({enabled:true,revision:2,instance_ids:['pin_life'],launch_key:project_key},browser,'PUT'),params)).status).toBe(200);
    const identity={native_id:randomUUID(),run_id:randomUUID()};
    const child=await lifecycle.POST(req({...identity,action:'start',project_key,title:'Fix PCP notifications'}));
    expect(child.status).toBe(200);
    const id=(await child.json()).task_id;
    expect((await raw`SELECT parent_id FROM tasks WHERE id=${id}`)[0].parent_id).toBe('parent');
    expect(await raw`SELECT id FROM tasks WHERE completed AND id IN ('parent','sibling','foreign') ORDER BY id`).toEqual([{id:'foreign'},{id:'sibling'}]);
    const grant=(await (await grants.POST(req(identity))).json()).access_token;
    const manifest=await (await context.GET(req(undefined,grant,'GET'))).json();
    expect(manifest.briefs[0].publication.sources[0].message_id).toBe('ref');
    await raw`UPDATE tasks SET completed=true,completed_at=now() WHERE id IN ('parent',${id})`;
    const nested=await lifecycle.POST(req({native_id:randomUUID(),run_id:randomUUID(),action:'start',title:'Verify inherited delivery',project_key,parent_native_id:identity.native_id}));
    expect((await raw`SELECT parent_id FROM tasks WHERE id=${(await nested.json()).task_id}`)[0].parent_id).toBe(id);
    expect(await raw`SELECT id FROM tasks WHERE completed AND id IN ('parent',${id},'sibling')`).toEqual([{id:'sibling'}]);
  });
  it('inherits through 32 owned tasks, rejects grant overflow and stops at another owner', async () => {
    const identity = {native_id: randomUUID(), run_id: randomUUID()};
    const response = await lifecycle.POST(req({...identity, action:'start', title:'Check context inheritance limits'}));
    expect(response.status).toBe(200);
    const id = (await response.json()).task_id as string;
    await raw`INSERT INTO tasks(id,title,owner_user_id,parent_id)
      SELECT 'depth-'||n,'Level '||n,'u1',CASE WHEN n>1 THEN 'depth-'||(n-1) END FROM generate_series(1,32) n`;
    await raw`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('depth-1','u1',false,'[]')`;
    const settings = async () => (await policy.GET(req(undefined,browser,'GET'),{params:{id}})).json();
    const grant = () => grants.POST(req(identity));

    await raw`UPDATE tasks SET parent_id='depth-31' WHERE id=${id}`;
    expect(await settings()).toMatchObject({inherited:true,policy:{enabled:false,instance_ids:[]}});
    expect(await (await grant()).json()).toEqual({enabled:false});

    await raw`UPDATE tasks SET parent_id='depth-32' WHERE id=${id}`;
    expect(await settings()).toMatchObject({inherited:true,policy:{enabled:true}});
    const overflow = await grant();
    expect(overflow.status).toBe(409);
    expect(await overflow.json()).toMatchObject({code:'CONTEXT_TREE_TOO_DEEP'});

    await raw`UPDATE tasks SET parent_id='depth-31' WHERE id=${id}`;
    await raw`UPDATE tasks SET owner_user_id='u2' WHERE id='depth-20'`;
    expect(await settings()).toMatchObject({inherited:true,policy:{enabled:true}});
    expect(await (await grant()).json()).toMatchObject({enabled:true,access_token:expect.any(String)});
  });
  it('checks session project membership against all linked projects and keeps stale precedence',async()=>{
    const {taskDetail}=await import('../src/lib/task-views');
    const actor={kind:'user' as const,userId:'u1',isAdmin:false,displayName:'One'};
    await raw`INSERT INTO projects(id,canonical_key,display_name,owner_user_id) VALUES
      ('badge_main','git:example.test/badge/main','Main','u1'),
      ('badge_extra','git:example.test/badge/extra','Extra','u1'),
      ('badge_other','git:example.test/badge/other','Other','u1')`;
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('badge_task','Review memberships','u1')`;
    await raw`INSERT INTO task_projects(task_id,project_id,is_primary) VALUES
      ('badge_task','badge_main',true),('badge_task','badge_extra',false)`;
    await raw`INSERT INTO sessions(id,title,task_id,owner_user_id,project_id,last_message_at) VALUES
      ('s_main','Main','badge_task','u1','badge_main',now()),
      ('s_extra','Extra','badge_task','u1','badge_extra',now()),
      ('s_other','Other','badge_task','u1','badge_other',now()),
      ('s_unassigned','Unassigned','badge_task','u1',null,now()),
      ('s_silent','Silent','badge_task','u1','badge_other',null),
      ('s_inactive','Inactive','badge_task','u1','badge_other',now()-interval '31 days')`;
    const health=async()=>Object.fromEntries((await taskDetail(actor,'badge_task'))!.sessions.map(s=>[s.id,s.health]));
    const expected={s_main:'healthy',s_extra:'healthy',s_other:'drift',s_unassigned:'healthy',s_silent:'stale',s_inactive:'stale'};
    expect(await health()).toEqual(expected);
    await raw`UPDATE task_projects SET is_primary=false WHERE task_id='badge_task'`;
    expect(await health()).toEqual(expected);
    await raw`DELETE FROM task_projects WHERE task_id='badge_task'`;
    expect(await health()).toEqual({...expected,s_other:'healthy'});
  });
  it('shows legacy recordings without exposing native thread identifiers or launch actions',async()=>{
    const {taskDetail}=await import('../src/lib/task-views');
    const actor={kind:'user' as const,userId:'u1',isAdmin:true,displayName:'One'};
    const thread=randomUUID(),key='win-test:codex:'+thread;
    await raw`INSERT INTO tasks(id,title,completed) VALUES ('tsk_old','Imported',true)`;
    await raw`INSERT INTO sessions(id,title,task_id,external_key,device_id,agent_name)
      VALUES ('ses_old','Imported','tsk_old',${key},'win-test','codex')`;
    expect(await taskDetail({...actor,isAdmin:false},'tsk_old')).toBeNull();
    for (const owned of [false,true]) {
      if (owned) {
        await raw`UPDATE tasks SET owner_user_id='u1' WHERE id='tsk_old'`;
        await raw`UPDATE sessions SET owner_user_id='u1' WHERE id='ses_old'`;
      }
      const detail=await taskDetail({...actor,isAdmin:!owned},'tsk_old');
      expect(detail?.viewer_is_owner).toBe(owned);
      expect(detail?.task).not.toHaveProperty('can_launch');
      expect(detail?.sessions[0]).toMatchObject({session_url:'/dashboard?session=ses_old',hosted_machine:'win-test'});
      expect(JSON.stringify(detail?.sessions)).not.toContain(thread);
    }
  });
  it('rejects even previously issued tickets before creating or binding a session',async()=>{
    const ticket='ab'.repeat(32), id='tsk_launch';
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES (${id},'Legacy board task','u1')`;
    await raw`INSERT INTO events(id,actor,action,details_json) VALUES
      (${'evt_launch_'+hash(ticket)},'human:u1','task.launch_requested',${raw.json({task_id:id,instance_id:'pin_life'})})`;
    const before=await raw`SELECT (SELECT count(*) FROM tasks) AS tasks,count(*) AS sessions FROM sessions`;
    for (const action of ['start','heartbeat','end']) {
      const response=await start(randomUUID(),{action,native_id:randomUUID(),launch_ticket:ticket,title:'Remote start'});
      expect(response.status).toBe(400);
      expect((await response.json()).code).toBe('INVALID_LIFECYCLE_REQUEST');
    }
    expect(await raw`SELECT (SELECT count(*) FROM tasks) AS tasks,count(*) AS sessions FROM sessions`).toEqual(before);
    expect(await raw`SELECT id FROM events WHERE action='task.launch_bound'`).toHaveLength(0);
  });
  it('retires only the changed home grant across lock reversal and project switches',async()=>{
    const open=async(title:string)=>{
      const identity={native_id:randomUUID(),run_id:randomUUID()};
      const response=await lifecycle.POST(req({...identity,action:'start',title}));
      expect(response.status).toBe(200);
      return {identity,id:(await response.json()).session_id as string};
    };
    const home=await open('Check home session grant fencing');
    const independent=await open('Keep another session grant valid');
    const read=async(value:string)=>(await context.GET(req(undefined,value,'GET'))).status;
    const fresh=async(target=home)=>{
      const issued=await grants.POST(req(target.identity));
      expect(issued.status).toBe(200);
      const value=(await issued.json()).access_token as string;
      expect(await read(value)).toBe(200);
      return value;
    };
    const otherGrant=await fresh(independent);
    const beforeLock=await fresh();
    await raw`INSERT INTO context_history_snapshots(grant_hash,source_id,id,rows_json)
      VALUES(${hash(beforeLock)},${home.id},${randomUUID()}::uuid,'[]')`;
    await raw`UPDATE sessions SET mode='exact',project_id=project_id WHERE id=${home.id}`;
    expect(await read(beforeLock)).toBe(200);
    await raw`UPDATE sessions SET mode='locked' WHERE id=${home.id}`;
    expect(await read(beforeLock)).toBe(401);
    expect(await raw`SELECT 1 FROM context_history_snapshots WHERE grant_hash=${hash(beforeLock)}`).toHaveLength(0);
    expect((await grants.POST(req(home.identity))).status).toBe(409);
    const {contextScope}=await import('../src/lib/task-context');
    const {authenticatePlugin}=await import('../src/lib/plugin-auth');
    const instance=await authenticatePlugin(req());
    await expect(contextScope(instance!,home.id,home.identity.run_id)).rejects.toMatchObject({code:'CONTEXT_NOT_ACCESSIBLE'});
    expect(await read(otherGrant)).toBe(200);
    await raw`UPDATE sessions SET mode='wild' WHERE id=${home.id}`;
    expect(await read(beforeLock)).toBe(401);
    const unlocked=await fresh();

    await raw`INSERT INTO projects(id,canonical_key,display_name,owner_user_id) VALUES
      ('fence_a','git:example.test/owner/a','A','u1'),('fence_b','git:example.test/owner/b','B','u1')`;
    const move=(id:string|null)=>raw`UPDATE sessions SET project_id=${id} WHERE id=${home.id}`;
    await move('fence_a');
    expect(await read(unlocked)).toBe(401);
    const first=await fresh();
    await move('fence_a');
    expect(await read(first)).toBe(200);
    await move('fence_b');
    expect(await read(first)).toBe(401);
    const second=await fresh();
    await move('fence_a');
    expect(await read(second)).toBe(401);
    expect(await read(first)).toBe(401);
    const restored=await fresh();
    await move(null);
    expect(await read(restored)).toBe(401);
    await fresh();
    expect(await read(otherGrant)).toBe(200);
  });
  it('returns the mapped ChatGPT conversation only to its owner and never offers a local fallback',async()=>{
    const list=await import('../src/app/api/v1/sessions/route');
    const session=await import('../src/app/api/v1/sessions/[id]/route');
    const task=await import('../src/app/api/v1/tasks/[id]/route');
    const {createWebSession}=await import('../src/lib/web-session');
    const conversation=randomUUID(),url='https://chatgpt.com/c/'+conversation;
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin)
      VALUES ('chat_admin','https://id.test','chat_admin','Admin',true)`;
    const admin=await createWebSession('chat_admin');
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('chat_task','Chat transcript','u1')`;
    await raw`INSERT INTO sessions(id,title,task_id,owner_user_id,agent_name,class,public)
      VALUES ('chat_record','Recorded','chat_task','u1','chatgpt-web','trusted',false)`;
    const get=(account:typeof browser,query='')=>req(undefined,account,'GET',query);
    const info=(account:typeof browser,query='?resume=1')=>session.GET(get(account,query),{params:{id:'chat_record'}});
    async function check(account:typeof browser,eligible:boolean) {
      const responses=await Promise.all([list.GET(get(account)),task.GET(get(account),{params:{id:'chat_task'}}),info(account)]);
      for (const response of responses) {
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('private, no-store');
      }
      const [catalog,board,recording]=await Promise.all(responses.map(response=>response.json()));
      for (const result of [catalog,board]) {
        const entry=result.sessions.find((row:{id:string})=>row.id==='chat_record');
        expect(entry).toMatchObject({agent_name:'chatgpt-web'});
        if (eligible) expect(entry.resume_url).toBe(url);
        else expect(entry).not.toHaveProperty('resume_url');
      }
      expect(board.sessions[0].session_url).toBe('/dashboard?session=chat_record');
      if (eligible) expect(recording.resume).toEqual({type:'chatgpt-web',url});
      else {
        expect(recording).not.toHaveProperty('resume');
        expect(JSON.stringify([catalog,board,recording])).not.toContain(conversation);
      }
    }
    await check(browser,false);
    await raw`INSERT INTO chatgpt_conversations(owner_id,conversation_id,session_id)
      VALUES ('u1',${conversation},'chat_record')`;
    await check(browser,true);
    expect(await (await info(browser,'')).text()).not.toContain(conversation);
    expect((await info(other)).status).toBe(403);
    await check(admin,false);
    await raw`UPDATE sessions SET mode='locked' WHERE id='chat_record'`;
    await check(browser,false);
    await raw`UPDATE sessions SET mode='wild',public=true WHERE id='chat_record'`;
    await check(browser,false);
    await raw`UPDATE sessions SET public=false,owner_user_id='chat_admin' WHERE id='chat_record'`;
    await check(admin,false);
  });
});
