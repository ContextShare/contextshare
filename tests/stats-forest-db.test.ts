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
      SELECT id,'https://id.test',id,id FROM unnest(ARRAY[
        'gates','reader','foreign','brief','links','policy','described','rounds','signals','anchors']) AS u(id)`;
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

  const external = 'a'.repeat(64) + ':1';
  async function recordRounds(id: string, count: number, terminal = 'complete') {
    const message = 'internal-' + id;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,external_message_id,observed_at)
      VALUES (${message},${id},1,'user','Private transcript',${external},now())`;
    await raw`INSERT INTO session_stats(session_id,event_key,message_id,message_key,kind,state,sequence,round_key)
      SELECT ${id},lpad(to_hex(n),64,'0'),${message},${external},'round',
        CASE WHEN n=${count}::int THEN ${terminal} ELSE 'complete' END,n,lpad(to_hex(n),64,'0')
      FROM generate_series(1,${count}::int) AS turns(n)`;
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
      ('hidden-import','Private session','foreign','hidden-legacy',null,'trusted',false,null),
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
        ...(admin ? {binding:{direct:0,unowned:0,archived:0,group:0,key_elsewhere:false}} : {}),
        session_count:0,round_count:null,health:'unmeasured',projects:[],updated_at:'2019-01-01T00:00:00.000Z'});
      for (const id of ['own','second']) {
        expect(result.tasks).toContainEqual({id,title:'Current task',parent_id:null,completed:false,
          session_count:1,round_count:null,health:'unmeasured',
          projects:[{id:'active',name:'Active'},{id:'tag',name:'Tag'}],updated_at:expect.any(String)});
      }
      expect(JSON.stringify(result)).not.toMatch(/hidden-|Private|Unowned|Retired|shared:fixture/);
    }
    await raw`UPDATE sessions SET archived=true WHERE project_id='active'`;
    expect((await load()).tasks.find(t=>t.id==='own')).toMatchObject({session_count:0,projects:[{id:'tag',name:'Tag'}]});
    expect((await load()).tasks.find(t=>t.id==='own')?.binding).toEqual({
      direct:4,unowned:0,archived:2,group:1,key_elsewhere:false,
    });
    await raw`UPDATE users SET is_admin=false WHERE id='reader'`;
    expect((await load()).tasks.some(t=>t.binding)).toBe(false);
  });

  it('sums only direct personal rounds and withholds other recordings and their activity even from admins', async () => {
    const load = await signedIn('rounds');
    await raw`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES
      ('root-r','Root','rounds',null),('long-r','Long','rounds','root-r'),('short-r','Short','rounds','root-r')`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id,created_at) VALUES
      ('hidden-first','Private','rounds','long-r',now()-interval '2 days'),
      ('hidden-next','Private','rounds','long-r',now()-interval '1 day'),
      ('hidden-small','Private','rounds','short-r',now())`;
    await recordRounds('hidden-first',88,'failed');
    await recordRounds('hidden-next',2);
    await recordRounds('hidden-small',10,'cancelled');
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id,class,archived,principal,mode) VALUES
      ('masked-group','Private','rounds','long-r','group',false,null,'wild'),
      ('masked-archived','Private','rounds','long-r','trusted',true,null,'wild'),
      ('masked-linked','Private','foreign','long-r','trusted',false,'shared:forest','wild'),
      ('masked-locked','Private','rounds','short-r','trusted',false,null,'locked')`;
    await raw`INSERT INTO identities(principal,user_id,link_method) VALUES ('shared:forest','rounds','admin')`;
    for (const suffix of ['group','archived','linked','locked']) await recordRounds('masked-'+suffix,3);
    await raw`INSERT INTO session_presence(session_id,reporter,run_id,state,activity)
      SELECT id,'codex','private-run','synced','working' FROM sessions WHERE id LIKE 'masked-%'`;
    for (const admin of [false,true]) {
      await raw`UPDATE users SET is_admin=${admin} WHERE id='rounds'`;
      const result = await load();
      expect(result.tasks.find(t=>t.id==='root-r')).toMatchObject({session_count:0,round_count:null,health:'unmeasured'});
      expect(result.tasks.find(t=>t.id==='long-r')).toMatchObject({session_count:2,round_count:90,health:'turn_complete'});
      expect(result.tasks.find(t=>t.id==='short-r')).toMatchObject({round_count:10,health:'interrupted'});
      expect(JSON.stringify(result)).not.toMatch(/hidden-|masked-|internal-|private|[a-f0-9]{64}/i);
    }
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES ('later','Later','rounds','long-r')`;
    expect((await load()).tasks.find(t=>t.id==='long-r')).toMatchObject({round_count:90,health:'unmeasured'});
    await raw`UPDATE sessions SET archived=true WHERE id IN ('later','hidden-next')`;
    expect((await load()).tasks.find(t=>t.id==='long-r')).toMatchObject({round_count:88,health:'failed'});
  });

  it('counts each round once across reporters and requires live work beyond idle heartbeats or running timers', async () => {
    const load = await signedIn('signals');
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('sig','Signals','signals')`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES
      ('sig-a','Earlier','signals','sig'),('sig-b','Later','signals','sig')`;
    await recordRounds('sig-a',1);
    await recordRounds('sig-b',2,'running');
    await raw`INSERT INTO session_presence(session_id,reporter,run_id,state,activity,seen_at) VALUES
      ('sig-a','codex','first','synced','working',now()-interval '10 seconds'),
      ('sig-a','opencode','second','synced','idle',now()-interval '5 seconds'),
      ('sig-b','codex','third','synced','idle',now())`;
    expect((await load()).tasks[0]).toMatchObject({round_count:3,health:'working'});
    await raw`UPDATE session_presence SET state='closed' WHERE session_id='sig-a'`;
    expect((await load()).tasks[0]).toMatchObject({round_count:3,health:'unmeasured'});
    await raw`UPDATE sessions SET created_at=now()-interval '2 days', last_message_at=null WHERE task_id='sig'`;
    await raw`UPDATE session_presence SET seen_at=now()-interval '2 minutes' WHERE session_id='sig-b'`;
    expect((await load()).tasks[0]).toMatchObject({round_count:3,health:'stale'});
    await raw`UPDATE session_presence SET state='closed' WHERE session_id='sig-b'`;
    await raw`UPDATE sessions SET archived=true WHERE id='sig-a'`;
    expect((await load()).tasks[0]).toMatchObject({round_count:2,health:'unmeasured'});
  });

  it('checks current and imported anchors, and suppresses ambiguous or invalid latest signals', async () => {
    const load = await signedIn('anchors');
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('anchors-t','Anchors','anchors')`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES ('anchors-s','Private','anchors','anchors-t')`;
    await recordRounds('anchors-s',2,'cancelled');
    await raw`INSERT INTO session_stats(session_id,event_key,message_id,message_key,kind,state,sequence,tool)
      VALUES ('anchors-s',${'f'.repeat(64)},'internal-anchors-s',${external},'tool','failed',4,'exec_command')`;
    await raw`UPDATE messages SET external_message_id=null WHERE id='internal-anchors-s'`;
    expect((await load()).tasks[0]).toMatchObject({round_count:null,health:'unmeasured'});
    await raw`INSERT INTO message_sync_keys(session_id,external_id,message_id)
      VALUES ('anchors-s',${external},'internal-anchors-s')`;
    expect((await load()).tasks[0]).toMatchObject({round_count:2,health:'interrupted'});
    await raw`UPDATE session_stats SET message_key=${'b'.repeat(64)+':1'} WHERE session_id='anchors-s' AND sequence=2`;
    expect((await load()).tasks[0]).toMatchObject({round_count:1,health:'unmeasured'});
    await raw`UPDATE session_stats SET message_key=${external},sequence=1 WHERE session_id='anchors-s' AND sequence=2`;
    expect((await load()).tasks[0]).toMatchObject({round_count:2,health:'unmeasured'});
    await raw`UPDATE messages SET external_message_id=${'c'.repeat(64)+':1'} WHERE id='internal-anchors-s'`;
    expect((await load()).tasks[0]).toMatchObject({round_count:null,health:'unmeasured'});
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

  it('previews, confirms and audits binding changes without claiming mirrors or crossing accounts', async () => {
    const {POST} = await import('../src/app/api/v1/stats/forest/[id]/bindings/route');
    const {sessionValue,csrfValue} = await web.createWebSession('gates');
    const send = async (id:string,body:unknown,status=200,csrf=csrfValue) => {
      const reply = await POST(new NextRequest('https://pcp.test/api/v1/stats/forest/'+id+'/bindings',{
        method:'POST',headers:{cookie:web.SESSION_COOKIE+'='+sessionValue,'X-PCP-CSRF':csrf},
        body:JSON.stringify(body),
      }),{params:{id}});
      const value = await reply.json();
      expect(reply.status,value.code).toBe(status);
      expect(reply.headers.get('cache-control')).toBe('private, no-store');
      return value;
    };
    const preview = {action:'preview'};
    await send('review',preview,403);
    await raw`UPDATE users SET is_admin=true WHERE id='gates'`;
    await raw`INSERT INTO tasks(id,title,owner_user_id,external_key) VALUES
      ('review','Review',null,'full-private-key'),('before','Before',null,null),
      ('restore','Restore','gates',null),('other-account','Hidden','foreign',null)`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id,external_key,class,archived) VALUES
      ('original','Check',null,'before','full-private-key','unattributed',false),
      ('copy','Check',null,'before',null,'unattributed',false),
      ('blocked','Check',null,'before',null,'group',false),
      ('arch','Check','gates','restore',null,'trusted',true),
      ('hidden-review','Check','foreign','other-account',null,'trusted',false)`;
    await send('review',preview,403,'bad');
    await send('other-account',preview,404);
    const result = await send('review',{...preview,query:'Check'});
    expect(JSON.stringify(result)).not.toMatch(/full-private-key|hidden-review|other-account/);
    expect(result.candidates.find((c:{id:string})=>c.id==='blocked').action).toBeNull();
    const [original] = (await send('review',preview)).candidates;
    expect(original).toMatchObject({id:'original',action:'move',exact:true,source_id:'before'});
    const confirm = (item:typeof original) => ({action:item.action,confirmed:true,session_id:item.id,
      source_id:item.source_id,revision:item.revision});
    await send('review',{...confirm(original),confirmed:false},400);
    await send('review',{...confirm(original),source_id:null},409);
    await raw`UPDATE sessions SET title='Changed' WHERE id='original'`;
    await send('review',confirm(original),409);
    const [current] = (await send('review',preview)).candidates;
    await send('review',confirm(current));
    await send('review',confirm(current),409);
    const [linked] = (await send('review',preview)).candidates;
    expect(linked).toMatchObject({action:'claim',unowned:true});
    await send('review',confirm(linked));
    await send('review',confirm(linked),409);
    const [archive] = (await send('restore',preview)).candidates;
    expect(archive.action).toBe('restore');
    await send('restore',confirm(archive));
    const forest = await read(sessionValue);
    for (const id of ['review','restore']) expect(forest.tasks.find((t:{id:string})=>t.id===id).session_count).toBe(1);
    expect(await raw`SELECT owner_user_id,task_id FROM sessions WHERE id='copy'`).toMatchObject([{owner_user_id:null,task_id:'before'}]);
    expect(await raw`SELECT action FROM events WHERE actor='human:gates' AND details_json->>'source'='stats'`).toHaveLength(3);
    await raw`UPDATE users SET is_admin=false WHERE id='gates'`;
    await send('review',preview,403);
  });

  it('restores imported parents for admins while keeping context and measurements personal', async () => {
    const load = await signedIn('reader');
    await raw`INSERT INTO tasks(id,title,owner_user_id,parent_id,description) VALUES
      ('import-root','Imported root',null,null,'Private instructions'),
      ('import-child','Branch',null,'import-root','Do not inherit'),
      ('import-work','Current work','reader','import-child',null)`;
    await raw`UPDATE tasks SET external_key='private-key' WHERE id='import-root'`;
    await raw`INSERT INTO sessions(id,title,task_id,external_key) VALUES
      ('legacy-source','Private recording','import-child','private-key'),
      ('legacy-mirror','Mirror','import-child',null)`;
    await recordRounds('legacy-source',3);
    for (const admin of [true,false]) {
      await raw`UPDATE users SET is_admin=${admin} WHERE id='reader'`;
      const result = await load();
      expect(result.tasks.find(t=>t.id==='import-work')?.parent_id).toBe(admin ? 'import-child' : null);
      expect(result.tasks.some(t=>t.id==='import-root')).toBe(admin);
      if (admin) expect(result.tasks.find(t=>t.id==='import-child')).toMatchObject({
        parent_id:'import-root', legacy:true, session_count:0, round_count:null, health:'unmeasured',
        binding:{direct:2,unowned:2,archived:0,group:0,key_elsewhere:false},
      });
      if (admin) expect(result.tasks.find(t=>t.id==='import-root')?.binding).toMatchObject({direct:0,key_elsewhere:true});
      expect(JSON.stringify(result)).not.toMatch(/Private instructions|Private recording|Do not inherit|legacy-source|legacy-mirror|private-key/);
      expect(result.references.filter(r=>r.from.startsWith('import-') || r.to.startsWith('import-'))).toEqual([]);
    }
  });
});
