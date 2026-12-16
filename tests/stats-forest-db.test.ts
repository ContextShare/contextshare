import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import type { StatsForest } from '../src/lib/stats-forest';

const base = process.env.PCP_TEST_DATABASE_URL;
const url = base ? new URL(base) : undefined;
const enabled = !!url && /test/i.test(url.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(url.hostname)
);

describe.skipIf(!enabled)('personal Stats forest (isolated PostgreSQL)', () => {
  const database = 'pcp_test_forest_' + randomUUID().replaceAll('-', '');
  const adminToken = randomBytes(32).toString('hex');
  let created = false;
  let raw: ReturnType<typeof postgres>;
  let route: typeof import('../src/app/api/v1/stats/forest/route');
  let web: typeof import('../src/lib/web-session');

  beforeAll(async () => {
    if (!enabled || !url) throw new Error('Stats forest requires a disposable test database');
    const admin = postgres(url.toString(), {max: 1});
    try {
      await admin`CREATE DATABASE ${admin(database)}`;
      created = true;
    } finally { await admin.end(); }
    url.pathname = '/' + database;
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.stubEnv('PCP_STATS_ENABLED', 'true');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '0');
    vi.stubEnv('PCP_APP_URL', 'https://pcp.test');
    vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
    vi.stubEnv('PCP_ADMIN_TOKEN', adminToken);
    execFileSync(process.execPath, ['scripts/deploy-init.js'], {env: process.env, stdio: 'pipe', timeout: 20000});
    raw = postgres(url.toString(), {onnotice: () => {}});
    web = await import('../src/lib/web-session');
    route = await import('../src/app/api/v1/stats/forest/route');
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name)
      SELECT id,'https://id.test',id,id FROM unnest(ARRAY['gates','reader','foreign','brief','links','policy','described']) AS u(id)`;
  }, 30000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await raw?.end();
    if (!created || !base) return;
    const admin = postgres(base, {max: 1});
    try { await admin`DROP DATABASE ${admin(database)} WITH (FORCE)`; }
    finally { await admin.end(); }
  });

  async function read(cookie?: string, query = '', status = 200, bearer?: string) {
    const headers: Record<string, string> = {};
    if (bearer) headers.authorization = 'Bearer ' + bearer;
    if (cookie) headers.cookie = web.SESSION_COOKIE + '=' + cookie;
    const reply = await route.GET(new NextRequest('https://pcp.test/api/v1/stats/forest' + query, {headers}));
    expect(reply.headers.get('cache-control')).toBe('private, no-store');
    const result = await reply.json();
    expect(reply.status, result.code).toBe(status);
    return result;
  }

  async function signedIn(id: string) {
    const {sessionValue} = await web.createWebSession(id);
    return (): Promise<StatsForest> => read(sessionValue);
  }

  it('requires an owner cookie and current Stats switches, with no accepted query keys', async () => {
    const {sessionValue} = await web.createWebSession('gates');
    await read(undefined, '', 401);
    await read(undefined, '', 401, 'plugin-fixture');
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '1');
    try { await read(undefined, '', 403, adminToken); }
    finally { vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '0'); }
    for (const query of ['?days=30', '?page=1', '?owner_id=gates', '?task_id=', '?foo&foo']) {
      await read(sessionValue, query, 400);
    }
    expect(await read(sessionValue)).toEqual({tasks: [], references: []});
    await raw`UPDATE users SET component_preferences='{"contextstats":false}' WHERE id='gates'`;
    expect(await read(sessionValue)).toEqual({disabled: true});
    await raw`UPDATE users SET component_preferences='{}' WHERE id='gates'`;
    vi.stubEnv('PCP_STATS_ENABLED', 'false');
    try { expect(await read(sessionValue)).toEqual({disabled: true}); }
    finally { vi.stubEnv('PCP_STATS_ENABLED', 'true'); }
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', 'withdrawn');
    try { await read(sessionValue, '', 403); }
    finally { vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', ''); }
    await web.destroyWebSession(sessionValue);
    await read(sessionValue, '', 401);
  });

  it('retains completed and older tasks, counting only personal sessions and eligible projects even for admins', async () => {
    const load = await signedIn('reader');
    await raw`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES
      ('hidden-parent','Private title','foreign',null),('hidden-legacy','Unowned title',null,null),
      ('own','Current task','reader','hidden-parent'),('second','Current task','reader',null)`;
    await raw`INSERT INTO tasks(id,title,owner_user_id,parent_id,completed,updated_at)
      SELECT 'old-'||n,'Completed task','reader','own',true,'2019-01-01T00:00:00Z'
      FROM generate_series(1,52) n`;
    await raw`INSERT INTO projects(id,canonical_key,display_name,owner_user_id,archived) VALUES
      ('tag','tag','Tag','reader',false),('active','active','Active','foreign',false),
      ('hidden-project','hidden-project','Private','foreign',false),('hidden-old','hidden-old','Retired','reader',true)`;
    await raw`INSERT INTO task_projects(task_id,project_id) VALUES
      ('own','tag'),('own','active'),('own','hidden-project'),('own','hidden-old'),('second','tag')`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id,project_id,class,archived,principal) VALUES
      ('hidden-a','Private session','reader','own','active','trusted',false,null),
      ('hidden-b','Private session','reader','second','active','trusted',false,null),
      ('hidden-c','Private session','reader','own','hidden-project','group',false,null),
      ('hidden-d','Private session','reader','own','hidden-project','trusted',true,null),
      ('hidden-e','Private session','foreign','own','hidden-project','trusted',false,'shared:fixture')`;
    await raw`INSERT INTO identities(principal,user_id,link_method) VALUES ('shared:fixture','reader','admin')`;
    for (const admin of [false, true]) {
      await raw`UPDATE users SET is_admin=${admin} WHERE id='reader'`;
      const result = await load();
      expect(result.tasks).toHaveLength(54);
      expect(result.references).toEqual([]);
      expect(result.tasks).toContainEqual({id:'old-52',title:'Completed task',parent_id:'own',completed:true,
        session_count:0,projects:[],updated_at:'2019-01-01T00:00:00.000Z'});
      for (const id of ['own','second']) {
        expect(result.tasks).toContainEqual({id,title:'Current task',parent_id:null,completed:false,
          session_count:1,projects:[{id:'active',name:'Active'},{id:'tag',name:'Tag'}],updated_at:expect.any(String)});
      }
      expect(JSON.stringify(result)).not.toMatch(/hidden-|Private|Unowned|Retired|shared:fixture/);
    }
    await raw`UPDATE sessions SET archived=true WHERE project_id='active'`;
    expect((await load()).tasks.find(t=>t.id==='own')).toMatchObject({session_count:0,projects:[{id:'tag',name:'Tag'}]});
  });

  it('uses only latest owner publications within visible ancestry and never infers a read from a citation', async () => {
    const load = await signedIn('brief');
    await raw`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES
      ('top','Top','brief',null),('branch','Branch','brief','top'),('leaf','Leaf','brief','branch'),
      ('unrelated','Other','brief',null),('hidden-middle','Private','foreign','top'),('cut','Cut','brief','hidden-middle')`;
    await raw`INSERT INTO sessions(id,title,task_id,owner_user_id) VALUES ('hidden-source','Private','unrelated','brief')`;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      VALUES ('hidden-message','hidden-source',1,'assistant','Private source',now())`;
    await raw`INSERT INTO task_published_briefs(task_id,publisher,revision,body) VALUES
      ('top','brief',1,'{"goal":"Old"}'),('top','brief',2,'{"goal":"Private","sources":["hidden-message"]}'),
      ('top','foreign',3,'{"goal":"Private"}'),('unrelated','brief',1,'{"goal":"Private"}'),
      ('branch','brief',1,'{"goal":"Private"}')`;
    const result = await load();
    expect(result.references).toHaveLength(3);
    expect(result.references).toEqual(expect.arrayContaining([
      {from:'top',to:'branch',type:'inherited_brief',revision:2},
      {from:'top',to:'leaf',type:'inherited_brief',revision:2},
      {from:'branch',to:'leaf',type:'inherited_brief',revision:1},
    ]));
    expect(result.tasks.find(t=>t.id==='cut')?.parent_id).toBeNull();
    expect(JSON.stringify(result)).not.toMatch(/hidden-|Private/);
    await raw`UPDATE tasks SET parent_id='leaf' WHERE id='top'`;
    expect((await load()).references).toEqual([]);
  });

  it('shows descriptions in scope until superseded by a publication and never returns their contents', async () => {
    const load = await signedIn('described');
    await raw`INSERT INTO tasks(id,title,owner_user_id,parent_id,description) VALUES
      ('d1','First','described',null,'Hidden task context'),
      ('d2','Second','described','d1',E'  \t\n '),('d3','Third','described','d2',null)`;
    const first = await load();
    expect(first.references).toEqual(expect.arrayContaining(['d2','d3'].map(to=>({
      from:'d1',to,type:'inherited_brief',revision:null,
    }))));
    expect(first.references).toHaveLength(2);
    expect(JSON.stringify(first)).not.toContain('Hidden task context');
    await raw`INSERT INTO task_published_briefs(task_id,publisher,revision,body)
      VALUES ('d1','described',4,'{"goal":"Hidden publication"}')`;
    expect((await load()).references.map(r=>r.revision)).toEqual([4,4]);
    await raw`INSERT INTO task_published_briefs(task_id,publisher,revision,body)
      VALUES ('d1','described',5,'{"goal":"  "}')`;
    expect((await load()).references).toEqual([]);
  });

  it('respects the nearest policy and rechecks credentials, scope and revocation without exposing any of them', async () => {
    const load = await signedIn('policy');
    await raw`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES
      ('above','Above','policy',null),('bound','Bound','policy','above'),('inside','Inside','policy','bound'),
      ('peer','Peer','policy','bound')`;
    await raw`INSERT INTO task_published_briefs(task_id,publisher,revision,body) VALUES
      ('above','policy',1,'{"goal":"Private"}'),('bound','policy',7,'{"goal":"Private"}')`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES ('hidden-home','Private','policy','inside')`;
    await raw`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
      VALUES ('hidden-device','policy','hidden-key','Private',${randomBytes(32).toString('hex')},
      '{"schema_version":1,"sync_enabled":true,"poll_seconds":60}',now()+interval '1 hour')`;
    await raw`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids) VALUES
      ('above','policy',false,'[]'),('bound','policy',true,'["hidden-device"]')`;
    const edge = {from:'bound',to:'inside',type:'inherited_brief',revision:7};
    const result = await load();
    expect(result.references).toHaveLength(2);
    expect(result.references).toEqual(expect.arrayContaining([edge,{...edge,to:'peer'}]));
    expect(JSON.stringify(result)).not.toMatch(/hidden-|Private/);
    await raw`UPDATE plugin_instances SET scope_session_id='hidden-home' WHERE id='hidden-device'`;
    expect((await load()).references).toEqual([edge]);
    await raw`UPDATE plugin_instances SET revoked=true WHERE id='hidden-device'`;
    expect((await load()).references).toEqual([]);
    await raw`UPDATE plugin_instances SET revoked=false,credential_expires_at=now()-interval '1 minute' WHERE id='hidden-device'`;
    expect((await load()).references).toEqual([]);
    await raw`UPDATE plugin_instances SET credential_expires_at=now()+interval '1 hour',
      desired_config=jsonb_set(desired_config,'{sync_enabled}','false') WHERE id='hidden-device'`;
    expect((await load()).references).toEqual([]);
    await raw`UPDATE plugin_instances SET desired_config=jsonb_set(desired_config,'{sync_enabled}','true') WHERE id='hidden-device'`;
    await raw`UPDATE task_context_policies SET enabled=false WHERE task_id='bound'`;
    expect((await load()).references).toEqual([]);
  });

  it('deduplicates explicit links and only keeps live cross-task continuations under the same scope', async () => {
    const load = await signedIn('links');
    await raw`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES
      ('origin','First','links',null),('receipt','Second','links','origin'),('another','Other','links',null),
      ('hidden-task','Private','foreign','origin'),('isolated','Isolated','links','hidden-task')`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES
      ('s1','Private','links','origin'),('s2','Private','links','receipt'),('s3','Private','links','another'),
      ('s4','Private','links','another'),('s5','Private','links','isolated'),('s6','Private','foreign','receipt'),
      ('s7','Private','links','hidden-task'),('s8','Private','links','origin')`;
    await raw`INSERT INTO session_continuations(source_id,destination_id,parent_id,owner_user_id,platform) VALUES
      ('s1','s2','origin','links','codex'),('s1','s3','origin','links','codex'),
      ('s1','s4','origin','foreign','codex'),('s1','s8','origin','links','codex')`;
    await raw`INSERT INTO session_links(id,session_a,session_b,label) VALUES
      ('l1','s1','s3','Private'),('l2','s1','s4','Private'),('l3','s1','s5','Private'),
      ('l4','s1','s6','Private'),('l5','s1','s7','Private'),('l6','s1','s8','Private')`;
    const continuation = {from:'origin',to:'receipt',type:'source_session',revision:null};
    const link = {from:'another',to:'origin',type:'linked_session',revision:null};
    const result = await load();
    expect(result.references).toEqual([link,continuation]);
    expect(JSON.stringify(result)).not.toMatch(/hidden-|Private/);
    await raw`UPDATE sessions SET class='group' WHERE id='s2'`;
    expect((await load()).references).toEqual([link]);
    await raw`UPDATE sessions SET class='trusted' WHERE id='s2'`;
    await raw`UPDATE tasks SET parent_id=NULL WHERE id='receipt'`;
    expect((await load()).references).toEqual([link]);
    await raw`UPDATE tasks SET parent_id='origin' WHERE id='receipt'`;
    await raw`UPDATE sessions SET archived=true WHERE id='s1'`;
    expect((await load()).references).toEqual([]);
    await raw`UPDATE sessions SET archived=false WHERE id='s1'`;
    await raw`INSERT INTO task_context_policies(task_id,owner_user_id,enabled) VALUES ('origin','links',false)`;
    expect((await load()).references).toEqual([]);
    await raw`DELETE FROM task_context_policies WHERE task_id='origin'`;
    await raw`DELETE FROM session_links WHERE session_b IN ('s3','s4','s8')`;
    expect((await load()).references).toEqual([continuation]);
    await raw`UPDATE sessions SET task_id='another' WHERE id='s1'`;
    expect((await load()).references).toEqual([]);
  });
});
