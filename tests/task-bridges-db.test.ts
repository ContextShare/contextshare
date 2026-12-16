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
const request = (reader_task_id: string, source_task_id: string) =>
  ({ action:'request', id:randomUUID(), reader_task_id, source_task_id });
const decide = (id: string, action = 'approve', revision = 1) => ({ action, id, revision });

describe.skipIf(!safe)('owner-approved task history bridges (isolated PostgreSQL)', () => {
  const name = 'pcp_test_bridges_' + randomUUID().replaceAll('-', '');
  const token = randomBytes(32).toString('hex');
  let created = false;
  let sql: ReturnType<typeof postgres>;
  let route: typeof import('../src/app/api/v1/task-bridges/route');
  let web: typeof import('../src/lib/web-session');
  let links: typeof import('../src/lib/task-bridges');
  let owner: Browser, admin: Browser;

  beforeAll(async () => {
    if (!safe || !target || !base) throw new Error('Task bridge tests require an isolated test database');
    const bootstrap = postgres(base, { max:1 });
    try {
      await bootstrap`CREATE DATABASE ${bootstrap(name)}`;
      created = true;
    } finally { await bootstrap.end(); }
    target.pathname = '/' + name;
    vi.stubEnv('DATABASE_URL', target.href);
    vi.stubEnv('PCP_APPROVAL_ENABLED', 'true');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '1');
    vi.stubEnv('PCP_ADMIN_TOKEN', token);
    vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
    execFileSync(process.execPath, ['scripts/deploy-init.js'], {env:process.env, stdio:'pipe', timeout:20_000});
    sql = postgres(target.href, {onnotice: () => {}});
    await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin) VALUES
      ('owner','https://id.test','one','One',false),('other','https://id.test','two','Two',true)`;
    await sql`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
      SELECT id,account,id,id,md5(id),'{"schema_version":1,"sync_enabled":true,"poll_seconds":60}',now()+interval '1 hour'
      FROM (VALUES ('owner-device','owner'),('other-device','other'),('alternate','owner'),
        ('third-device','owner'),('changing','owner')) AS devices(id,account)`;
    web = await import('../src/lib/web-session');
    route = await import('../src/app/api/v1/task-bridges/route');
    links = await import('../src/lib/task-bridges');
    owner = await web.createWebSession('owner');
    admin = await web.createWebSession('other');
  }, 30000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql?.end();
    if (!created || !base) return;
    const bootstrap = postgres(base, {max:1});
    try { await bootstrap`DROP DATABASE ${bootstrap(name)} WITH (FORCE)`; }
    finally { await bootstrap.end(); }
  });

  async function send(auth: Browser | 'admin' | null, body?: unknown, status = 200, query = '') {
    const headers: Record<string,string> = {};
    if (auth === 'admin') headers.authorization = 'Bearer ' + token;
    else if (auth) {
      headers.cookie = web.SESSION_COOKIE + '=' + auth.sessionValue;
      headers[web.CSRF_HEADER] = auth.csrfValue;
    }
    const method = body === undefined ? 'GET' : 'POST';
    const res = await route[method](new NextRequest('https://pcp.test/api/v1/task-bridges' + query,
      {method, headers, body:typeof body === 'string' ? body : JSON.stringify(body)}));
    const data = await res.json();
    expect(res.status, data.code).toBe(status);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    return data;
  }

  async function pair(prefix: string) {
    const reader = prefix + '-reader', source = prefix + '-source';
    await sql`INSERT INTO tasks(id,title,owner_user_id,parent_id,description) VALUES
      (${prefix+'-a'},'Root A','owner',null,'Private description'),
      (${prefix+'-b'},'Root B','owner',null,null),
      (${reader},'Reader','owner',${prefix+'-a'},null),
      (${source},'Source','owner',${prefix+'-b'},null)`;
    return request(reader,source);
  }

  const read = (reader: string, device = 'owner-device') => links.activeTaskBridges('owner',reader,device);

  it('limits reads and writes to personal sessions and fails closed on invalid commands', async () => {
    const req = await pair('access');
    await sql`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES
      ('hidden-id','Hidden title','other',null),('mine','Mine','owner','hidden-id')`;
    for (const body of [undefined,req]) {
      await send(null,body,401);
      await send('admin',body,403);
      await send(owner,body,400,'?owner_id=other');
    }
    await send({...owner,csrfValue:'wrong'},req,403);
    for (const body of ['{', [req], {...req,owner_id:'owner'}, {...req,id:'invalid'},
      {...req,source_task_id:['access-source']}, {...req,reader_task_id:'*'}, {...req,action:'grant'},
      {...req,extra:'a'.repeat(4096)}, {...decide(req.id),revision:0}, {...decide(req.id),state:'approved'}]) {
      await send(owner,body,400);
    }
    await send(admin,req,404);
    await send(owner,request('access-reader','hidden-id'),404);
    await send(owner,request('access-reader','mine'),404);
    await send(owner,req);
    await send(admin,decide(req.id),404);
    expect((await send(admin)).bridges).toEqual([]);
    const listing = await send(owner);
    expect(listing.tasks).toContainEqual({id:'mine',title:'Mine',parent_id:null});
    expect(JSON.stringify(listing)).not.toMatch(/hidden-id|Hidden title|Private description|owner-device|boundary_hash|lineage/);
    const expired = await web.createWebSession('owner', new Date(0));
    await send(expired,decide(req.id),401);
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP','members');
    try {
      await send(owner,undefined,403);
      await send(owner,decide(req.id),403);
      await sql`UPDATE users SET groups_json='["members"]' WHERE id='owner'`;
      await send(owner,decide(req.id));
      expect(await read('access-reader')).toHaveLength(1);
      await sql`UPDATE users SET groups_json='[]' WHERE id='owner'`;
      expect(await read('access-reader')).toEqual([]);
      expect(await links.approvedTaskBridgePairs('owner')).toEqual([]);
    } finally { vi.stubEnv('PCP_OIDC_REQUIRED_GROUP',''); }
  });

  it('rechecks session expiry and CSRF between authentication and decision', async () => {
    const req = await pair('rotate');
    await send(owner,req);
    const rotating = await web.createWebSession('owner');
    const auth = await import('../src/lib/ui-auth');
    const authenticate = auth.authenticateUi;
    const probe = vi.spyOn(auth, 'authenticateUi');
    try {
      probe.mockImplementationOnce(async r => {
        const result = await authenticate(r);
        await sql`UPDATE web_sessions SET csrf_hash=${web.sha256Hex('changed')}
          WHERE id_hash=${web.sha256Hex(rotating.sessionValue)}`;
        return result;
      });
      await send(rotating,decide(req.id),403);
      probe.mockImplementationOnce(async r => {
        const result = await authenticate(r);
        await web.destroyWebSession(rotating.sessionValue);
        return result;
      });
      await send({...rotating,csrfValue:'changed'},decide(req.id),401);
    } finally { probe.mockRestore(); }
    expect(await read(req.reader_task_id)).toEqual([]);
  });

  it('requires complete paths to distinct roots and never follows siblings, descendants or transitive links', async () => {
    const req = await pair('exact');
    await sql`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES
      ('exact-peer','Peer','owner','exact-a'),('exact-child','Child','owner','exact-reader'),
      ('exact-source-child','Child','owner','exact-source'),('exact-next','Next','owner',null),
      ('exact-cycle','Cycle','owner','exact-cycle')`;
    for (const task of ['exact-peer','exact-child','exact-reader','exact-a']) {
      await send(owner,request('exact-reader',task),409);
    }
    await send(owner,request('exact-reader','exact-cycle'),404);
    await sql`INSERT INTO tasks(id,title,owner_user_id,parent_id)
      SELECT 'deep-'||n,'Deep','owner',CASE WHEN n>1 THEN 'deep-'||(n-1) END FROM generate_series(1,33) n`;
    await send(owner,request('exact-reader','deep-33'),404);
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('deep-1','other',true,'["owner-device"]')`;
    await send(owner,request('exact-reader','deep-32'),404);
    for (const invalid of ['{}','[]','["owner-device",null]','[""]']) {
      await sql`UPDATE task_context_policies SET owner_user_id='owner',instance_ids=${invalid}::jsonb
        WHERE task_id='deep-1'`;
      await send(owner,request('exact-reader','deep-32'),404);
    }
    await sql`UPDATE task_context_policies SET instance_ids='["owner-device"]' WHERE task_id='deep-1'`;
    await send(owner,request('exact-reader','deep-32'));
    await send(owner,req);
    expect(await read('exact-reader')).toEqual([]);
    await send(owner,decide(req.id));
    expect(await read('exact-source')).toEqual([]);
    const next = request('exact-source','exact-next');
    await send(owner,next);
    await send(owner,decide(next.id));
    expect(await read('exact-reader')).toEqual([{id:req.id,sourceTaskId:'exact-source',revision:2}]);
    for (const task of ['exact-peer','exact-child','exact-source-child','exact-a','exact-b','exact-next']) {
      expect(await read(task)).toEqual([]);
    }
    expect(await links.approvedTaskBridgePairs('other')).toEqual([]);
    expect(await links.approvedTaskBridgePairs('owner')).toContainEqual({
      reader_task_id:'exact-reader',source_task_id:'exact-source',
    });
  });

  it('preserves request identity, compares revisions and audits each effective decision once', async () => {
    const req = await pair('decision');
    const {id,reader_task_id,source_task_id} = req;
    const pending = {bridge:{id,reader_task_id,source_task_id,state:'pending',revision:1}};
    const approved = {bridge:{...pending.bridge,state:'approved',revision:2}};
    const revoked = {bridge:{...pending.bridge,state:'revoked',revision:3}};
    const retry = {...req,id:randomUUID()};
    expect(await Promise.all([send(owner,req),send(owner,req)])).toEqual([pending,pending]);
    await send(owner,retry,409);
    await send(owner,{...req,source_task_id:'decision-b'},409);
    await send(owner,decide(id,'approve',2),409);
    expect(await send(owner,decide(id))).toEqual(approved);
    expect(await send(owner,decide(id))).toEqual(approved);
    await send(owner,decide(id,'deny'),409);
    await send(owner,decide(id,'revoke'),409);
    expect(await send(owner,decide(id,'revoke',2))).toEqual(revoked);
    expect(await send(owner,req)).toEqual(revoked);
    expect(await send(owner,decide(id,'revoke',2))).toEqual(revoked);
    await send(owner,decide(id),409);
    expect(await read(reader_task_id)).toEqual([]);
    expect(await sql`SELECT action,actor,details_json FROM events WHERE details_json->>'bridge_id'=${id}
      ORDER BY (details_json->>'revision')::int`).toEqual(['requested','approved','revoked'].map((state,i)=>({
        action:'context.bridge_'+state,actor:'human:owner',details_json:{bridge_id:id,reader_task_id,source_task_id,revision:i+1},
      })));
    await send(owner,retry);
    const make = (action:string) => route.POST(new NextRequest('https://pcp.test/api/v1/task-bridges', {
      method:'POST',headers:{cookie:web.SESSION_COOKIE+'='+owner.sessionValue,[web.CSRF_HEADER]:owner.csrfValue},
      body:JSON.stringify(decide(retry.id,action)),
    }));
    const competing = await Promise.all([make('approve'),make('deny')]);
    expect(competing.map(r=>r.status).sort()).toEqual([200,409]);
    const [decision] = await sql`SELECT state,revision FROM task_bridges WHERE id=${retry.id}`;
    expect(decision.revision).toBe(2);
    expect(decision.state).toBe(competing[0].ok ? 'approved' : 'denied');
    expect(await read(reader_task_id)).toHaveLength(competing[0].ok ? 1 : 0);
    const reverse = request(source_task_id,reader_task_id);
    await send(owner,reverse);
    expect((await send(owner,decide(reverse.id,'deny'))).bridge.state).toBe('denied');
    await send(owner,decide(reverse.id),409);
    expect(await read(source_task_id)).toEqual([]);
  });

  it('suspends reads with either Approval switch off and still allows revocation', async () => {
    for (const mode of ['deployment','account']) {
      const req = await pair(mode);
      const pending = request(req.source_task_id,req.reader_task_id);
      await send(owner,req);
      await send(owner,decide(req.id));
      await send(owner,pending);
      if (mode==='deployment') vi.stubEnv('PCP_APPROVAL_ENABLED','false');
      else await sql`UPDATE users SET component_preferences='{"contextapproval":false}' WHERE id='owner'`;
      try {
        expect((await send(owner)).enabled).toBe(false);
        expect(await read(req.reader_task_id)).toEqual([]);
        expect(await links.approvedTaskBridgePairs('owner')).toEqual([]);
        await send(owner,request(mode+'-a',mode+'-b'),403);
        await send(owner,decide(pending.id),403);
        await send(owner,decide(req.id,'revoke',2));
        await send(owner,decide(pending.id,'revoke'));
      } finally {
        vi.stubEnv('PCP_APPROVAL_ENABLED','true');
        await sql`UPDATE users SET component_preferences='{}' WHERE id='owner'`;
      }
      expect(await read(req.reader_task_id)).toEqual([]);
      expect(await read(req.source_task_id)).toEqual([]);
    }
  });

  it('requires both effective allowlists and a live, unscoped, personal upload connection', async () => {
    const req = await pair('policy');
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id) VALUES ('home','Home','policy-reader','owner')`;
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids) VALUES
      ('policy-a','owner',false,'[]'),('policy-b','owner',true,'["owner-device","changing","third-device"]')`;
    await send(owner,req,404);
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids) VALUES
      ('policy-reader','owner',true,'["owner-device","changing","alternate"]')`;
    await send(owner,req);
    await send(owner,decide(req.id));
    const live = () => read(req.reader_task_id,'changing');
    expect(await live()).toHaveLength(1);
    for (const id of ['alternate','third-device','other-device','missing','']) {
      expect(await read(req.reader_task_id,id)).toEqual([]);
    }
    expect(await links.activeTaskBridges('other',req.reader_task_id,'owner-device')).toEqual([]);
    await sql`UPDATE plugin_instances SET scope_session_id='home' WHERE id='changing'`;
    expect(await live()).toEqual([]);
    await sql`UPDATE plugin_instances SET scope_session_id=NULL,client_type='manual' WHERE id='changing'`;
    expect(await live()).toEqual([]);
    await sql`UPDATE plugin_instances SET client_type='helper' WHERE id='changing'`;
    expect(await live()).toHaveLength(1);
    await sql`UPDATE plugin_instances SET purpose='resume' WHERE id='changing'`;
    expect(await live()).toEqual([]);
    await sql`UPDATE plugin_instances SET purpose='upload',revoked=true WHERE id='changing'`;
    expect(await live()).toEqual([]);
    await sql`UPDATE plugin_instances SET revoked=false,credential_expires_at=now()-interval '1 minute' WHERE id='changing'`;
    expect(await live()).toEqual([]);
    await sql`UPDATE plugin_instances SET credential_expires_at=now()+interval '1 hour',
      desired_config=jsonb_set(desired_config,'{sync_enabled}','false') WHERE id='changing'`;
    expect(await live()).toEqual([]);
    expect(await read(req.reader_task_id)).toHaveLength(1);
    await sql`INSERT INTO task_context_grants(token_hash,instance_id,session_id,run_id,scope_hash,expires_at)
      VALUES ('revocable','owner-device','home','run','scope',now()+interval '1 minute')`;
    await send(owner,decide(req.id,'revoke',2));
    expect(await sql`SELECT token_hash FROM task_context_grants WHERE token_hash='revocable'`).toHaveLength(0);
  });

  it('permanently invalidates changed paths and policies, including pending requests, without touching unrelated links', async () => {
    const stable = await pair('stable');
    await send(owner,stable);
    await send(owner,decide(stable.id));
    const cases = {
      move: async () => {
        await sql`UPDATE tasks SET parent_id='stable-b' WHERE id='move-a'`;
        await sql`UPDATE tasks SET parent_id=NULL WHERE id='move-a'`;
      },
      transfer: async () => {
        await sql`UPDATE tasks SET owner_user_id='other' WHERE id='transfer-source'`;
        expect(JSON.stringify((await send(owner)).bridges)).not.toContain('transfer-source');
        expect(JSON.stringify((await send(admin)).bridges)).not.toContain('transfer-reader');
        await sql`UPDATE tasks SET owner_user_id='owner' WHERE id='transfer-source'`;
      },
      replace: async () => {
        await sql`DELETE FROM tasks WHERE id='replace-source'`;
        await sql`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES ('replace-source','Source','owner','replace-b')`;
      },
      addpolicy: async () => {
        await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled) VALUES ('addpolicy-b','owner',false)`;
        await sql`DELETE FROM task_context_policies WHERE task_id='addpolicy-b'`;
      },
      editpolicy: async () => {
        await sql`UPDATE task_context_policies SET enabled=false WHERE task_id='editpolicy-reader'`;
        await sql`UPDATE task_context_policies SET enabled=true WHERE task_id='editpolicy-reader'`;
      },
      delpolicy: async () => {
        await sql`DELETE FROM task_context_policies WHERE task_id='delpolicy-reader'`;
      },
    };
    for (const [prefix,change] of Object.entries(cases)) {
      const req = await pair(prefix);
      if (prefix==='editpolicy' || prefix==='delpolicy') {
        await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
          VALUES (${req.reader_task_id},'owner',true,'["owner-device"]')`;
      }
      const pending = request(req.source_task_id,req.reader_task_id);
      await send(owner,req);
      await send(owner,decide(req.id));
      await send(owner,pending);
      expect(await read(req.reader_task_id)).toHaveLength(1);
      await change();
      expect(await read(req.reader_task_id)).toEqual([]);
      await send(owner,decide(pending.id),409);
      expect((await send(owner,req)).bridge).toMatchObject({state:'invalidated',revision:3});
      expect((await send(owner,pending)).bridge).toMatchObject({state:'invalidated',revision:2});
      expect(await sql`SELECT actor FROM events WHERE action='context.bridge_invalidated'
        AND details_json->>'bridge_id' IN (${req.id},${pending.id})`).toEqual([
        {actor:'system:context-boundary'},{actor:'system:context-boundary'},
      ]);
      expect(await read(stable.reader_task_id)).toHaveLength(1);
    }
  });
});
