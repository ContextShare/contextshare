import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const base = process.env.PCP_TEST_DATABASE_URL;
const target = base ? new URL(base) : undefined;
const safe = target && /test/i.test(target.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);
type Browser = { sessionValue: string; csrfValue: string };
const endpoints = ['brief', 'context-policy'] as const;
type Endpoint = typeof endpoints[number];
const draft = { revision: 0, goal: 'Owner goal', constraints: 'One', acceptance: 'Two', sources: [] };
const override = { enabled: true, instance_ids: ['owner-device'], revision: 0 };

describe.skipIf(!safe)('owner task context configuration (disposable PostgreSQL)', () => {
  const name = 'pcp_test_context_owner_' + randomUUID().replaceAll('-', '');
  const token = randomBytes(32).toString('hex');
  let created = false;
  let sql: ReturnType<typeof postgres>;
  let brief: typeof import('../src/app/api/v1/tasks/[id]/brief/route');
  let policy: typeof import('../src/app/api/v1/tasks/[id]/context-policy/route');
  let web: typeof import('../src/lib/web-session');
  let owner: Browser, other: Browser;

  beforeAll(async () => {
    if (!safe || !target || !base) throw new Error('Task context tests require an isolated test database');
    const admin = postgres(base, {max: 1});
    try {
      await admin`CREATE DATABASE ${admin(name)}`;
      created = true;
    } finally { await admin.end(); }
    target.pathname = '/' + name;
    vi.stubEnv('DATABASE_URL', target.href);
    vi.stubEnv('PCP_RULES_ENABLED', 'false');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '1');
    vi.stubEnv('PCP_ADMIN_TOKEN', token);
    vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
    execFileSync(process.execPath, ['scripts/deploy-init.js'], {env: process.env, stdio: 'pipe', timeout: 20_000});
    sql = postgres(target.href, {onnotice: () => {}});
    await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin,component_preferences) VALUES
      ('owner','https://id.test','one','One',false,'{"contextrules":false}'),
      ('other','https://id.test','two','Two',true,'{}')`;
    web = await import('../src/lib/web-session');
    owner = await web.createWebSession('owner');
    other = await web.createWebSession('other');
    brief = await import('../src/app/api/v1/tasks/[id]/brief/route');
    policy = await import('../src/app/api/v1/tasks/[id]/context-policy/route');
    await sql`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES
      ('access','Access','owner',null),('other-task','Other','other',null),
      ('publish','Publication','owner',null),('project','Project','owner',null),
      ('child','Branch','owner','project'),('stale','Moved device','owner',null)`;
    await sql`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
      SELECT id,account,id,id,md5(id),'{"schema_version":1,"sync_enabled":true,"poll_seconds":60}',now()+interval '1 hour'
      FROM (VALUES ('owner-device','owner'),('other-device','other')) AS devices(id,account)`;
  }, 30000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql?.end();
    if (!created || !base) return;
    const admin = postgres(base, {max: 1});
    try { await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`; }
    finally { await admin.end(); }
  });

  async function request(endpoint: Endpoint, id: string, auth: Browser | 'admin' | null, body?: object, query='') {
    const headers: Record<string, string> = {};
    if (auth === 'admin') headers.authorization = 'Bearer ' + token;
    else if (auth) {
      headers.cookie = web.SESSION_COOKIE + '=' + auth.sessionValue;
      headers[web.CSRF_HEADER] = auth.csrfValue;
    }
    const method = body ? 'PUT' : 'GET';
    const route = endpoint === 'brief' ? brief : policy;
    const response = await route[method](new NextRequest('https://pcp.test/api/v1/tasks/' + id + '/' + endpoint + query,
      {method, headers, body: body && JSON.stringify(body)}), {params: {id}});
    expect(response.headers.get('cache-control')).toContain('no-store');
    return {status: response.status, data: await response.json()};
  }
  const history = (id:string,auth:Browser|'admin'|null,query='')=>
    request('brief',id,auth,undefined,'?history=1'+query);

  it('keeps personal configuration independent of Rules, blocking break-glass, foreign owners and withdrawn groups', async () => {
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', 'members');
    try {
      await sql`UPDATE users SET groups_json='["members"]' WHERE id='owner'`;
      for (const endpoint of endpoints) {
        const body = endpoint === 'brief' ? draft : override;
        expect((await request(endpoint, 'access', null)).status).toBe(401);
        expect((await request(endpoint, 'access', 'admin')).status).toBe(403);
        expect((await request(endpoint, 'access', owner)).status).toBe(200);
        expect((await request(endpoint, 'access', {...owner, csrfValue:'invalid'}, body)).status).toBe(403);
        expect((await request(endpoint, 'access', other)).status).toBe(404);
        expect((await request(endpoint, 'other-task', other)).status).toBe(200);
      }
      await sql`UPDATE users SET groups_json='[]' WHERE id='owner'`;
      for (const endpoint of endpoints) {
        for (const body of [undefined, endpoint === 'brief' ? draft : override]) {
          expect(await request(endpoint,'access',owner,body)).toMatchObject({status:403,data:{code:'GROUP_REQUIRED'}});
        }
      }
    } finally { vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', ''); }
  });

  it('rechecks credentials and CSRF after the initial browser authorization', async () => {
    const auth = await import('../src/lib/ui-auth');
    const authenticate = auth.authenticateUi;
    const probe = vi.spyOn(auth, 'authenticateUi');
    try {
      for (const endpoint of endpoints) {
        const rotated = await web.createWebSession('owner');
        probe.mockImplementationOnce(async req => {
          const result = await authenticate(req);
          await sql`UPDATE web_sessions SET csrf_hash=${web.sha256Hex('rotated')} WHERE id_hash=${web.sha256Hex(rotated.sessionValue)}`;
          return result;
        });
        const body = endpoint === 'brief' ? draft : override;
        expect(await request(endpoint,'access',rotated,body)).toMatchObject({status:403,data:{code:'CSRF_REJECTED'}});
        probe.mockImplementationOnce(async req => {
          const result = await authenticate(req);
          await web.destroyWebSession(rotated.sessionValue);
          return result;
        });
        expect(await request(endpoint,'access',rotated)).toMatchObject({status:401,data:{code:'SESSION_EXPIRED'}});
      }
    } finally { probe.mockRestore(); }
    expect((await request('brief','access',owner)).data).toEqual({revision:0,body:null});
    expect((await request('context-policy','access',owner)).data.inherited).toBe(true);
  });

  it('publishes on one task sequence while comparing only the current owner’s visible revision', async () => {
    await sql`INSERT INTO sessions(id,owner_user_id,title,task_id) VALUES
      ('source','owner','Source','publish'),('middle','owner','Middle','publish')`;
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at) VALUES
      ('a','source',1,'user','One',now()),('b','middle',1,'user','Two',now()),('c','source',2,'user','Three',now())`;
    const first = {...draft,sources:['c','b','a']};
    expect(await request('brief','publish',owner,first)).toMatchObject({status:200,data:{revision:1}});
    const moved = await request('brief','publish',owner);
    expect(moved.data.body.sources).toEqual(first.sources);
    await sql`UPDATE sessions SET task_id='other-task' WHERE id='middle'`;
    expect((await request('brief','publish',owner)).data.body.sources).toEqual(['c','a']);
    expect((await history('publish',owner)).data.items[0].body.sources).toEqual(['c','a']);
    await sql`UPDATE sessions SET archived=true WHERE id='source'`;
    expect((await request('brief','publish',owner)).data.body.sources).toEqual([]);
    await sql`UPDATE tasks SET owner_user_id='other' WHERE id='publish'`;
    expect((await request('brief','publish',owner)).status).toBe(404);
    expect((await history('publish',owner)).status).toBe(404);
    expect((await history('publish',other)).data).toEqual({revision:0,items:[],next:null});
    expect(await request('brief','publish',other)).toEqual({status:200,data:{revision:0,body:null}});
    const next = {...draft,goal:'Other goal'};
    expect((await request('brief','publish',other,{...next,revision:1})).status).toBe(409);
    const competing = await Promise.all([request('brief','publish',other,next),request('brief','publish',other,next)]);
    expect(competing.map(r=>r.status).sort()).toEqual([200,409]);
    expect((await request('brief','publish',other)).data.revision).toBe(2);
    await sql`UPDATE tasks SET owner_user_id='owner' WHERE id='publish'`;
    const restored = await request('brief','publish',owner);
    expect(restored.data).toEqual({revision:1,body:{goal:draft.goal,constraints:'One',acceptance:'Two',sources:[]}});
    expect((await request('brief','publish',owner,{...draft,revision:1})).data.revision).toBe(3);
    const visible=(await history('publish',owner)).data;
    expect(visible.revision).toBe(3);
    expect(visible.items.map((v:{revision:number})=>v.revision)).toEqual([3,1]);
    expect(visible.items[1].body.sources).toEqual([]);
    expect(JSON.stringify(visible)).not.toMatch(/Other goal|publisher|session_id|message_id/);
    expect((await history('publish',owner,'&before=3')).data.items).toEqual([visible.items[1]]);
    expect(await sql`SELECT revision,publisher FROM task_published_briefs WHERE task_id='publish' ORDER BY revision`)
      .toEqual([{revision:1,publisher:'owner'},{revision:2,publisher:'other'},{revision:3,publisher:'owner'}]);
  });

  it('restricts brief history to the exact owner and bounds its newest-first cursor',async()=>{
    expect((await history('access',null)).status).toBe(401);
    expect((await history('access','admin')).status).toBe(403);
    expect((await history('access',other)).status).toBe(404);
    expect((await history('access',owner)).data).toEqual({revision:0,items:[],next:null});
    for (const query of ['&history=1','&before=','&before=0','&before=-1','&before=01','&before=1&before=2',
      '&before=2147483648','&before=2.5','&before=123456789000000']) {
      expect(await history('access',owner,query)).toMatchObject({status:400,data:{code:'INVALID_BRIEF_CURSOR'}});
    }
    expect((await request('brief','access',owner,undefined,'?history=no')).status).toBe(400);
  });

  it('pages published briefs, rejects stale copies and appends only the reviewed accessible fields',async()=>{
    const task='brief-history';
    await sql`INSERT INTO tasks(id,title,owner_user_id) VALUES (${task},'Brief history','owner')`;
    await sql`INSERT INTO sessions(id,owner_user_id,title,task_id) VALUES ('brief-source','owner','Source',${task})`;
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      VALUES ('brief-ref','brief-source',1,'user','Never include this transcript',now())`;
    for (let revision=0;revision<7;revision++) {
      expect((await request('brief',task,owner,{...draft,revision,goal:'Goal '+(revision+1),
        constraints:'Keep line one.\nKeep line two.',sources:revision===1?['brief-ref']:[]})).status).toBe(200);
    }
    const original=await sql`SELECT * FROM task_published_briefs WHERE task_id=${task} ORDER BY revision`;
    const first=(await history(task,owner)).data;
    expect(first).toMatchObject({revision:7,next:'3'});
    const recovery=await web.createWebSession('owner',new Date(),{method:'recovery'});
    expect((await history(task,recovery)).data).toMatchObject({revision:7,read_only:true});
    expect(await request('brief',task,recovery,{...draft,revision:7}))
      .toMatchObject({status:403,data:{code:'OIDC_SIGN_IN_REQUIRED'}});
    expect(first.items.map((v:{revision:number})=>v.revision)).toEqual([7,6,5,4,3]);
    expect(Object.keys(first.items[0]).sort()).toEqual(['body','published_at','revision']);
    expect(new Date(first.items[0].published_at).toISOString()).toBeTruthy();
    const more=()=>history(task,owner,'&before='+first.next);
    const second=(await more()).data;
    expect(second).toMatchObject({revision:7,next:null});
    expect(second.items.map((v:{revision:number})=>v.revision)).toEqual([2,1]);
    const copy=second.items[0].body;
    expect(copy.sources).toEqual(['brief-ref']);
    expect(JSON.stringify(second)).not.toMatch(/Never include this transcript|brief-source|publisher/);
    await sql`UPDATE sessions SET archived=true WHERE id='brief-source'`;
    expect(await request('brief',task,owner,{...copy,revision:7}))
      .toMatchObject({status:404,data:{code:'BRIEF_SOURCE_INACCESSIBLE'}});
    const filtered=(await more()).data.items[0].body;
    expect(filtered).toEqual({...copy,sources:[]});
    const write={...filtered,revision:first.revision};
    expect(await request('brief',task,owner,write)).toEqual({status:200,data:{revision:8,body:filtered}});
    expect(await request('brief',task,owner,write)).toMatchObject({status:409,data:{code:'BRIEF_CHANGED'}});
    expect((await more()).data.revision).toBe(8);
    expect((await request('brief',task,owner)).data).toEqual({revision:8,body:filtered});
    const saved=await sql`SELECT * FROM task_published_briefs WHERE task_id=${task} ORDER BY revision`;
    expect(saved.slice(0,-1)).toEqual(Array.from(original));
    expect(saved[7]).toMatchObject({revision:8,publisher:'owner',body:filtered});
    expect(saved).toHaveLength(8);
  },15000);

  it('keeps owner-mismatched policies private and unchanged after a transfer', async () => {
    const key = 'git:example.test/private/repository';
    const published = await request('context-policy','project',owner,{...override,launch_key:key});
    expect(published).toMatchObject({status:200,data:{policy:{revision:1,launch_key:key}}});
    expect((await request('context-policy','child',owner)).data).toMatchObject({
      inherited:true,policy:{task_id:'child',enabled:true,instance_ids:['owner-device'],revision:0},
    });
    await sql`UPDATE tasks SET owner_user_id='other' WHERE id IN ('project','child')`;
    const missing = await request('context-policy','missing',other);
    expect(missing.status).toBe(404);
    expect(await request('context-policy','project',other)).toEqual(missing);
    expect(await request('context-policy','child',other)).toEqual(missing);
    for (const revision of [0,1]) {
      const change = {enabled:true,instance_ids:['other-device'],revision};
      expect(await request('context-policy','project',other,change)).toEqual(missing);
    }
    const [record] = await sql`SELECT owner_user_id,launch_key,revision,instance_ids FROM task_context_policies WHERE task_id='project'`;
    expect(record).toEqual({owner_user_id:'owner',launch_key:key,revision:1,instance_ids:['owner-device']});
  });

  it('removes foreign or unavailable device IDs from existing settings and validates every update', async () => {
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('stale','owner',true,'["owner-device","other-device","unknown"]')`;
    const result = await request('context-policy','stale',owner);
    expect(result.data.policy.instance_ids).toEqual(['owner-device']);
    expect(JSON.stringify(result.data)).not.toMatch(/other-device|unknown/);
    expect((await request('context-policy','stale',owner,
      {enabled:true,instance_ids:['other-device'],revision:1})).status).toBe(403);
  });
});
