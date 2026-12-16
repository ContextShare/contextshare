import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const base = process.env.PCP_TEST_DATABASE_URL;
const target = base ? new URL(base) : undefined;
const safe = target && /test/i.test(target.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const credential = (id: string) => 'pcpi_' + hash(id);
const contextUrl = 'https://pcp.test/api/v1/agent/context';
const ruleUrl = 'https://pcp.test/api/v1/rules/library';
const selected = '?level=L1';
const bytes = (data: unknown) => Buffer.byteLength(JSON.stringify(data), 'utf8');
const receipts = (result: {revision:string; rules_revision:string}) => ({
  'x-pcp-l1-revision':result.revision, 'x-pcp-rules-revision':result.rules_revision,
});
type Revision = {id:string; revision:number};

describe.skipIf(!safe)('L1 context bootstrap and independent Rules receipts (disposable PostgreSQL)', () => {
  const name = 'pcp_test_bootstrap_' + randomUUID().replaceAll('-', '');
  const run = randomUUID();
  let created = false;
  let sql: ReturnType<typeof postgres>;
  let owner: {sessionValue:string; csrfValue:string};
  let context: typeof import('../src/lib/task-context');
  let plugin: typeof import('../src/lib/plugin-auth');
  let api: typeof import('../src/app/api/v1/agent/context/route');
  let library: typeof import('../src/app/api/v1/rules/library/route');

  beforeAll(async () => {
    if (!safe || !target || !base) throw Error('A disposable PostgreSQL test server is required');
    const admin = postgres(base, {max:1});
    try {
      await admin`CREATE DATABASE ${admin(name)}`;
      created = true;
    } finally { await admin.end(); }
    target.pathname = '/' + name;
    vi.stubEnv('DATABASE_URL', target.href);
    vi.stubEnv('PCP_RULES_ENABLED','true');
    vi.stubEnv('PCP_RULES_DELIVERY','true');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP','');
    vi.stubEnv('PCP_ADMIN_TOKEN',randomBytes(32).toString('hex'));
    vi.stubEnv('PCP_INSTANCE_SECRET',randomBytes(32).toString('hex'));
    execFileSync(process.execPath,['scripts/deploy-init.js'],{env:process.env,stdio:'pipe',timeout:20_000});
    sql = postgres(target.href,{onnotice:()=>{}});
    await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES
      ('owner','test','one','First'),('other','test','two','Second')`;
    await sql`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
      VALUES ('project','git:example.test/owner/project','Test project','owner')`;
    owner = await (await import('../src/lib/web-session')).createWebSession('owner');
    context = await import('../src/lib/task-context');
    plugin = await import('../src/lib/plugin-auth');
    api = await import('../src/app/api/v1/agent/context/route');
    library = await import('../src/app/api/v1/rules/library/route');
  }, 30_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql?.end();
    if (!created || !base) return;
    const admin = postgres(base, {max:1});
    try { await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`; }
    finally { await admin.end(); }
  });

  beforeEach(async () => {
    if (!created || target?.pathname !== '/' + name) throw Error('Missing isolated database');
    // Task versions deliberately survive task deletion, so clear them too.
    await sql`TRUNCATE TABLE tasks, task_versions, sessions, plugin_instances, task_bridges CASCADE`;
    await sql`INSERT INTO tasks(id,title,parent_id,owner_user_id,description) VALUES
      ('root','Excluded root',null,'owner','Excluded root brief'),
      ('branch','Excluded parent','root','owner','Excluded parent brief'),
      ('leaf','Selected','branch','owner','First draft'),
      ('peer','Excluded sibling','branch','owner','Excluded sibling brief'),
      ('child','Excluded child','leaf','owner','Excluded child brief'),
      ('outside','Excluded project peer',null,'owner','Excluded project brief')`;
    await sql`INSERT INTO task_projects(task_id,project_id) VALUES ('root','project'),('outside','project')`;
    await sql`UPDATE tasks SET title='Current',description='Current task' WHERE id='leaf'`;
    await sql`INSERT INTO sessions(id,title,owner_user_id,task_id,project_id,context_summary)
      SELECT 's-'||id,title,'owner',id,'project',
        CASE WHEN id='leaf' THEN 'Current summary' ELSE 'Excluded summary' END FROM tasks`;
    await sql`INSERT INTO sessions(id,title,owner_user_id,task_id,project_id,class,archived,context_summary) VALUES
      ('before','Previous','owner','leaf','project','trusted',false,'Previous session summary'),
      ('second','Second','owner','leaf','project','trusted',false,null),
      ('private','Excluded user','other','leaf',null,'trusted',false,null),
      ('archived','Excluded archive','owner','leaf','project','trusted',true,null),
      ('group','Excluded group','owner','leaf','project','group',false,null)`;
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at) VALUES
      ('prior','before',1,'user','Prior user question',now()),
      ('answer','before',2,'assistant','Prior answer',now()),
      ('parent-message','s-branch',1,'user','Excluded parent message',now()),
      ('foreign-message','private',1,'user','Excluded foreign message',now())`;
    const config = sql.json({schema_version:1,sync_enabled:true,poll_seconds:30});
    await sql`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
      VALUES ('reader','owner','device-one','First',${hash(credential('reader'))},${config},now()+interval '1 day'),
        ('alternate','owner','device-two','Other',${hash(credential('alternate'))},${config},now()+interval '1 day')`;
    await sql`INSERT INTO connection_sessions(instance_id,session_id,purpose)
      VALUES ('reader','s-leaf','upload'),('reader','second','upload'),('alternate','s-leaf','upload')`;
    await sql`INSERT INTO session_writer_locks(session_id,run_id,owner_key,expires_at)
      SELECT id,${run},'plugin:reader',now()+interval '5 minutes' FROM sessions WHERE id IN ('s-leaf','second')`;
  });

  async function grant(id='s-leaf', device='reader', runId:string=run) {
    const actor = await plugin.authenticatePlugin(new NextRequest(contextUrl,
      {headers:{authorization:'Bearer '+credential(device)}}));
    const result = await context.mintContextGrant(actor!,id,runId);
    if (!result.enabled) throw Error('Expected an active reader');
    return result.access_token;
  }

  async function read(token:string, query=selected, headers:Record<string,string>={}, status=200) {
    const res = await api.GET(new NextRequest(contextUrl+query,{headers:{authorization:'Bearer '+token,...headers}}));
    const body = await res.json();
    expect(res.status,body.code).toBe(status);
    expect(res.headers.get('cache-control')).toBe('no-store');
    return body;
  }

  async function edit(taskId:string | null, change:object, status=200): Promise<Revision> {
    const res = await library.PUT(new NextRequest(ruleUrl,{
      method:'PUT', headers:{'content-type':'application/json',cookie:'__Host-pcp_session='+owner.sessionValue,
        'x-pcp-csrf':owner.csrfValue},
      body:JSON.stringify({projectId:'project',taskId,rationale:'Owner review',...change}),
    }));
    const result = await res.json();
    expect(res.status,result.code).toBe(status);
    return {id:result.id,revision:result.revision};
  }

  async function publish(taskId:string | null, text:string, title='Rule', paths:string[]=[]) {
    const saved = await edit(taskId,{action:'save',id:null,revision:0,text,title,paths});
    return edit(taskId,{action:'publish',id:saved.id,revision:saved.revision});
  }

  const measurements = () => sql`SELECT details_json AS d FROM events WHERE action='context.usage'
    AND session_id='s-leaf' AND details_json->>'kind'='L1' ORDER BY created_at`;

  it('selects L1 by header or query and returns just the task, recent owner edits and personal session index', async () => {
    await sql`INSERT INTO task_published_briefs(task_id,publisher,revision,body) VALUES
      ('branch','owner',1,'{"goal":"Excluded publication"}'),
      ('leaf','owner',1,'{"goal":"Reviewed goal","sources":["prior","parent-message","foreign-message"]}')`;
    await sql`INSERT INTO task_versions(id,task_id,action,actor,before_snapshot_json,after_snapshot_json) VALUES
      ('prior-owner','leaf','task.updated','private-actor',
        '{"owner_user_id":"other","title":"Excluded prior title"}',
        '{"owner_user_id":"owner","title":"Current"}'),
      ('transfer','leaf','task.updated','private-actor',
        '{"owner_user_id":"owner","title":"Excluded transfer"}',
        '{"owner_user_id":"other","title":"Excluded prior title"}')`;
    const token = await grant();
    const first = await read(token);
    const alternate = await read(token,'',{'X-PCP-Context-Level':'L1'});
    expect(alternate).toEqual(first);
    expect(first).toMatchObject({
      level:'L1',home_session_id:'s-leaf',task_id:'leaf',unchanged:false,rules_unchanged:false,
      revision:expect.stringMatching(/^[a-f0-9]{64}$/),rules_revision:expect.stringMatching(/^[a-f0-9]{64}$/),
      siblings:[],next_offset:null,
      briefs:[{task_id:'leaf',title:'Current',description:'Current task',publication:{
        goal:'Reviewed goal',sources:[{session_id:'before',message_id:'prior',ordinal:1}],
      }}],
      history:[{title:'Selected',description:'First draft',truncated:false}],
    });
    expect(first.sources.map((s:{id:string})=>s.id).sort()).toEqual(['before','s-leaf','second']);
    expect(first.sources).toContainEqual(expect.objectContaining({
      id:'before',summary:'Previous session summary',history_url:'/api/v1/agent/context/sources/before/messages',
    }));
    expect(JSON.stringify(first)).not.toMatch(/Excluded|private-actor|before_snapshot_json|Prior user|Prior answer|parent-message|foreign-message/);
    for (const query of ['?level=L2','?level=','?level=L1&level=L1','?level=L1&offset=-1',
        '?level=L1&offset=1&offset=2','?level=L1&offset=1e2']) {
      await read(token,query,{},400);
    }
    await read(token,selected,{'x-pcp-context-level':'L3'},400);
    await read(token,'?level=L2',{'x-pcp-context-level':'L1'},400);
    expect(await measurements()).toHaveLength(2);
  });

  it('checks just the active path and same-task sessions until discovery is requested', async () => {
    await publish('root','Inherited');
    const token=await grant();
    const narrow=await context.resolveContextGrant(token,'home');
    expect(narrow.ancestors.map(t=>t.id)).toEqual(['leaf','branch','root']);
    expect(narrow.siblings).toEqual([]);
    expect([...narrow.readableTasks.keys()]).toEqual(['leaf']);
    expect(narrow.sources.map(s=>s.id).sort()).toEqual(['before','s-leaf','second']);
    expect(narrow.scopeHash).toBe(narrow.homeHash);
    const initial=await read(token);
    expect(initial.rules.text).toBe('Inherited');
    await sql`INSERT INTO sessions(id,title,owner_user_id,task_id)
      SELECT 'extra-'||n,'Other','owner','peer' FROM generate_series(1,100) n`;
    const repeat=await read(token,selected,receipts(initial));
    expect(repeat).toMatchObject({unchanged:true,rules_unchanged:true,sources:[]});
    expect((await context.resolveContextGrant(token,'home')).scopeHash).toBe(narrow.scopeHash);
    const [a,b]=await Promise.all([context.resolveContextGrant(token,'membership'),
      context.resolveContextGrant(token,'membership')]);
    expect(a.sources.filter(s=>s.task_id==='peer')).toHaveLength(101);
    expect(a.scopeHash).toBe(b.scopeHash);
    expect(a.scopeHash).not.toBe(narrow.scopeHash);
    expect((await context.resolveContextGrant(token,'home')).scopeHash).toBe(a.scopeHash);
    expect((await read(token,selected,receipts(initial))).rules_unchanged).toBe(true);
  });

  it('checks broader membership again on demand without forgetting an earlier change during L1', async () => {
    const token=await grant();
    const initial=await read(token);
    const before=await context.resolveContextGrant(token,'membership');
    expect(before.sources.some(s=>s.id==='s-peer')).toBe(true);
    await sql`UPDATE sessions SET mode='locked' WHERE id='s-peer'`;
    expect((await read(token,selected,receipts(initial))).unchanged).toBe(true);
    await expect(context.resolveContextGrant(token,'membership')).rejects.toMatchObject({code:'CONTEXT_SCOPE_CHANGED'});
    await read(token,selected,receipts(initial),401);
    expect((await context.resolveContextGrant(await grant(),'membership')).sources.some(s=>s.id==='s-peer')).toBe(false);
  });

  it('rejects changed home membership even before the first broader read', async () => {
    const token=await grant();
    const first=await read(token);
    await sql`UPDATE sessions SET mode='locked' WHERE id='before'`;
    await read(token,selected,receipts(first),403);
    await read(token,selected,receipts(first),401);
    const fresh=await read(await grant(),selected,receipts(first));
    expect(fresh.unchanged).toBe(false);
    expect(fresh.sources.some((s:{id:string})=>s.id==='before')).toBe(false);
  });

  it('returns a body-free receipt only for an authorized, unchanged L1 refresh with both validators', async () => {
    const token = await grant();
    const prefer = {Prefer:'return=minimal'};
    const first = await read(token,selected,prefer);
    const headers = {...prefer,...receipts(first)};
    const expected = hash(JSON.stringify([first.home_session_id,first.task_id,first.revision,first.rules_revision]));
    for (const query of [selected,selected+'&offset=0']) {
      const response = await api.GET(new NextRequest(contextUrl+query,{
        headers:{authorization:'Bearer '+token,...headers},
      }));
      expect(response.status).toBe(204);
      expect(await response.text()).toBe('');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('preference-applied')).toBe('return=minimal');
      expect(response.headers.get('x-pcp-l1-receipt')).toBe(expected);
    }
    expect(await read(token,selected,receipts(first))).toMatchObject({unchanged:true,rules_unchanged:true});
    expect(await read(token,selected,{...headers,'x-pcp-l1-revision':hash('old task')}))
      .toMatchObject({unchanged:false,rules_unchanged:true,briefs:[{task_id:'leaf'}]});
    expect(await read(token,selected,{...headers,'x-pcp-rules-revision':hash('old rules')}))
      .toMatchObject({unchanged:true,rules_unchanged:false});
    const page = selected+'&offset=1';
    const later = await read(token,page);
    expect(await read(token,page,{...prefer,...receipts(later)}))
      .toMatchObject({unchanged:false,sessions_only:true,sources:later.sources});
    await sql`UPDATE plugin_instances SET revoked=true WHERE id='reader'`;
    await read(token,selected,headers,401);
  });

  it.each([['before','leaf'],['s-branch','branch']])('retains JSON for a minimal refresh with continuation %s', async (source,parent) => {
    await sql`INSERT INTO session_continuations(destination_id,source_id,parent_id,owner_user_id,platform)
      VALUES ('s-leaf',${source},${parent},'owner','win32')`;
    const token = await grant();
    const first = await read(token);
    const repeat = await read(token,selected,{Prefer:'return=minimal',...receipts(first)});
    expect(repeat).toMatchObject({unchanged:true,rules_unchanged:true,
      continuation:{source_id:source,parent_id:parent,revision:first.continuation.revision}});
  });

  it('limits historical edits and session previews before pagination and excludes sessions under other tasks', async () => {
    await sql`INSERT INTO sessions(id,task_id,owner_user_id,title,context_summary)
      SELECT 'early-'||n,'leaf','owner',repeat('A',200),repeat('B',320) FROM generate_series(1,12) n`;
    for (let i=0; i<5; i++) {
      await sql`UPDATE tasks SET title=${'Edit '+i},description=repeat('x',500) WHERE id='leaf'`;
    }
    const token = await grant();
    const first = await read(token);
    expect(first.history).toHaveLength(3);
    expect(first.history.map((h:{title:string})=>h.title)).toEqual(['Edit 3','Edit 2','Edit 1']);
    expect(first.history.every((h:{description:string;truncated:boolean})=>h.truncated && h.description.length===220)).toBe(true);
    expect(first.sources).toHaveLength(12);
    expect(first.next_offset).toBe(12);
    const next = await read(token,selected+'&offset=12',receipts(first));
    expect(next.next_offset).toBeNull();
    expect(next).toMatchObject({sessions_only:true,briefs:[],history:[]});
    expect(next.rules ?? null).toBeNull();
    expect(next.sources).toHaveLength(3);
    const all = [...first.sources,...next.sources];
    expect(new Set(all.map(s=>s.id)).size).toBe(15);
    expect(all.every(s=>s.task_id==='leaf')).toBe(true);
    expect(all.find(s=>s.id==='early-1')).toMatchObject({title:'A'.repeat(180),summary:'B'.repeat(240)});
    expect(JSON.stringify(all)).not.toMatch(/Excluded/);
  });

  it('updates an edited same-task preview without reloading history on each writer heartbeat', async () => {
    const token=await grant();
    const first=await read(token);
    await sql`UPDATE sessions SET context_summary='Edited preview' WHERE id='before'`;
    const next=await read(token,selected,receipts(first));
    expect(next).toMatchObject({unchanged:false,rules_unchanged:true});
    expect(next.sources.find((s:{id:string})=>s.id==='before').summary).toBe('Edited preview');
    await sql`UPDATE sessions SET updated_at=clock_timestamp() WHERE id='before'`;
    expect(await read(token,selected,receipts(next))).toMatchObject({unchanged:true,sources:[]});
  });

  it('loads only selected titles and no summaries when checking membership for an explicit read',async()=>{
    const token=await grant();
    const scope=await context.resolveContextGrant(token,'membership');
    expect(scope.sources.length).toBeGreaterThan(3);
    expect(scope.sources.every(s=>s.title==='' && s.summary===null && s.state===null)).toBe(true);
    const single=await context.resolveContextGrant(token,{sourceIds:['before','private']});
    expect(single.sources.filter(s=>s.title).map(s=>s.id)).toEqual(['before']);
    expect(single.sources.every(s=>s.summary===null)).toBe(true);
    expect(single.scopeHash).toBe(scope.scopeHash);
    const selectedPage=await read(token);
    expect(selectedPage.sources.find((s:{id:string})=>s.id==='before').summary).toBe('Previous session summary');
  });

  it('keeps a same-task continuation preview even when it is outside the selected page',async()=>{
    await sql`INSERT INTO sessions(id,task_id,title,owner_user_id,created_at)
      SELECT 'new-'||n,'leaf','New session '||n,'owner',now()+interval '1 day' FROM generate_series(1,15) n`;
    await sql`INSERT INTO session_continuations(destination_id,source_id,parent_id,owner_user_id,platform)
      VALUES ('s-leaf','before','leaf','owner','win32')`;
    const token=await grant();
    const first=await read(token);
    expect(first.sources.some((s:{id:string})=>s.id==='before')).toBe(false);
    expect(first.continuation).toMatchObject({title:'Previous',summary:'Previous session summary'});
    const more=await read(token,selected+'&offset='+first.next_offset);
    expect(more.sources.find((s:{id:string})=>s.id==='before')).toMatchObject({title:'Previous',summary:'Previous session summary'});
    expect(more.continuation).toMatchObject({binding_only:true,source_id:'before',parent_id:'leaf'});
    expect(more.continuation).not.toHaveProperty('recent');
    expect(more.continuation).not.toHaveProperty('summary');
    expect(more.briefs).toEqual([]);
    expect(more.history).toEqual([]);
  });

  it('suppresses the active writer’s generated task rewrites while retaining explicit history, owner edits and publications', async () => {
    const {db} = await import('../src/lib/db');
    const {updateLifecycleMetadata} = await import('../src/lib/session-lifecycle');
    const key = 'device-one:codex:'+randomUUID();
    await sql`UPDATE sessions SET task_id=NULL WHERE task_id='leaf' AND id<>'s-leaf'`;
    await sql`UPDATE sessions SET external_key=${key},generated_title=title,
      generated_summary=context_summary WHERE id='s-leaf'`;
    await sql`UPDATE tasks SET external_key=${key},generated_title=title,
      description='First request',generated_description='First request' WHERE id='leaf'`;
    const write=(n:number)=>db.transaction(tx=>updateLifecycleMetadata(tx,'s-leaf',
      {title:'Automatic heading '+n,summary:'Latest request '+n},'plugin:reader'));
    const token=await grant();
    const initial=await read(token);
    expect(initial.briefs[0].description).toBe('First request');
    for (let n=1;n<=4;n++) {
      await write(n);
      expect(await read(token,selected,receipts(initial))).toMatchObject({
        unchanged:true,rules_unchanged:true,history:[],sources:[],briefs:[],
      });
    }
    const explicit=await read(token);
    expect(explicit.briefs[0]).toMatchObject({description:'Latest request 4',generated:true});
    expect(explicit.history).toEqual(initial.history);
    expect(explicit.revision).toEqual(initial.revision);
    const [versions]=await sql`SELECT count(*)::int AS n FROM task_versions
      WHERE task_id='leaf' AND actor='plugin:reader' AND action='task.updated'`;
    expect(versions.n).toBe(4);
    await sql`INSERT INTO task_published_briefs(task_id,publisher,revision,body)
      VALUES ('leaf','owner',1,'{"goal":"Published result"}')`;
    const published=await read(token,selected,receipts(initial));
    expect(published.unchanged).toBe(false);
    expect(published.briefs[0].publication.goal).toBe('Published result');
    await write(5);
    expect((await read(token,selected,receipts(published))).unchanged).toBe(true);
    await sql`UPDATE tasks SET description='A specific owner goal' WHERE id='leaf'`;
    const edited=await read(token,selected,receipts(published));
    expect(edited.unchanged).toBe(false);
    expect(edited.briefs[0].description).toBe('A specific owner goal');
    await write(6);
    expect((await read(token,selected,receipts(edited))).unchanged).toBe(true);
    expect((await read(token)).briefs[0].description).toBe('A specific owner goal');
  });

  it('checks an explicit handoff once and validates only the five visible L1 turns afterward', async () => {
    await sql`INSERT INTO session_continuations(destination_id,source_id,parent_id,owner_user_id,platform)
      VALUES ('s-leaf','before','leaf','owner','win32')`;
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT 'turn-'||n,'before',n,'assistant',repeat('a',700)||n,now() FROM generate_series(3,8) n`;
    const token = await grant();
    const verify = {'X-PCP-Verify-Continuation':'1'};
    const initial = await read(token,selected,verify);
    const legacy = await read(token,'');
    expect(legacy.continuation).not.toHaveProperty('preview_only');
    expect(legacy.continuation).not.toHaveProperty('handoff_revision');
    expect(initial.continuation).toMatchObject({
      preview_only:true,handoff_revision:legacy.continuation.revision,recent:legacy.continuation.recent,
    });
    expect(initial.continuation.recent.map((r:{ordinal:number})=>r.ordinal)).toEqual([4,5,6,7,8]);
    expect(initial.continuation.recent[4].content).toHaveLength(700);
    const normal = await read(token);
    expect(normal.revision).toBe(initial.revision);
    expect(normal.continuation.revision).toBe(initial.continuation.revision);
    expect(normal.continuation).not.toHaveProperty('handoff_revision');
    expect((await read(token,selected+'&offset=12',verify)).continuation).not.toHaveProperty('handoff_revision');

    await sql`UPDATE messages SET content='Older unseen edit' WHERE id='prior'`;
    await sql`UPDATE messages SET content=repeat('a',700)||'Changed after preview' WHERE id='turn-8'`;
    const unchanged = await read(token,selected,receipts(initial));
    expect(unchanged).toMatchObject({unchanged:true,continuation:{preview_only:true,revision:initial.continuation.revision}});
    expect(unchanged.continuation).not.toHaveProperty('handoff_revision');
    const changedLegacy = await read(token,'');
    expect(changedLegacy.continuation.revision).not.toBe(legacy.continuation.revision);
    expect(changedLegacy.continuation.recent).toEqual(legacy.continuation.recent);
    expect((await read(token,selected,verify)).continuation.handoff_revision).toBe(changedLegacy.continuation.revision);

    await sql`UPDATE messages SET content='Visible edit' WHERE id='turn-8'`;
    const changed = await read(token,selected,receipts(initial));
    expect(changed.unchanged).toBe(false);
    expect(changed.continuation.revision).not.toBe(initial.continuation.revision);
    expect(changed.continuation.recent[4].content).toBe('Visible edit');
    await sql`DELETE FROM messages WHERE id='turn-8'`;
    const shorter = await read(token,selected,receipts(changed));
    expect(shorter.unchanged).toBe(false);
    expect(shorter.continuation.recent.map((r:{ordinal:number})=>r.ordinal)).toEqual([3,4,5,6,7]);
  });

  it('keeps generated task metadata separate from the L1 continuation receipt', async () => {
    const key = 'device-one:codex:'+randomUUID();
    await sql`UPDATE sessions SET external_key=${key} WHERE id='s-leaf'`;
    await sql`UPDATE tasks SET external_key=${key},title='Auto',generated_title='Auto',
      description='Initial',generated_description='Initial' WHERE id='leaf'`;
    await sql`INSERT INTO session_continuations(destination_id,source_id,parent_id,owner_user_id,platform)
      VALUES ('s-leaf','before','leaf','owner','win32')`;
    const token = await grant();
    const initial = await read(token);
    const legacy = await read(token,'');
    // Model an imported paired task with an existing continuation. Normal
    // lifecycle updates leave multi-session task metadata alone.
    await sql.begin(async tx=>{
      await tx`SELECT set_config('pcp.actor','plugin:reader',true)`;
      await tx`UPDATE tasks SET title='New auto',generated_title='New auto',
        description='Generated',generated_description='Generated' WHERE id='leaf'`;
    });
    const repeat = await read(token,selected,receipts(initial));
    expect(repeat).toMatchObject({unchanged:true,continuation:{revision:initial.continuation.revision}});
    expect((await read(token)).briefs[0].description).toBe('Generated');
    expect((await read(token,'')).continuation.revision).not.toBe(legacy.continuation.revision);
    await sql`UPDATE tasks SET description='Owner decision' WHERE id='leaf'`;
    const manual = await read(token,selected,receipts(initial));
    expect(manual.unchanged).toBe(false);
    expect(manual.briefs[0].description).toBe('Owner decision');
    expect(manual.continuation.revision).toBe(initial.continuation.revision);
    await sql`UPDATE sessions SET context_summary='Changed source summary' WHERE id='before'`;
    const updated = await read(token,selected,receipts(manual));
    expect(updated.continuation.revision).not.toBe(manual.continuation.revision);
    expect(updated.continuation.summary).toBe('Changed source summary');
  });

  it('measures refresh traffic without counting the same-task continuation as repeated history', async () => {
    await sql`INSERT INTO session_continuations(destination_id,source_id,parent_id,owner_user_id,platform)
      VALUES ('s-leaf','before','leaf','owner','win32')`;
    const token = await grant();
    const first = await read(token);
    expect(first.continuation).toMatchObject({
      source_id:'before',parent_id:'leaf',summary:'Previous session summary',
      recent:[{role:'user',content:'Prior user question'},{role:'assistant',content:'Prior answer'}],
    });
    await sql`UPDATE sessions SET title='New writer title',context_summary='New writer summary' WHERE id='s-leaf'`;
    await sql`UPDATE tasks SET description='Excluded parent edit' WHERE id='branch'`;
    const repeat = await read(token,'',{'x-pcp-context-level':'L1',...receipts(first)});
    expect(repeat).toMatchObject({
      unchanged:true,rules_unchanged:true,briefs:[],sources:[],history:[],siblings:[],next_offset:null,
      continuation:{source_id:'before',parent_id:'leaf',revision:first.continuation.revision},
    });
    expect(repeat.rules).toBeUndefined();
    expect(repeat.continuation.recent).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(repeat))).toBeLessThan(1024);
    expect(JSON.stringify(repeat)).not.toMatch(/Prior |Previous|Current|Excluded|New writer|Selected/);
    const refreshed = await measurements();
    expect(refreshed).toHaveLength(2);
    expect(refreshed[1].d).toMatchObject({
      bytes:bytes(repeat),other_session_bytes:0,other_sessions:[],content_bytes:0,
      l1:{result:'unchanged',history_saved_bytes:expect.any(Number),rules_saved_bytes:expect.any(Number)},
    });
    // The comparison is against the current response without validators.
    // Even changes to an ignored writer title can alter its exact size.
    const complete = await read(token);
    const withRules = {...repeat, rules:complete.rules, rules_unchanged:false};
    expect(refreshed[1].d.l1).toEqual({
      result:'unchanged',full_bytes:bytes(complete),
      history_saved_bytes:bytes(complete)-bytes(withRules),rules_saved_bytes:bytes(withRules)-bytes(repeat),
    });
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      VALUES ('late','before',3,'user','New source turn',now())`;
    const latest = await read(token,selected,receipts(first));
    expect(latest).toMatchObject({unchanged:false,rules_unchanged:true});
    expect(latest.continuation.recent[2].content).toBe('New source turn');
    expect(await measurements()).toHaveLength(4);
  });

  it('keeps only a legacy continuation binding when the source belongs to the parent', async () => {
    await sql`INSERT INTO session_continuations(destination_id,source_id,parent_id,owner_user_id,platform)
      VALUES ('s-leaf','s-branch','branch','owner','win32')`;
    const token=await grant();
    const result=await read(token);
    expect(result.continuation).toMatchObject({source_id:'s-branch',parent_id:'branch',binding_only:true});
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      VALUES ('parent-new','s-branch',99,'user','New parent content',now())`;
    const repeat=await read(token,selected,receipts(result));
    expect(repeat.unchanged).toBe(true);
    expect(repeat.continuation).toEqual(result.continuation);
    expect(JSON.stringify(repeat)).not.toContain('New parent content');
    expect(result.continuation).not.toHaveProperty('recent');
    expect(result.continuation).not.toHaveProperty('title');
    expect(result.continuation).not.toHaveProperty('summary');
    expect(result.sources.every((s:{task_id:string})=>s.task_id==='leaf')).toBe(true);
    expect(JSON.stringify(result)).not.toContain('Excluded');
    expect((await measurements())[0].d.other_task_bytes).toBe(0);
  });

  it('delivers published project and ancestor Rules in order, then isolates task edits, added instructions and draft changes', async () => {
    const project = 'Project instructions';
    const root = 'Root instructions';
    const parent = 'Parent instructions';
    const child = 'Local instructions';
    const append = 'Additional work';
    // Opposite alphabetical order makes ancestor precedence observable.
    await publish(null,project,'Z project');
    const rootNode = await publish('root',root,'Z root');
    await publish('branch',parent,'X parent');
    const leaf = await publish('leaf',child,'A local');
    await publish('peer','Excluded sibling rules');
    await publish('outside','Excluded project rules');
    await edit('leaf',{action:'save',...rootNode,text:'Override ancestor',title:'Override',paths:[]},404);
    const token = await grant();
    const first = await read(token);
    expect(first.rules).toMatchObject({status:'ready',text:[project,root,parent,child].join('\n\n')});
    expect(JSON.stringify(first)).not.toMatch(/Excluded|Override ancestor/);
    const [{d}] = await measurements();
    expect(d.bytes).toBe(bytes(first));
    expect(d.l1).toEqual({result:'history',full_bytes:bytes(first),history_saved_bytes:0,rules_saved_bytes:0});
    expect(d.other_task_bytes).toBe(0);
    expect(JSON.stringify(d)).not.toMatch(/instructions|Previous|Selected/);

    await sql`UPDATE tasks SET description='Different goal' WHERE id='leaf'`;
    const changed = await read(token,selected,receipts(first));
    expect(changed).toMatchObject({unchanged:false,rules_unchanged:true,rules_revision:first.rules_revision});
    expect(changed.briefs[0].description).toBe('Different goal');
    expect(changed.history[0].description).toBe('Current task');
    expect(changed.revision).not.toBe(first.revision);
    expect(changed.rules).toBeUndefined();

    await publish('leaf',append,'B local');
    const appended = await read(token,selected,receipts(changed));
    expect(appended).toMatchObject({unchanged:true,rules_unchanged:false,briefs:[],history:[],sources:[]});
    expect(appended.rules.text).toBe([project,root,parent,child,append].join('\n\n'));
    const nextText = 'Updated local instructions';
    const draft = await edit('leaf',{action:'save',...leaf,text:nextText,title:'A local',paths:[]});
    const waiting = await read(token,selected,receipts(appended));
    expect(waiting).toMatchObject({unchanged:true,rules_unchanged:true});
    expect(waiting.rules).toBeUndefined();
    await edit('leaf',{action:'publish',...draft});
    const edited = await read(token,selected,receipts(appended));
    expect(edited).toMatchObject({unchanged:true,rules_unchanged:false,revision:appended.revision});
    expect(edited.rules.text).toBe([project,root,parent,nextText,append].join('\n\n'));
    expect(edited.rules_revision).not.toBe(appended.rules_revision);
    const repeat = await read(token,selected,receipts(edited));
    expect(repeat).toMatchObject({unchanged:true,rules_unchanged:true,history:[],briefs:[],sources:[]});
    expect(repeat.rules).toBeUndefined();
    const rows = await measurements();
    expect(rows.map(r=>r.d.bytes)).toEqual([first,changed,appended,waiting,edited,repeat].map(bytes));
    expect(rows.map(r=>r.d.l1.result)).toEqual(['history','history','rules_only','unchanged','rules_only','unchanged']);
    const fullChanged = {...changed,rules:first.rules,rules_unchanged:false};
    expect(rows[1].d.l1).toEqual({result:'history',full_bytes:bytes(fullChanged),
      history_saved_bytes:0,rules_saved_bytes:bytes(fullChanged)-bytes(changed)});
    const fullAppended = {...fullChanged,rules:appended.rules,rules_revision:appended.rules_revision};
    expect(rows[2].d.l1).toEqual({result:'rules_only',full_bytes:bytes(fullAppended),
      history_saved_bytes:bytes(fullAppended)-bytes(appended),rules_saved_bytes:0});
    expect(JSON.stringify(rows)).not.toMatch(/instructions|Previous|Selected|Additional work|Different goal/);
  }, 15_000);

  it('re-evaluates conditional paths and the current policy independently of a valid history receipt', async () => {
    await publish('root','Default instructions');
    await publish('leaf','Only docs','Documentation',['docs/**']);
    const token = await grant();
    const unknown = await read(token);
    expect(unknown.rules).toMatchObject({status:'paths_required',text:null});
    const docs = await read(token,selected+'&path=docs/readme.md',receipts(unknown));
    expect(docs).toMatchObject({unchanged:true,rules_unchanged:false,
      rules:{status:'ready',text:'Default instructions\n\nOnly docs'}});
    const source = await read(token,selected+'&path=src/index.ts',receipts(docs));
    expect(source).toMatchObject({unchanged:true,rules_unchanged:false,
      rules:{status:'ready',text:'Default instructions'}});
    expect((await measurements()).map(r=>r.d.l1.result)).toEqual(['history','rules_only','rules_only']);
    await read(token,selected+'&path=../private',receipts(source),400);
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('leaf','owner',false,'[]')`;
    await read(token,selected,receipts(unknown),403);
    await read(token,selected,receipts(unknown),401);
    expect(await measurements()).toHaveLength(3);
  });

  it('rejects receipt reuse across sessions, writer runs and account devices and still checks revoked credentials', async () => {
    await publish('root','Inherited');
    const token = await grant();
    const first = await read(token);
    const old = receipts(first);
    const complete = (result:typeof first) => {
      expect(result).toMatchObject({
        unchanged:false,rules_unchanged:false,rules:{text:'Inherited'},briefs:[{task_id:'leaf'}],
      });
      expect(result.revision).not.toBe(first.revision);
      expect(result.rules_revision).not.toBe(first.rules_revision);
    };
    complete(await read(await grant('second'),selected,old));
    const anotherRun = randomUUID();
    await sql`UPDATE session_writer_locks SET run_id=${anotherRun} WHERE session_id='s-leaf'`;
    const changed = await grant('s-leaf','reader',anotherRun);
    complete(await read(changed,selected,old));
    // Deliberately reuse the run ID with a different device.
    await sql`UPDATE session_writer_locks SET run_id=${run},owner_key='plugin:alternate' WHERE session_id='s-leaf'`;
    const next = await grant('s-leaf','alternate');
    const replacement = await read(next,selected,old);
    complete(replacement);
    await sql`UPDATE plugin_instances SET revoked=true WHERE id='alternate'`;
    await read(next,selected,receipts(replacement),401);
    expect(await measurements()).toHaveLength(3);
  });
});
