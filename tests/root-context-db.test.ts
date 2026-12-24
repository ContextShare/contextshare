import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { approvalInstalled } from '@features/approval/metadata';
import { standalone } from '../src/lib/component-mode';

const base = process.env.PCP_TEST_DATABASE_URL;
const target = base ? new URL(base) : undefined;
const safe = target && /test/i.test(target.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const credential = (id: string) => 'pcpi_' + hash(id);
const rank = vi.hoisted(() => vi.fn());
vi.mock('@features/search/engine', () => ({ searchSessions: rank }));

describe.skipIf(!safe)('on-demand task history (disposable PostgreSQL)', () => {
  const name = 'pcp_test_root_' + randomUUID().replaceAll('-', '');
  const run = randomUUID();
  let created = false;
  let sql: ReturnType<typeof postgres>;
  let browser: { sessionValue: string; csrfValue: string };
  let context: typeof import('../src/lib/task-context');
  let plugin: typeof import('../src/lib/plugin-auth');
  let index: typeof import('../src/app/api/v1/agent/context/route');
  let listing: typeof import('../src/app/api/v1/agent/context/tasks/route');
  let detail: typeof import('../src/app/api/v1/agent/context/tasks/[id]/route');
  let history: typeof import('../src/app/api/v1/agent/context/sources/[id]/messages/route');
  let search: typeof import('../src/app/api/v1/agent/context/search/route');

  beforeAll(async () => {
    if (!safe || !target || !base) throw Error('A disposable PostgreSQL test server is required');
    const admin = postgres(base, { max: 1 });
    try {
      await admin`CREATE DATABASE ${admin(name)}`;
      created = true;
    } finally { await admin.end(); }
    target.pathname = '/' + name;
    vi.stubEnv('DATABASE_URL', target.href);
    vi.stubEnv('PCP_APPROVAL_ENABLED', 'true');
    vi.stubEnv('PCP_SEARCH_URL', 'http://index.test');
    vi.stubEnv('PCP_SEARCH_ENABLED', 'true');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    vi.stubEnv('PCP_ADMIN_TOKEN', randomBytes(32).toString('hex'));
    vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
    execFileSync(process.execPath, ['scripts/deploy-init.js'], { env: process.env, stdio: 'pipe', timeout: 20_000 });
    sql = postgres(target.href, { onnotice: () => {} });
    await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES
      ('owner','test','1','First'),('other','test','2','Second')`;
    browser = await (await import('../src/lib/web-session')).createWebSession('owner');
    context = await import('../src/lib/task-context');
    plugin = await import('../src/lib/plugin-auth');
    index = await import('../src/app/api/v1/agent/context/route');
    listing = await import('../src/app/api/v1/agent/context/tasks/route');
    detail = await import('../src/app/api/v1/agent/context/tasks/[id]/route');
    history = await import('../src/app/api/v1/agent/context/sources/[id]/messages/route');
    search = await import('../src/app/api/v1/agent/context/search/route');
  }, 30_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql?.end();
    if (!created || !base) return;
    const admin = postgres(base, { max: 1 });
    try { await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`; }
    finally { await admin.end(); }
  });

  beforeEach(async () => {
    if (!created || target?.pathname !== '/' + name) throw Error('Missing isolated test database');
    await sql`TRUNCATE TABLE tasks, task_versions, sessions, projects, plugin_instances, task_bridges CASCADE`;
    // The index may return obsolete or out-of-scope IDs. Never trust them.
    rank.mockReset().mockResolvedValue({ ids: ['s-remote','s-deep','s-hidden','s-foreign'], semantic: false });
    await sql`INSERT INTO tasks(id,title,parent_id,owner_user_id,description) VALUES
      ('root','Root',NULL,'owner','Root brief'),
      ('left','Left','root','owner','Left brief'),
      ('home','Home','left','owner','Home brief'),
      ('sibling','Sibling','left','owner','Excluded brief'),
      ('child','Below home','home','owner','Excluded brief'),
      ('right','Right','root','owner','Excluded brief'),
      ('cousin','Cousin','right','owner','Excluded brief'),
      ('deep','Deep','cousin','owner','Excluded brief'),
      ('private','Private','right','owner','Excluded brief'),
      ('hidden','Hidden','private','owner','Excluded brief'),
      ('pinned','Independent policy','root','owner','Excluded brief'),
      ('foreign','Foreign branch','root','other','Excluded brief'),
      ('gap','Behind foreign branch','foreign','owner','Excluded brief'),
      ('outside','Another root',NULL,'owner','Excluded brief'),
      ('remote','Remote task','outside','owner','Excluded brief'),
      ('remote-child','Remote child','remote','owner','Excluded brief'),
      ('third','Third root',NULL,'owner','Excluded brief')`;
    await sql`INSERT INTO task_published_briefs(task_id,revision,publisher,body)
      VALUES ('deep',1,'owner','{"goal":"Other assignment"}'),('remote',1,'owner','{"goal":"Other assignment"}')`;
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('private','owner',false,'[]'),('pinned','owner',true,'["reader"]')`;
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id,context_summary)
      SELECT 's-'||id, 'Session '||id, id, owner_user_id,
        CASE WHEN id IN ('deep','remote','child','cousin') THEN 'Hidden summary' END FROM tasks`;
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id,archived,class) VALUES
      ('archived','Archive','deep','owner',true,'trusted'),('group','Group','deep','owner',false,'group'),
      ('other-user','Foreign','deep','other',false,'trusted'),('import','Import','deep',NULL,false,'trusted'),
      ('remote-group','Group','remote','owner',false,'group'),('remote-archive','Archive','remote','owner',true,'trusted'),
      ('scoped','Scoped device','home','owner',false,'trusted')`;
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT s.id||'-'||m.n, s.id, m.n,m.role,m.content,now()
      FROM sessions s CROSS JOIN (VALUES (1,'system','Private system prompt'),(2,'user','Needle in a conversation'),
        (3,'tool','Private tool output'),(4,'assistant','Documented answer'),(5,'correction','Visible correction')) m(n,role,content)
      WHERE s.id IN ('s-deep','s-remote','s-remote-child','s-third','s-hidden')`;
    const config = sql.json({ schema_version:1, sync_enabled:true, poll_seconds:30 });
    await sql`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at,client_type,scope_session_id)
      VALUES ('reader','owner','work','Reader',${hash(credential('reader'))},${config},now()+interval '1 day','plugin',NULL),
        ('manual','owner','manual','Manual',${hash(credential('manual'))},${config},now()+interval '1 day','manual','scoped')`;
    await sql`INSERT INTO connection_sessions(instance_id,session_id,purpose)
      SELECT 'reader',id,'upload' FROM sessions WHERE id IN ('s-home','s-child','s-root','s-remote','s-cousin')`;
    await sql`INSERT INTO session_writer_locks(session_id,run_id,owner_key,expires_at)
      SELECT id,${run},CASE WHEN id='scoped' THEN 'plugin:manual' ELSE 'plugin:reader' END,now()+interval '5 minutes'
      FROM sessions WHERE id IN ('s-home','s-child','s-root','s-remote','s-cousin','scoped')`;
  });

  function request(token: string, query = '') {
    return new NextRequest('https://pcp.test/api/v1/agent/context' + query, { headers: { authorization: 'Bearer ' + token } });
  }
  async function issue(home = 's-home') {
    const actor = await plugin.authenticatePlugin(request(credential(home === 'scoped' ? 'manual' : 'reader')));
    return context.mintContextGrant(actor!, home, run);
  }
  async function token(home?: string) {
    const grant = await issue(home);
    if (!grant.enabled) throw Error('Expected an active context grant');
    return grant.access_token;
  }
  async function read(reply: Promise<Response>) {
    const response = await reply;
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    return response.json();
  }
  const page = (bearer: string, id: string, query = '') => history.GET(request(bearer, query), { params: { id } });
  const list = (bearer: string, level: string, offset = 0) => listing.GET(request(bearer,'/tasks?level='+level+'&offset='+offset));
  const task = (bearer: string, id: string, offset = 0) => detail.GET(request(bearer,'/tasks/'+id+'?offset='+offset),{params:{id}});
  const find = (bearer: string, q: string) => search.GET(request(bearer, '?q=' + encodeURIComponent(q)));
  async function bridge(body: object) {
    const links = await vi.importActual<{ POST(request: NextRequest): Promise<Response> }>(
      '../src/app/api/v1/task-bridges/route',
    );
    const result = await links.POST(new NextRequest('https://pcp.test/api/v1/task-bridges', {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: '__Host-pcp_session=' + browser.sessionValue,
        'x-pcp-csrf': browser.csrfValue }, body: JSON.stringify(body),
    }));
    expect(result.status).toBe(200);
    return (await result.json()).bridge;
  }
  async function pair(reader_task_id: string, source_task_id: string) {
    const id = randomUUID();
    await bridge({ action:'request', id, reader_task_id, source_task_id });
    await bridge({ action:'approve', id, revision:1 });
    return id;
  }

  it('keeps L1 narrow, lists immediate L2 peers and exact approved shortcuts, including empty tasks', async () => {
    await sql`INSERT INTO tasks(id,title,parent_id,owner_user_id) VALUES ('empty','No sessions','left','owner')`;
    if (approvalInstalled) {
      await pair('home','remote');
      await pair('remote','third');
    }
    const access = await token();
    const minimal = await read(index.GET(request(access,'?level=L1')));
    expect(minimal.briefs.map((b:{task_id:string})=>b.task_id)).toEqual(['home']);
    expect(minimal.sources.map((s:{id:string})=>s.id).sort()).toEqual(['s-home','scoped']);
    expect(JSON.stringify(minimal)).not.toMatch(/Root brief|Left brief|Sibling|s-remote|Hidden summary/);
    const peers = await read(list(access,'L2'));
    expect(peers).toEqual({level:'L2',home_session_id:'s-home',task_id:'home',next_offset:null,tasks:[
      {id:'empty',title:'No sessions',relation:'sibling',session_count:0},
      {id:'left',title:'Left',relation:'parent',session_count:1},
      ...(approvalInstalled ? [{id:'remote',title:'Remote task',relation:'bridge',session_count:1}] : []),
      {id:'sibling',title:'Sibling',relation:'sibling',session_count:1},
    ]});
    expect((await read(task(access,'empty'))).sessions).toEqual([]);
    expect((await read(list(await token('s-root'),'L2'))).tasks).toEqual([]);
    expect((await read(list(await token('s-child'),'L2'))).tasks).toEqual([
      {id:'home',title:'Home',relation:'parent',session_count:2},
    ]);
    const tree = await read(list(access,'L3'));
    expect(tree.tasks.map((t:{id:string})=>t.id).sort()).toEqual(
      ['child','cousin','deep','empty','left','pinned','right','root','sibling']);
    expect(tree.tasks.every((t:{relation:string})=>t.relation==='tree')).toBe(true);
    for (const query of ['','?level=L1','?level=L2&level=L3','?level=L2&offset=-1','?level=L3&offset=1.5']) {
      expect((await listing.GET(request(access,'/tasks'+query))).status).toBe(400);
    }
    expect((await task(access,'remote',-1)).status).toBe(400);
  });

  it('unions owned project membership across roots without disclosing unrelated or inaccessible tags', async () => {
    await sql`INSERT INTO projects(id,canonical_key,display_name,owner_user_id,archived) VALUES
      ('a','a','A','owner',false),('b','b','B','owner',false),
      ('unowned','x','X','other',false),('archived','z','Z','owner',true)`;
    await sql`INSERT INTO task_projects(task_id,project_id) VALUES
      ('home','a'),('deep','a'),('remote','a'),('third','b'),('remote','b'),
      ('home','unowned'),('remote-child','unowned'),('home','archived'),('remote-child','archived'),
      ('private','a')`;
    await sql`UPDATE sessions SET project_id='b' WHERE id='s-home'`;
    await sql`UPDATE sessions SET project_id='a' WHERE id IN ('s-outside','s-remote','s-foreign','s-hidden')`;
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id,project_id,archived,class,mode) VALUES
      ('bad1','Private','remote-child','owner','a',true,'trusted','wild'),
      ('bad2','Private','remote-child','owner','a',false,'group','wild'),
      ('bad3','Private','remote-child','other','a',false,'trusted','wild'),
      ('bad4','Private','remote-child','owner','a',false,'trusted','locked')`;
    const access = await token();
    const result = await read(list(access,'L3'));
    const ids = result.tasks.map((row:{id:string})=>row.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.tasks.filter((row:{relation:string})=>row.relation==='project')).toEqual([
      {id:'outside',title:'Another root',relation:'project',session_count:1},
      {id:'remote',title:'Remote task',relation:'project',session_count:1},
      {id:'third',title:'Third root',relation:'project',session_count:1},
    ]);
    expect(result.tasks).toContainEqual({id:'deep',title:'Deep',relation:'tree',session_count:1});
    expect(JSON.stringify(result)).not.toMatch(/Excluded brief|Hidden summary|Other assignment|Needle|remote-child|foreign|private/);
    expect((await page(access,'s-remote')).status).toBe(404);
    await sql`DELETE FROM task_projects WHERE task_id='home'`;
    const refreshed = await read(list(access,'L3'));
    expect(refreshed.tasks.map((t:{id:string})=>t.id)).not.toContain('outside');
    expect(refreshed.tasks.map((t:{id:string})=>t.id)).toContain('third');
  });

  it('discovers unassigned sessions only in owned active L3 projects via tags or home sessions', async () => {
    await sql`INSERT INTO projects(id,canonical_key,display_name,owner_user_id,archived) VALUES
      ('tag','tag','Tag','owner',false),('sensor','sensor','Sensor','owner',false),
      ('unrelated','unrelated','Other project','owner',false),('arch','arch','Archived','owner',true),
      ('foreign','foreign','Foreign project','other',false),('none','none','No owner',NULL,false)`;
    await sql`INSERT INTO task_projects(task_id,project_id) VALUES
      ('home','tag'),('home','arch'),('home','foreign'),('home','none')`;
    await sql`UPDATE sessions SET project_id='sensor' WHERE id='s-home'`;
    await sql`INSERT INTO sessions(id,title,owner_user_id,project_id)
      SELECT 'only-'||id,display_name,'owner',id FROM projects WHERE maintenance_device_id IS NULL`;
    await sql`INSERT INTO sessions(id,title,owner_user_id,project_id,archived,class,mode) VALUES
      ('inactive','Archive','owner','tag',true,'trusted','wild'),
      ('shared','Group','owner','tag',false,'group','wild'),
      ('locked','Private','owner','tag',false,'trusted','locked'),
      ('other-session','Other user','other','tag',false,'trusted','wild'),
      ('legacy','No owner',NULL,'tag',false,'trusted','wild')`;
    const access = await token();
    expect(await read(index.GET(request(access,'?level=L1')))).not.toHaveProperty('project_sessions');
    expect(await read(list(access,'L2'))).not.toHaveProperty('project_sessions');
    expect((await read(list(access,'L3'))).project_sessions).toEqual([
      {id:'only-sensor',title:'Sensor',history_url:'/api/v1/agent/context/sources/only-sensor/messages'},
      {id:'only-tag',title:'Tag',history_url:'/api/v1/agent/context/sources/only-tag/messages'},
    ]);
    for (const id of ['only-unrelated','only-arch','only-foreign','only-none','inactive','shared','locked','other-session','legacy']) {
      expect((await page(access,id)).status).toBe(404);
    }
  });

  it('shares one L3 cursor across tasks followed by project sessions', async () => {
    await sql`INSERT INTO projects(id,canonical_key,display_name,owner_user_id) VALUES ('p','p','Project','owner')`;
    await sql`INSERT INTO task_projects(task_id,project_id) VALUES ('home','p')`;
    const baseline = await read(list(await token(),'L3'));
    await sql`INSERT INTO sessions(id,title,owner_user_id,project_id)
      SELECT 'a-'||n,'Standalone','owner','p' FROM generate_series(1,55) n`;
    const access = await token();
    const first = await read(list(access,'L3'));
    expect(first.tasks).toEqual(baseline.tasks);
    expect(first.project_sessions).toHaveLength(50 - first.tasks.length);
    expect(first.next_offset).toBe(50);
    const second = await read(list(access,'L3',first.next_offset));
    expect(second.tasks).toEqual([]);
    expect(second.next_offset).toBeNull();
    const ids = [...first.project_sessions,...second.project_sessions].map(s=>s.id);
    expect(ids.sort()).toEqual(Array.from({length:55},(_,i)=>'a-'+(i+1)).sort());
    await sql`UPDATE sessions SET archived=true WHERE id=${first.project_sessions[0].id}`;
    const path = '/tasks?level=L3&cursor='+first.next_cursor;
    // Archiving revokes prior grants. A new grant for the same writer
    // can continue from the original position after reauthorization.
    expect((await listing.GET(request(access,path))).status).toBe(401);
    const fresh=await token();
    const resume = () => listing.GET(request(fresh,path));
    expect(await read(resume())).toEqual(second);
    await sql`DELETE FROM task_projects WHERE task_id='home' AND project_id='p'`;
    expect(await read(resume())).not.toHaveProperty('project_sessions');
  });

  it('continues from an L3 task into project sessions when an earlier task loses its tag', async () => {
    await sql`INSERT INTO projects(id,canonical_key,display_name,owner_user_id) VALUES ('p','p','Project','owner')`;
    await sql`INSERT INTO tasks(id,title,owner_user_id)
      SELECT 'a-peer-'||n,'Shared','owner' FROM generate_series(1,53) n`;
    await sql`INSERT INTO task_projects(task_id,project_id)
      SELECT id,'p' FROM tasks WHERE id='home' OR id LIKE 'a-peer-%'`;
    await sql`INSERT INTO sessions(id,title,owner_user_id,project_id) VALUES ('a-solo','Standalone','owner','p')`;
    const access=await token();
    const first=await read(list(access,'L3'));
    const expected=await read(list(access,'L3',first.next_offset));
    expect(expected.project_sessions[0].id).toBe('a-solo');
    await sql`DELETE FROM task_projects WHERE task_id=${first.tasks[0].id} AND project_id='p'`;
    expect(await read(listing.GET(request(access,'/tasks?level=L3&cursor='+first.next_cursor)))).toEqual(expected);
  });

  it('limits project-only transcripts to conversation and rechecks membership even for saved cursors', async () => {
    await sql`INSERT INTO projects(id,canonical_key,display_name,owner_user_id) VALUES ('p','p','Project','owner')`;
    await sql`INSERT INTO task_projects(task_id,project_id) VALUES ('home','p')`;
    await sql`INSERT INTO sessions(id,title,owner_user_id,project_id) VALUES ('solo','Standalone','owner','p')`;
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT 'solo-'||ordinal,'solo',ordinal,role,content,now() FROM messages WHERE session_id='s-remote'`;
    const access = await token();
    const first = await read(page(access,'solo','?limit=1'));
    expect(first.source).toMatchObject({session_id:'solo',task_id:null,relation:'project'});
    const cursor = '?snapshot='+first.snapshot+'&after='+first.next_after;
    const rest = await read(page(access,'solo',cursor));
    expect([...first.messages,...rest.messages].map(m=>m.role)).toEqual(['user','assistant','correction']);
    const selected = '?snapshot='+first.snapshot+'&ordinal=2';
    expect((await read(page(access,'solo',selected))).message.role).toBe('user');
    expect((await page(access,'solo','?snapshot='+first.snapshot+'&ordinal=3')).status).toBe(404);
    expect((await page(access,'solo','?task_id=home')).status).toBe(404);
    await sql`UPDATE projects SET archived=true WHERE id='p'`;
    expect((await page(access,'solo',cursor)).status).toBe(404);
    expect((await page(access,'solo',selected)).status).toBe(404);
    await sql`UPDATE projects SET archived=false WHERE id='p'`;
    await sql`DELETE FROM task_projects WHERE task_id='home' AND project_id='p'`;
    expect((await page(access,'solo',cursor)).status).toBe(404);
    await sql`INSERT INTO task_projects(task_id,project_id) VALUES ('home','p')`;
    await sql`UPDATE sessions SET task_id='third' WHERE id='solo'`;
    expect((await page(access,'solo',cursor)).status).toBe(401);
    const fresh = await token();
    expect((await page(fresh,'solo')).status).toBe(404);
    expect((await read(list(fresh,'L3'))).project_sessions ?? []).toEqual([]);
  });

  it('paginates task discovery and preserves exact IDs for tasks without sessions', async () => {
    await sql`INSERT INTO tasks(id,title,parent_id,owner_user_id)
      SELECT 'peer-'||n,repeat('é',200),'left','owner' FROM generate_series(1,53) n`;
    const access = await token();
    const first = await read(list(access,'L2'));
    expect(first.tasks).toHaveLength(50);
    expect(first.next_offset).toBe(50);
    const second = await read(list(access,'L2',first.next_offset));
    expect(second.next_offset).toBeNull();
    const all = [...first.tasks,...second.tasks];
    expect(new Set(all.map(t=>t.id)).size).toBe(55);
    expect(all.filter(t=>t.session_count===0 && t.title.length===180)).toHaveLength(53);
    const cursor = first.next_cursor;
    expect(cursor).toMatch(/^[A-Za-z0-9_-]{24,2048}$/);
    const next = (bearer:string,query:string) => listing.GET(request(bearer,'/tasks?'+query));
    for (const query of ['level=L3&cursor='+cursor,'level=L2&cursor='+cursor+'&offset=0',
      'level=L2&cursor='+cursor+'&cursor='+cursor,'level=L2&cursor=','level=L2&cursor='+cursor+'A']) {
      expect((await next(access,query)).status).toBe(400);
    }
    expect((await next(await token('s-child'),'level=L2&cursor='+cursor)).status).toBe(400);
    await sql`INSERT INTO tasks(id,title,parent_id,owner_user_id) VALUES ('a-new','New','left','owner')`;
    // The new sibling changes the grant. The position survives a fresh grant on the same home.
    expect(await read(next(await token(),'level=L2&cursor='+cursor))).toEqual(second);
  });

  it('reads an eligible known task from another root on demand and logs sizes without its text', async () => {
    await sql`UPDATE tasks SET description='Current task description' WHERE id='remote'`;
    await sql`INSERT INTO task_versions(id,task_id,action,actor,after_snapshot_json)
      VALUES ('prior','remote','task.created','former-user',
        '{"owner_user_id":"other","title":"Former owner","description":"Private revision"}')`;
    await sql`INSERT INTO sync_receipts(session_id,source_key,provider,state,last_error)
      VALUES ('s-remote','private-key','test','queued','Internal details')`;
    const access = await token();
    const result = await read(task(access,'remote'));
    expect(result).toMatchObject({home_session_id:'s-home',home_task_id:'home',task_id:'remote',
      task:{id:'remote',title:'Remote task',description:'Current task description',description_truncated:false},
      sessions:[{id:'s-remote',sync_state:'queued',confirmed_at:null,recent_truncated:true,
        history_url:'/api/v1/agent/context/sources/s-remote/messages?task_id=remote'}],next_offset:null});
    expect(result.task.revisions.map((v:{description:string})=>v.description))
      .toEqual(['Current task description','Excluded brief']);
    expect(result.sessions[0].recent.map((m:{role:string})=>m.role)).toEqual(['assistant','correction']);
    expect(JSON.stringify(result)).not.toMatch(/Private|Former owner|Hidden summary|Other assignment|private-key|Internal details|rules|actor|snapshot_json/);
    const direct = await read(page(access,'s-remote','?task_id=remote&limit=1'));
    expect(direct.source.relation).toBe('direct');
    expect(direct.next_after).toBe(2);
    const older = await read(page(access,'s-remote','?task_id=remote&snapshot='+direct.snapshot+'&after='+direct.next_after));
    expect(older.messages.map((m:{role:string})=>m.role)).toEqual(['assistant','correction']);
    expect((await page(access,'s-remote')).status).toBe(404);
    expect((await page(access,'s-remote','?task_id=outside')).status).toBe(404);
    expect((await page(access,'s-remote','?task_id=remote&task_id=outside')).status).toBe(400);
    expect((await page(access,'s-remote','?task_id=')).status).toBe(404);
    expect((await page(access,'s-remote','?task_id=remote%00')).status).toBe(404);
    expect((await find(access,'a\0b')).status).toBe(400);
    const measurements = await sql`SELECT details_json FROM events WHERE session_id='s-home' AND action='context.usage'`;
    expect(measurements).toHaveLength(3);
    expect(measurements.map(row=>row.details_json)).toContainEqual(expect.objectContaining({
      kind:'detail',level:'direct',task_id:'home',bytes:Buffer.byteLength(JSON.stringify(result)),
    }));
    expect(JSON.stringify(measurements)).not.toMatch(/s-remote|Remote task|Current task description|Needle|Documented/);
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('outside','owner',true,'["different"]')`;
    expect((await task(access,'remote')).status).toBe(404);
    expect((await page(access,'s-remote','?task_id=remote&snapshot='+direct.snapshot)).status).toBe(404);
  });

  it('checks both policies and source ownership even for known IDs', async () => {
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id,mode)
      VALUES ('locked','Locked','remote','owner','locked')`;
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('left','owner',true,'["reader","manual"]'),('remote','owner',true,'["manual"]')`;
    const access = await token();
    for (const id of ['private','hidden','foreign','gap','unknown','remote','remote-child']) {
      expect((await task(access,id)).status).toBe(404);
    }
    expect((await task(access,'pinned')).status).toBe(200);
    expect((await page(access,'s-remote','?task_id=remote')).status).toBe(404);
    await sql`UPDATE task_context_policies SET instance_ids='["reader","manual"]',revision=revision+1 WHERE task_id='remote'`;
    expect((await read(task(access,'remote'))).sessions.map((s:{id:string})=>s.id)).toEqual(['s-remote']);
    for (const [id,taskId] of [['remote-group','remote'],['remote-archive','remote'],['locked','remote'],
        ['other-user','deep'],['import','deep'],['s-foreign','foreign'],['s-gap','gap'],['s-hidden','hidden']]) {
      expect((await page(access,id,'?task_id='+taskId)).status).toBe(404);
    }
    const scoped = await token('scoped');
    expect((await list(scoped,'L2')).status).toBe(403);
    expect((await list(scoped,'L3')).status).toBe(403);
    expect((await task(scoped,'remote')).status).toBe(403);
    expect((await page(scoped,'s-remote','?task_id=remote')).status).toBe(403);
    await sql`UPDATE task_context_policies SET enabled=false,revision=revision+1 WHERE task_id='left'`;
    expect((await task(access,'remote')).status).toBe(403);
    expect(await issue()).toEqual({enabled:false});
  });

  it('honors the search preference for agent queries and keeps granted keyword results offline', async () => {
    const access = await token();
    await sql`UPDATE users SET component_preferences='{"contextsearch":false}' WHERE id='owner'`;
    try {
      expect(await read(find(access,'needle'))).toEqual({
        semantic:false, matches:[expect.objectContaining({session_id:'s-deep'})],
      });
      expect(rank).not.toHaveBeenCalled();
    } finally {
      await sql`UPDATE users SET component_preferences='{}' WHERE id='owner'`;
    }
  });

  it('keeps system and tool output and search hits out of drift even on unrestricted history', async () => {
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at) VALUES
      ('system','s-left',1,'system',repeat('s',32768),now()),
      ('output','s-left',2,'tool',repeat('t',32768),now()),
      ('ask','s-left',3,'user','ask',now()),
      ('answer','s-left',4,'assistant','answer',now()),
      ('fix','s-left',5,'correction','修',now())`;
    const access = await token();
    const transcript = await read(page(access,'s-left'));
    expect(transcript.messages.map((m:{role:string})=>m.role)).toEqual(['system','tool','user','assistant','correction']);
    const output = await read(page(access,'s-left','?snapshot='+transcript.snapshot+'&ordinal=2'));
    expect(output.message.content).toHaveLength(32768);
    rank.mockResolvedValue({ids:['s-left'],semantic:false});
    const hits = await read(find(access,'answer'));
    expect(hits.matches).toContainEqual(expect.objectContaining({session_id:'s-left'}));
    const measurements = await sql`SELECT details_json AS d FROM events
      WHERE action='context.usage' AND session_id='s-home'`;
    expect(measurements.map(row=>row.d)).toEqual(expect.arrayContaining([
      expect.objectContaining({kind:'history',bytes:Buffer.byteLength(JSON.stringify(transcript)),
        content_bytes:12,external_content_bytes:12}),
      ...[output,hits].map(response=>expect.objectContaining({
        kind:response===hits?'search':'history',bytes:Buffer.byteLength(JSON.stringify(response)),
        content_bytes:0,external_content_bytes:0,read_tasks:[],read_sessions:[],
      })),
    ]));
  });

  it('keeps direct transcripts conversation-only when another read shares their frozen snapshot', async () => {
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT 'legacy-'||ordinal,'s-left',ordinal,role,content,observed_at FROM messages WHERE session_id='s-remote'`;
    for (const directFirst of [true,false]) {
      const access = await token();
      const direct = '?task_id=left';
      const first = await read(page(access,'s-left',directFirst ? direct : ''));
      const second = await read(page(access,'s-left',(directFirst ? '?' : direct+'&')+'snapshot='+first.snapshot));
      expect(second.snapshot).toBe(first.snapshot);
      expect((directFirst ? first : second).messages.map((m:{role:string})=>m.role)).toEqual(['user','assistant','correction']);
      expect((directFirst ? second : first).messages.map((m:{role:string})=>m.role))
        .toEqual(['system','user','tool','assistant','correction']);
    }
  });


  it('binds a grant without any brief or transcript, then keeps a changed off-page session out of L1', async () => {
    await sql`INSERT INTO sessions(id,task_id,owner_user_id,title,created_at)
      SELECT 'late-'||n,'home','owner','Latest '||n,now()+n*interval '1 second' FROM generate_series(1,13) n`;
    const grant = await issue();
    if (!grant.enabled) throw Error('Missing grant');
    expect(grant.binding).toEqual({home_session_id:'s-home',task_id:'home',continuation:null});
    expect(JSON.stringify(grant)).not.toMatch(/Home brief|Latest /);
    const bearer=grant.access_token;
    const l1=await read(index.GET(request(bearer,'?level=L1')));
    expect(l1.sources.slice(0,2).map((s:{id:string})=>s.id)).toEqual(['s-home','late-13']);
    const repeat=()=> {
      const req=request(bearer,'?level=L1');
      req.headers.set('x-pcp-l1-revision',l1.revision);
      req.headers.set('x-pcp-rules-revision',l1.rules_revision);
      return read(index.GET(req));
    };
    await sql`UPDATE sessions SET title='Older edited',updated_at=now()+interval '1 day' WHERE id='late-1'`;
    expect(await repeat()).toMatchObject({unchanged:true,sources:[]});
    const next=await read(index.GET(request(bearer,'?level=L1&offset='+l1.next_offset)));
    expect(next.sources).toContainEqual(expect.objectContaining({id:'late-1',title:'Older edited'}));
    await sql`UPDATE sessions SET title='Visible edited' WHERE id='late-13'`;
    expect(await repeat()).toMatchObject({unchanged:false,rules_unchanged:true});
  });

  it('pages version previews and retrieves just one eligible description with UTF-8-safe offsets', async () => {
    for (let n=1;n<=13;n++) await sql`UPDATE tasks SET description=${'revision '+n} WHERE id='remote'`;
    const long='🪴'.repeat(8191)+'漢字'+String.fromCharCode(1).repeat(3);
    await sql`UPDATE tasks SET description=${long} WHERE id='remote'`;
    await sql`INSERT INTO task_versions(id,task_id,action,actor,after_snapshot_json)
      VALUES ('previous-owner','remote','task.created','private',
        '{"owner_user_id":"other","title":"Foreign","description":"Secret"}')`;
    const bearer=await token();
    const get=(query:string,id='remote')=>detail.GET(request(bearer,'/tasks/'+id+'?'+query),{params:{id}});
    const first=await read(get('versions=1'));
    expect(first.revisions).toHaveLength(12);
    expect(first.next_offset).toBe(12);
    expect(first.revisions[0].description_truncated).toBe(true);
    const last=await read(get('versions=1&offset=12'));
    expect(last.revisions).toHaveLength(3);
    expect(last.next_offset).toBeNull();
    expect(JSON.stringify([first,last])).not.toMatch(/Foreign|Secret|snapshot_json|actor|sessions/);
    const id=first.revisions[0].id;
    await sql`UPDATE tasks SET description='Later' WHERE id='remote'`;
    expect(await read(get('versions=1&cursor='+first.next_cursor))).toEqual(last);
    const left=await read(get('revision='+id));
    expect(left.next_offset).toBe(8192);
    const right=await read(get('revision='+id+'&offset='+left.next_offset));
    expect(await read(get('revision='+id+'&cursor='+left.next_cursor))).toEqual(right);
    expect((await get('revision=before:'+id+'&cursor='+left.next_cursor)).status).toBe(400);
    expect(right.next_offset).toBeNull();
    expect(left.revision.description+right.revision.description).toBe(long);
    expect((await read(get('revision=before:'+id))).revision.description).toBe('revision 13');
    expect((await read(get('revision=current'))).revision.description).toBe('Later');
    expect((await get('revision='+id,'third')).status).toBe(404);
    expect((await get('revision=previous-owner')).status).toBe(404);
    expect((await get('revision=current','hidden')).status).toBe(404);
    expect((await get('versions=1','foreign')).status).toBe(404);
    for(const bad of ['versions=0','versions=1&versions=1','revision=','revision=current&versions=1',
      'revision=current&revision=prior','revision=bad%00','revision=current&offset=2147483647']) {
      expect((await get(bad)).status).toBe(400);
    }
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('remote','owner',false,'[]')`;
    expect((await get('revision='+id)).status).toBe(404);
    expect((await get('versions=1')).status).toBe(404);
  });

  it('continues a Unicode preview from the next character and rejects edited live descriptions', async () => {
    const preview='🪴'.repeat(4096), middle='漢字'.repeat(4096);
    await sql`UPDATE tasks SET description=${preview+middle+'z'} WHERE id='remote'`;
    const bearer=await token();
    const first=(await read(task(bearer,'remote'))).task;
    expect(first.description).toBe(preview);
    expect(first.description_next_url).toBe(first.description_url+'&cursor='+first.description_cursor);
    const more=(cursor:string,id='remote')=>detail.GET(request(bearer,'/tasks/'+id+'?revision=current&cursor='+cursor),{params:{id}});
    const second=await read(more(first.description_cursor));
    expect(second).toMatchObject({offset:4096,next_offset:12288,revision:{description:middle}});
    expect(await read(more(second.next_cursor))).toMatchObject({offset:12288,next_offset:null,revision:{description:'z'}});
    expect((await more(first.description_cursor,'third')).status).toBe(400);
    await sql`UPDATE tasks SET description=${preview+middle+'x'} WHERE id='remote'`;
    for (const cursor of [first.description_cursor,second.next_cursor]) {
      const result=await more(cursor);
      expect(result.status).toBe(409);
      expect((await result.json()).code).toBe('CONTEXT_DESCRIPTION_CHANGED');
    }
  });

  it('bounds escaped transcript JSON and continues at the last delivered ordinal', async () => {
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT 'cap-'||n,'s-left',n*3,'assistant',repeat(chr(1),32768),now() FROM generate_series(1,3) n`;
    const access = await token();
    let query = '?limit=50';
    for (const ordinal of [3,6,9]) {
      const result = await read(page(access,'s-left',query));
      expect(Buffer.byteLength(JSON.stringify(result),'utf8')).toBeLessThanOrEqual(256*1024);
      expect(result.messages).toHaveLength(1);
      expect(result.messages[0]).toMatchObject({ordinal,truncated:false});
      expect(result.messages[0].content).toHaveLength(32768);
      expect(result.next_after).toBe(ordinal===9 ? null : ordinal);
      query = '?snapshot='+result.snapshot+'&after='+result.next_after;
    }
    const reads = await sql`SELECT details_json->>'through' AS last FROM events
      WHERE session_id='s-home' AND action='context.history_read' ORDER BY created_at`;
    expect(reads.map(r=>r.last)).toEqual(['3','6','9']);
  });

  it('retrieves just one full turn in Unicode windows from its original frozen transcript', async () => {
    const long = '🪴'.repeat(32767)+'漢'+'語'.repeat(32768)+'tail';
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at) VALUES
      ('long','s-left',1,'user',${long},now()),('hidden-tool','s-left',2,'tool','Tool data',now()),
      ('short','s-left',3,'assistant','Other turn',now())`;
    const access = await token();
    const direct = '?task_id=left';
    const first = await read(page(access,'s-left',direct));
    expect(first.messages[0]).toMatchObject({ordinal:1,truncated:true});
    expect(first.messages[0].content).toBe('🪴'.repeat(32767)+'漢');
    const cursor = direct+'&snapshot='+first.snapshot;
    const text = cursor+'&ordinal=1';
    await sql`UPDATE messages SET content='Changed later' WHERE id='long'`;
    const start = await read(page(access,'s-left',text));
    expect(start).toMatchObject({offset:0,next_offset:32768,snapshot:first.snapshot,message:first.messages[0]});
    expect(start).not.toHaveProperty('messages');
    expect(JSON.stringify(start)).not.toMatch(/Tool data|Other turn|Changed later/);
    await sql`DELETE FROM messages WHERE id='long'`;
    const mid = await read(page(access,'s-left',text+'&offset='+start.next_offset));
    expect(mid).toMatchObject({offset:32768,next_offset:65536,message:{ordinal:1,truncated:true}});
    const end = await read(page(access,'s-left',text+'&offset='+mid.next_offset));
    expect(end).toMatchObject({offset:65536,next_offset:null,message:{ordinal:1,content:'tail',truncated:false}});
    expect(start.message.content+mid.message.content+end.message.content).toBe(long);
    expect((await page(access,'s-left',cursor+'&ordinal=2')).status).toBe(404);
    expect((await page(access,'s-left',cursor+'&ordinal=4')).status).toBe(404);
    expect((await page(access,'s-deep','?snapshot='+first.snapshot+'&ordinal=2')).status).toBe(400);
    for (const bad of ['?ordinal=1','?offset=1',cursor+'&offset=0',cursor+'&ordinal=0',cursor+'&ordinal=1.5',
      text+'&after=0',text+'&limit=1',text+'&ordinal=2',text+'&offset=-1',text+'&offset=2147483647',
      text+'&offset=4&offset=5',text+'&snapshot='+first.snapshot]) {
      expect((await page(access,'s-left',bad)).status).toBe(400);
    }
    expect((await page(await token(),'s-left',text)).status).toBe(400);
  });

  it('requires a fresh grant for missing tails of old prefix-only snapshots', async () => {
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      VALUES ('older','s-left',1,'user',repeat('a',32768)||'tail',now())`;
    const access = await token();
    const first = await read(page(access,'s-left'));
    await sql`UPDATE context_history_snapshots SET rows_json=jsonb_set(
      jsonb_set(rows_json,'{0,content}',to_jsonb(left(rows_json#>>'{0,content}',32768))),
      '{0,truncated}','true') WHERE grant_hash=${hash(access)} AND source_id='s-left'`;
    const cursor = '?snapshot='+first.snapshot;
    expect((await read(page(access,'s-left',cursor))).messages).toEqual(first.messages);
    const tail = '&ordinal=1&offset=32768';
    const changed = await page(access,'s-left',cursor+tail);
    expect(changed.status).toBe(409);
    expect((await changed.json()).code).toBe('CONTEXT_SNAPSHOT_CHANGED');
    const fresh = await token();
    const next = await read(page(fresh,'s-left'));
    expect((await read(page(fresh,'s-left','?snapshot='+next.snapshot+tail))).message.content).toBe('tail');
  });

  it('opens a long tool-heavy source without copying tool bodies and rejects changed rows on a frozen page', async () => {
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT 'large-'||n,'s-left',n,CASE n WHEN 1 THEN 'user' WHEN 20001 THEN 'assistant' ELSE 'tool' END,
        CASE n WHEN 1 THEN 'First' WHEN 20001 THEN 'Last' ELSE 'Hidden tool body' END,now()
        FROM generate_series(1,20001) n`;
    const bearer=await token();
    const first=await read(page(bearer,'s-left','?task_id=left&limit=1'));
    expect(first.messages.map((m:{content:string})=>m.content)).toEqual(['First']);
    const [saved]=await sql`SELECT jsonb_typeof(rows_json) AS type,rows_json::text LIKE '%Hidden tool body%' AS copied
      FROM context_history_snapshots WHERE grant_hash=${hash(bearer)} AND source_id='s-left'`;
    expect(saved).toEqual({type:'object',copied:false});
    const cursor='?task_id=left&limit=2&after='+first.next_after+'&snapshot='+first.snapshot;
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      VALUES ('after','s-left',20002,'user','Later',now())`;
    const last=await read(page(bearer,'s-left',cursor));
    expect(last.messages.map((m:{content:string})=>m.content)).toEqual(['Last']);
    expect(last.next_after).toBeNull();
    const select='?task_id=left&snapshot='+first.snapshot+'&ordinal=';
    expect((await read(page(bearer,'s-left',select+'20001&offset=1'))).message.content).toBe('ast');
    expect((await page(bearer,'s-left',select+'2')).status).toBe(404);
    expect((await page(bearer,'s-left',select+'20002')).status).toBe(404);
    await sql`UPDATE messages SET content='Edited' WHERE id='large-20001'`;
    const changed=await page(bearer,'s-left',cursor);
    expect(changed.status).toBe(409);
    expect((await changed.json()).code).toBe('CONTEXT_SNAPSHOT_CHANGED');
    expect((await page(bearer,'s-left',select+'20001')).status).toBe(409);
    await sql`DELETE FROM messages WHERE id='large-1'`;
    expect((await page(bearer,'s-left',select+'1')).status).toBe(409);
  }, 30_000);

  it('keeps task session pages stable when the oldest unseen session becomes active', async () => {
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id,created_at,updated_at)
      SELECT 'new-'||n,'New session','third','owner',now()+n*interval '1 second',now()+n*interval '1 second'
      FROM generate_series(1,10) n`;
    const access = await token();
    const first = await read(task(access,'third'));
    expect(first.next_offset).toBe(10);
    expect(first.sessions.some((s:{id:string})=>s.id==='s-third')).toBe(false);
    await sql`UPDATE sessions SET updated_at=now()+interval '1 day' WHERE id='s-third'`;
    const second = await read(task(access,'third',first.next_offset));
    expect(second.next_offset).toBeNull();
    expect(second.sessions.map((s:{id:string})=>s.id)).toEqual(['s-third']);
    expect(new Set([...first.sessions,...second.sessions].map(s=>s.id)).size).toBe(11);
  });

  it('keeps timestamp ties across archived and inserted sessions without repeating earlier pages', async () => {
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id,created_at)
      SELECT 'live-'||lpad(n::text,2,'0'),'Live','third','owner','2100-01-01T00:00:00.123456Z'
      FROM generate_series(1,11) n`;
    const first=await read(task(await token(),'third'));
    expect(first.sessions[9].id).toBe('live-10');
    expect(first.sessions[0]).toMatchObject({recent:[],recent_truncated:false});
    expect(JSON.stringify(first)).not.toMatch(/cursor_at|fingerprint/);
    await sql`UPDATE sessions SET archived=true WHERE id='live-01'`;
    const next=async (suffix='')=>detail.GET(request(await token(),'/tasks/third?cursor='+first.next_cursor+suffix),
      {params:{id:'third'}});
    const afterArchive=await read(next());
    expect(afterArchive).not.toHaveProperty('task');
    expect(afterArchive.sessions.map((s:{id:string})=>s.id)).toEqual(['live-11','s-third']);
    expect(afterArchive.sessions[1].recent.map((m:{ordinal:number})=>m.ordinal)).toEqual([4,5]);
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id,created_at)
      VALUES ('live-new','New','third','owner','2100-01-02T00:00:00Z')`;
    expect(await read(next())).toEqual(afterArchive);
    expect((await next('&versions=1')).status).toBe(400);
    expect((await next('&offset=10')).status).toBe(400);
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('third','owner',false,'[]')`;
    expect((await next()).status).toBe(404);
  });

  it('bounds UTF-8 task history and resumes every session after shortening a full page', async () => {
    for (let i=0; i<5; i++) await sql`UPDATE tasks SET description=repeat(chr(1),5000)||${i}::text WHERE id='third'`;
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id)
      SELECT 'item-'||n,repeat('👍',250),'third','owner' FROM generate_series(1,12) n`;
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT id||n,id,n,'assistant',repeat(chr(1),1024),now() FROM sessions CROSS JOIN generate_series(1,3) n
      WHERE task_id='third' AND id LIKE 'item-%'`;
    const access = await token();
    let offset = 0;
    const seen = new Set<string>();
    for (;;) {
      const result = await read(task(access,'third',offset));
      expect(Buffer.byteLength(JSON.stringify(result),'utf8')).toBeLessThanOrEqual(64*1024);
      if (offset===0) {
        expect(result.task).toMatchObject({description_truncated:true,revisions_truncated:true});
        expect(result.task.revisions).toHaveLength(4);
        expect(result.task.description_url).toMatch(/revision=current$/);
        const continuation=detail.GET(request(access,'/tasks/third?cursor='+result.next_cursor),{params:{id:'third'}});
        expect(await read(continuation)).toEqual(await read(task(access,'third',result.next_offset)));
      } else expect(result.task).toBeUndefined();
      expect(result.sessions.length).toBeGreaterThan(0);
      if (!offset) expect(result.sessions.length).toBeLessThan(10);
      for (const session of result.sessions) {
        expect(seen.has(session.id)).toBe(false);
        seen.add(session.id);
        if (session.id.startsWith('item-')) {
          expect(session).toMatchObject({title_truncated:true,recent_truncated:true});
          expect(session.recent[0].truncated).toBe(true);
        }
      }
      if (result.next_offset===null) break;
      expect(result.next_offset).toBe(seen.size);
      offset=result.next_offset;
    }
    expect(seen.size).toBe(13);
  });

  it('keeps automatic briefs on the home path while allowing children, cousins and deeper history', async () => {
    const access = await token();
    const manifest = await read(index.GET(request(access)));
    expect(manifest.briefs.map((b:{task_id:string})=>b.task_id)).toEqual(['root','left','home']);
    expect(manifest.briefs.map((b:{description:string})=>b.description)).toEqual(['Root brief','Left brief','Home brief']);
    expect(manifest.siblings.map((t:{id:string})=>t.id)).toEqual(['sibling']);
    expect(manifest.sources.map((s:{id:string})=>s.id).sort()).toEqual([
      's-child','s-cousin','s-deep','s-home','s-left','s-right','s-root','s-sibling','scoped',
    ].sort());
    expect(JSON.stringify(manifest)).not.toMatch(/Excluded brief|Hidden summary|Other assignment|Needle|Remote task/);
    expect(manifest.sources).toContainEqual(expect.objectContaining({ id:'s-deep', relation:'tree' }));
    expect(manifest.sources).toContainEqual(expect.objectContaining({ id:'s-sibling', relation:'sibling' }));
    const first = await read(page(access,'s-deep','?limit=1'));
    expect(first.next_after).toBe(2);
    expect(first.messages[0].content).toBe('Needle in a conversation');
    const next = await read(page(access,'s-deep','?after=2&snapshot='+first.snapshot));
    expect(next.messages.map((m:{role:string})=>m.role)).toEqual(['assistant','correction']);
    expect((await read(find(access,'needle'))).matches).toEqual([expect.objectContaining({session_id:'s-deep'})]);
    if (standalone) expect(rank).not.toHaveBeenCalled();
    else expect(rank.mock.calls[0][1].sort()).toEqual(['s-home','s-left','s-root','s-sibling','scoped'].sort());
    for (const q of ['Private','Hidden summary','Other assignment','%']) expect((await read(find(access,q))).matches).toEqual([]);
    for (const id of ['archived','group','other-user','import','s-gap','s-private','s-hidden','s-pinned','s-remote','s-foreign']) {
      expect((await page(access,id)).status).toBe(404);
    }
    expect((await page(await token('s-root'),'s-deep')).status).toBe(200);
    expect((await page(await token('s-cousin'),'s-home')).status).toBe(200);
  });

  it('drops locked sources from active grants, fresh manifests, publication links and search', async () => {
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id,mode)
      VALUES ('previous','Previous','home','owner','exact')`;
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      VALUES ('previous-turn','previous',1,'user','Earlier turn',now())`;
    await sql`INSERT INTO task_published_briefs(task_id,revision,publisher,body)
      VALUES ('home',1,'owner','{"goal":"Home","sources":["previous-turn"]}')`;
    const access = await token();
    const initial = await read(index.GET(request(access,'?level=L1')));
    expect(initial.briefs[0].publication.sources).toHaveLength(1);
    const {snapshot} = await read(page(access,'previous'));
    await sql`UPDATE sessions SET mode='locked' WHERE id IN ('previous','s-deep')`;
    expect((await page(access,'previous','?snapshot='+snapshot)).status).toBe(403);
    expect((await page(access,'previous')).status).toBe(401);
    const fresh = await token();
    const l1 = await read(index.GET(request(fresh,'?level=L1')));
    expect(l1.briefs[0].publication.sources).toEqual([]);
    expect(l1.sources.map((s:{id:string})=>s.id).sort()).toEqual(['s-home','scoped']);
    const all = await read(index.GET(request(fresh)));
    expect(all.sources.some((s:{id:string})=>['previous','s-deep'].includes(s.id))).toBe(false);
    rank.mockResolvedValue({ids:['previous','s-deep'],semantic:false});
    expect((await read(find(fresh,'needle'))).matches).toEqual([]);
    expect((await page(fresh,'previous')).status).toBe(404);
    expect((await page(fresh,'s-deep')).status).toBe(404);
  });

  it('withdraws a selected continuation when its only source is locked', async () => {
    await sql`INSERT INTO session_continuations(destination_id,source_id,parent_id,owner_user_id,platform)
      VALUES ('s-home','s-left','left','owner','win32')`;
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled) VALUES ('home','owner',false)`;
    const access = await token();
    expect((await read(index.GET(request(access,'?level=L1')))).continuation.source_id).toBe('s-left');
    await sql`UPDATE sessions SET mode='locked' WHERE id='s-left'`;
    expect((await page(access,'s-left')).status).toBe(403);
    expect(await issue()).toEqual({enabled:false});
    await sql`DELETE FROM task_context_policies WHERE task_id='home'`;
    const fresh = await token();
    expect((await read(index.GET(request(fresh,'?level=L1')))).continuation).toBeUndefined();
    expect((await page(fresh,'s-left')).status).toBe(404);
  });

  it('pages every eligible source and keeps history snapshots private to the latest grant', async () => {
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id)
      SELECT 'page-'||n,'Page '||n,'deep','owner' FROM generate_series(1,55) n`;
    const access = await token();
    const first = await read(index.GET(request(access)));
    expect(first.sources).toHaveLength(50);
    expect(first.next_offset).toBe(50);
    const next = await read(index.GET(request(access,'?offset=50')));
    expect(next.next_offset).toBeNull();
    expect(new Set([...first.sources,...next.sources].map(s=>s.id)).size).toBe(64);
    const { snapshot } = await read(page(access,'s-deep'));
    const grants = await Promise.all([token(),token()]);
    const status = await Promise.all(grants.map(t=>index.GET(request(t)).then(r=>r.status)));
    expect(status.slice().sort()).toEqual([200,401]);
    expect((await page(access,'s-deep')).status).toBe(401);
    expect((await page(grants[status.indexOf(200)],'s-deep','?snapshot='+snapshot)).status).toBe(400);
    expect(await sql`SELECT 1 FROM context_history_snapshots WHERE grant_hash=${hash(access)}`).toHaveLength(0);
  });

  it('rejects stale grants after adding a boundary and cannot restore them by removing it', async () => {
    const before = await token();
    await read(page(before,'s-deep'));
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('right','owner',true,'["reader"]')`;
    expect((await page(before,'s-deep')).status).toBe(403);
    const restricted = await token();
    expect((await page(restricted,'s-deep')).status).toBe(404);
    const inner = await token('s-cousin');
    expect((await page(inner,'s-deep')).status).toBe(200);
    expect((await page(inner,'s-home')).status).toBe(404);
    const manifest = await read(index.GET(request(inner)));
    expect(manifest.briefs.map((b:{task_id:string})=>b.task_id)).toEqual(['right','cousin']);
    await sql`DELETE FROM task_context_policies WHERE task_id='right'`;
    expect((await page(before,'s-deep')).status).toBe(401);
    expect((await page(restricted,'s-deep')).status).toBe(403);
    expect((await page(await token(),'s-deep')).status).toBe(200);
  });

  it('preserves scoped permissions and cuts off transferred policies, cycles and excessively deep branches', async () => {
    expect(await issue('scoped')).toEqual({enabled:false});
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('root','owner',true,'["manual","reader"]')`;
    const local = await token('scoped');
    expect((await page(local,'s-sibling')).status).toBe(200);
    for (const id of ['s-child','s-cousin','s-deep','s-remote']) expect((await page(local,id)).status).toBe(404);
    await sql`INSERT INTO tasks(id,title,parent_id,owner_user_id)
      SELECT 'd-'||n,'Depth '||n,CASE WHEN n=1 THEN 'root' ELSE 'd-'||(n-1) END,'owner'
      FROM generate_series(1,32) n`;
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id) VALUES
      ('at-limit','Allowed','d-31','owner'),('too-far','Too deep','d-32','owner')`;
    const account = await token();
    expect((await page(account,'at-limit')).status).toBe(200);
    expect((await page(account,'too-far')).status).toBe(404);
    await sql`UPDATE task_context_policies SET owner_user_id='other' WHERE task_id='root'`;
    expect(await issue()).toEqual({enabled:false});
    await sql`DELETE FROM task_context_policies WHERE task_id='root'`;
    await sql`UPDATE tasks SET parent_id='home' WHERE id='root'`;
    expect(await issue()).toEqual({enabled:false});
  });

  it('invalidates a historical child continuation after its source moves to another root', async () => {
    await sql`INSERT INTO session_continuations(destination_id,source_id,parent_id,owner_user_id,platform)
      VALUES ('s-home','s-left','left','owner','win32')`;
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled) VALUES ('home','owner',false)`;
    const access = await token();
    const selected = await read(index.GET(request(access)));
    expect(selected.continuation.source_id).toBe('s-left');
    expect(selected.sources.map((s:{id:string})=>s.id)).toEqual(['s-left']);
    expect((await list(access,'L2')).status).toBe(403);
    expect((await task(access,'remote')).status).toBe(403);
    expect((await page(access,'s-left','?task_id=left')).status).toBe(403);
    await sql`UPDATE sessions SET task_id='outside' WHERE id='s-left'`;
    expect((await page(access,'s-left')).status).toBe(401);
    expect(await issue()).toEqual({enabled:false});
    await sql`DELETE FROM task_context_policies WHERE task_id='home'`;
    const fresh = await token();
    expect((await read(index.GET(request(fresh)))).continuation).toBeUndefined();
    expect((await page(fresh,'s-left')).status).toBe(404);
  });

  if (!approvalInstalled) it('ignores restored task links and still reports plugin releases without Approvals', async () => {
    const links = await sql`INSERT INTO task_bridges
      (owner_id,id,reader_task_id,source_task_id,state,revision,boundary_hash,lineage)
      SELECT 'owner',gen_random_uuid(),'home','remote','approved',2,
        encode(sha256(convert_to(jsonb_build_array(to_jsonb(r),to_jsonb(s))::text,'UTF8')),'hex'),
        r.path_ids||s.path_ids
      FROM pcp_bridge_endpoint('owner','home') r CROSS JOIN pcp_bridge_endpoint('owner','remote') s
      RETURNING id`;
    expect(links).toHaveLength(1);
    const access = await token();
    expect((await page(access,'s-remote')).status).toBe(404);
    expect((await read(list(access,'L2'))).tasks.some((task:{id:string}) => task.id === 'remote')).toBe(false);
    const { GET } = await import('../src/app/api/v1/plugin/capabilities/route');
    const response = await GET(request(credential('reader')));
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({
      instance_id: 'reader', device_id: 'work',
      approval: {id:'contextapproval',contract:'decision.wait.v1',enabled:false},
      release: {protocol:1,version:expect.any(String)},
    });
    expect((await GET(request(credential('unknown')))).status).toBe(401);
  });

  if (approvalInstalled) it('requires the exact approved pair for implicit cross-root reads and rechecks permission after search', async () => {
    const access = await token();
    const id = randomUUID();
    const pending = await bridge({ action:'request', id, reader_task_id:'home', source_task_id:'remote' });
    expect(pending.state).toBe('pending');
    expect((await page(access,'s-remote')).status).toBe(404);
    expect((await read(find(access,'needle'))).matches.map((s:{session_id:string})=>s.session_id)).toEqual(['s-deep']);
    await bridge({ action:'approve', id, revision:1 });
    expect((await page(access,'s-remote')).status).toBe(403);
    await pair('remote','third');
    const approved = await token();
    const active = await read(index.GET(request(approved)));
    expect(active.sources).toContainEqual(expect.objectContaining({id:'s-remote',task_id:'remote',relation:'bridge'}));
    expect(JSON.stringify(active)).not.toMatch(/Remote task|Excluded brief|Hidden summary|Other assignment|s-outside|Needle/);
    expect(active.briefs.map((b:{task_id:string})=>b.task_id)).toEqual(['root','left','home']);
    const remote = await read(page(approved,'s-remote'));
    expect(remote.messages.map((m:{role:string})=>m.role)).toEqual(['user','assistant','correction']);
    for (const id of ['s-outside','s-remote-child','remote-group','remote-archive','s-third']) {
      expect((await page(approved,id)).status).toBe(404);
    }
    expect((await page(await token('s-child'),'s-remote')).status).toBe(404);
    expect((await page(await token('s-remote'),'s-home')).status).toBe(404);
    const matches = await read(find(approved,'needle'));
    expect(matches.matches.map((s:{session_id:string})=>s.session_id).sort()).toEqual(['s-deep','s-remote']);
    expect((await read(find(approved,'Private system prompt'))).matches).toHaveLength(0);
    rank.mockImplementationOnce(async () => {
      await bridge({ action:'revoke', id, revision:2 });
      return { ids:['s-remote'], semantic:false };
    });
    expect((await find(approved,'needle')).status).toBe(401);
    expect((await page(approved,'s-remote','?snapshot='+remote.snapshot)).status).toBe(401);
    expect((await page(await token(),'s-remote')).status).toBe(404);
  });

  if (approvalInstalled) it('never uses an approved link to override source device policy or a scoped connection', async () => {
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('remote','owner',true,'["different"]'), ('home','owner',true,'["reader","manual"]')`;
    await pair('home','remote');
    expect((await page(await token(),'s-remote')).status).toBe(404);
    await sql`UPDATE task_context_policies SET instance_ids='["reader","manual"]',revision=revision+1 WHERE task_id='remote'`;
    expect((await page(await token(),'s-remote')).status).toBe(404);
    await pair('home','remote');
    expect((await page(await token(),'s-remote')).status).toBe(200);
    expect((await page(await token('scoped'),'s-remote')).status).toBe(404);
  });
});
