import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const base=process.env.PCP_TEST_DATABASE_URL || '';
const enabled=Boolean(base) && /test/i.test(new URL(base || 'postgres://x/none').pathname);
const url=enabled?new URL(base):null;
if(url){url.pathname+='_lifecycle';process.env.DATABASE_URL=url.toString();}
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
describe.skipIf(!enabled)('session lifecycle and task context (PostgreSQL)',()=>{
  let raw:ReturnType<typeof postgres>;
  let browser:{sessionValue:string;csrfValue:string},other:typeof browser;
  let lifecycle:typeof import('../src/app/api/v1/plugin/lifecycle/route');
  let sync:typeof import('../src/app/api/v1/plugin/sync/route');
  let policy:typeof import('../src/app/api/v1/tasks/[id]/context-policy/route');
  let grants:typeof import('../src/app/api/v1/plugin/context-grants/route');
  let context:typeof import('../src/app/api/v1/agent/context/route');
  let history:typeof import('../src/app/api/v1/agent/context/sources/[id]/messages/route');
  const token='pcpi_'+'a'.repeat(64),native=randomUUID();
  let run=randomUUID(),sessionId:string,taskId:string,readToken:string;
  function req(body:unknown=undefined,auth:string|typeof browser=token,method='POST',query=''){
    const headers:Record<string,string>={'content-type':'application/json'};
    if(typeof auth==='string')headers.authorization=`Bearer ${auth}`;
    else {headers.cookie=`__Host-pcp_session=${auth.sessionValue}`;headers['x-pcp-csrf']=auth.csrfValue;}
    return new NextRequest(`https://pcp.test/api/v1/agent/context${query}`,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})});
  }
  const start=(runId=run,extra={})=>lifecycle.POST(req({native_id:native,run_id:runId,action:'start',...extra}));
  const issue=async()=>{const r=await grants.POST(req({native_id:native,run_id:run}));expect(r.status).toBe(200);return (await r.json()).access_token as string;};
  beforeAll(async()=>{
    const admin=postgres(base,{max:1,onnotice:()=>{}}),name=url!.pathname.slice(1);
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);await admin.unsafe(`CREATE DATABASE "${name}"`);await admin.end();
    raw=postgres(url!.toString(),{max:5,onnotice:()=>{}});
    for(let i=0;i<2;i++)execFileSync('node',['scripts/deploy-init.js'],{env:{...process.env,PCP_ADMIN_TOKEN:'x'.repeat(40)},stdio:'pipe'});
    expect((await raw`SELECT column_name FROM information_schema.columns WHERE table_name='topics' AND column_name='external_key'`)).toHaveLength(1);
    const {ensureDatabaseSchema}=await import('../src/lib/setup-schema');await ensureDatabaseSchema();
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES ('u1','https://id.test','one','One'),('u2','https://id.test','two','Two')`;
    await raw`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at) VALUES ('pin_life','u1','life','Lifecycle',${hash(token)},${raw.json({schema_version:1,sync_enabled:true,poll_seconds:30})},now()+interval '1 day')`;
    const {createWebSession}=await import('../src/lib/web-session');browser=await createWebSession('u1');other=await createWebSession('u2');
    lifecycle=await import('../src/app/api/v1/plugin/lifecycle/route');sync=await import('../src/app/api/v1/plugin/sync/route');
    policy=await import('../src/app/api/v1/tasks/[id]/context-policy/route');grants=await import('../src/app/api/v1/plugin/context-grants/route');
    context=await import('../src/app/api/v1/agent/context/route');history=await import('../src/app/api/v1/agent/context/sources/[id]/messages/route');
  },30000);
  afterAll(async()=>{await raw?.end();});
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
    expect(await raw`SELECT id FROM tasks WHERE completed AND id IN ('parent','sibling','foreign')`).toEqual([{id:'foreign'}]);
    const grant=(await (await grants.POST(req(identity))).json()).access_token;
    const manifest=await (await context.GET(req(undefined,grant,'GET'))).json();
    expect(manifest.briefs[0].publication.sources[0].message_id).toBe('ref');
    const nested=await lifecycle.POST(req({native_id:randomUUID(),run_id:randomUUID(),action:'start',title:'Verify inherited delivery',project_key,parent_native_id:identity.native_id}));
    expect((await raw`SELECT parent_id FROM tasks WHERE id=${(await nested.json()).task_id}`)[0].parent_id).toBe(id);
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
  it('opens visible legacy Codex imports without granting continuation or guessing native IDs',async()=>{
    const {taskDetail}=await import('../src/lib/task-views');
    const {sessionActions}=await import('../src/lib/task-types');
    const actor={kind:'user' as const,userId:'u1',isAdmin:true,displayName:'One'};
    const thread=randomUUID(),key='win-test:codex:'+thread;
    await raw`INSERT INTO tasks(id,title,completed) VALUES ('tsk_old','Imported',true)`;
    await raw`INSERT INTO sessions(id,title,task_id,external_key,device_id,agent_name)
      VALUES ('ses_old','Imported','tsk_old',${key},'win-test','codex')`;
    const detail=async()=>(await taskDetail(actor,'tsk_old'))!.sessions[0];
    const legacy=await detail();
    expect(legacy).toMatchObject({codex_thread_id:thread,can_copy_resume:false});
    expect(sessionActions(legacy,'win-test')).toEqual({primary:'open',href:'codex://threads/'+thread});
    expect(sessionActions(legacy,'other')).toEqual({primary:'view',href:null});
    expect(sessionActions(legacy,null)).toEqual({primary:'open',href:'codex://threads/'+thread});
    expect(await taskDetail({...actor,isAdmin:false},'tsk_old')).toBeNull();
    await raw`UPDATE tasks SET owner_user_id='u1' WHERE id='tsk_old'`;
    await raw`UPDATE sessions SET owner_user_id='u1' WHERE id='ses_old'`;
    const owned=await detail();
    expect(owned.can_copy_resume).toBe(true);
    expect(sessionActions(owned,'win-test').primary).toBe('open');
    expect(sessionActions(owned,'other')).toEqual({primary:'copy',href:null});
    expect(sessionActions(owned,null).primary).toBe('copy');
    await raw`UPDATE sessions SET owner_user_id='u2' WHERE id='ses_old'`;
    expect(await detail()).toMatchObject({codex_thread_id:null,can_copy_resume:false});
    await raw`UPDATE sessions SET owner_user_id='u1',class='group' WHERE id='ses_old'`;
    expect(await detail()).toMatchObject({codex_thread_id:null,can_copy_resume:false});
    await raw`UPDATE sessions SET class='trusted',archived=true WHERE id='ses_old'`;
    expect(await detail()).toMatchObject({codex_thread_id:null,can_copy_resume:false});
    await raw`INSERT INTO sessions(id,title,task_id,external_key,device_id,agent_name) VALUES
      ('ses_wrong','Other machine','tsk_old',${'other:codex:'+randomUUID()},'win-test','codex'),
      ('ses_bad','Invalid UUID','tsk_old',${key+'?x'},'win-test','codex')`;
    const rows=(await taskDetail(actor,'tsk_old'))!.sessions;
    expect(rows).toHaveLength(3);
    expect(rows.every(s=>s.codex_thread_id===null)).toBe(true);
  });
  it('binds one fresh local thread to an owned, unassigned board task without rewriting it',async()=>{
    const issue=await import('../src/app/api/v1/tasks/[id]/launch/route');
    const preview=await import('../src/app/api/v1/plugin/task-launch/route');
    const {taskDetail}=await import('../src/lib/task-views');
    const id='tsk_launch', second='pcpi_'+'f'.repeat(64);
    const detail=()=>taskDetail({kind:'user',userId:'u1',isAdmin:false,displayName:'One'},id);
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES (${id},'Launch from board','u1'),('tsk_others','Other board','u2')`;
    await raw`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
      SELECT 'pin_second','u1','second','Second',${hash(second)},desired_config,credential_expires_at FROM plugin_instances WHERE id='pin_life'`;
    const ticket=(user=browser,task=id)=>issue.POST(req({instance_id:'pin_life'},user),{params:{id:task}});
    expect((await detail())?.task.can_launch).toBe(true);
    expect((await ticket({...browser,csrfValue:''})).status).toBe(403);
    expect((await ticket(other)).status).toBe(403);
    expect((await ticket(browser,'tsk_others')).status).toBe(403);
    const expired=await (await ticket()).json();
    await raw`UPDATE events SET created_at=now()-interval '2 minutes' WHERE id=${'evt_launch_'+hash(expired.ticket)}`;
    expect((await preview.POST(req(expired))).status).toBe(403);
    const first=await (await ticket()).json();
    expect((await preview.POST(req(first,second))).status).toBe(403);
    expect(await (await preview.POST(req(first))).json()).toMatchObject({task_id:id,title:'Launch from board'});
    expect((await start(run,{launch_ticket:first.ticket})).status).toBe(409);
    expect((await start(run,{action:'heartbeat',launch_ticket:first.ticket})).status).toBe(400);
    const bind=(launch_ticket:string)=>start(randomUUID(),{native_id:randomUUID(),launch_ticket,title:'Generated agent name',summary:'Generated summary'});
    const before=await raw`SELECT count(*) FROM tasks`;
    const candidates=[first.ticket,(await (await ticket()).json()).ticket];
    const results=await Promise.all(candidates.map(bind));
    expect(results.map(r=>r.status).sort()).toEqual([200,409]);
    expect((await results.find(r=>r.ok)!.json()).task_id).toBe(id);
    expect(await raw`SELECT count(*) FROM tasks`).toEqual(before);
    expect((await detail())?.task).toMatchObject({can_launch:false,session_count:1,title:'Launch from board',description:null});
    expect((await ticket()).status).toBe(409);
    await raw`UPDATE sessions SET archived=true WHERE task_id=${id}`;
    const [used]=await raw`SELECT id FROM events WHERE action='task.launch_bound' AND details_json->>'task_id'=${id}`;
    const winner=candidates[results.findIndex(r=>r.ok)];
    expect(used.id).toBe('evt_launch_used_'+hash(winner));
    expect((await bind(winner)).status).toBe(403);
    await raw`UPDATE tasks SET completed=true WHERE id=${id}`;
    expect((await ticket()).status).toBe(409);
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
});
