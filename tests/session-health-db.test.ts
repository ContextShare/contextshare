import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SessionHealth } from '../src/lib/session-health/contract';
import { approvalInstalled } from '@features/approval/metadata';
import { standalone } from '../src/lib/component-mode';

const base = process.env.PCP_TEST_DATABASE_URL;
const target = base ? new URL(base) : undefined;
const safe = target && /test/i.test(target.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);
type Browser = {sessionValue:string;csrfValue:string};
const answer = 'Private \u2603, "quoted", / and \\ \u2028\n[PCP-OUTCOME v1 done]';
const external = (n: number) => 'b'.repeat(64) + ':' + n;
const round = 'c'.repeat(64);
const fake = 'f'.repeat(64);
// Rows from a previous full install do not attest completed turns in plain core.
const completed = standalone ? 'unknown' : 'turn_complete';
const suggested = standalone ? null : 'done';

describe.skipIf(!safe)('personal session health (disposable PostgreSQL)', () => {
  const name = 'pcp_test_health_' + randomUUID().replaceAll('-', '');
  const token = randomBytes(32).toString('hex');
  let created = false;
  let sql: ReturnType<typeof postgres>;
  let route: typeof import('../src/app/api/v1/sessions/[id]/health/route');
  let batch: typeof import('../src/app/api/v1/sessions/health/route');
  let web: typeof import('../src/lib/web-session');
  let receipts: typeof import('../src/lib/sync-receipts');
  let owner: Browser, other: Browser;

  beforeAll(async () => {
    if (!safe || !target || !base) throw new Error('Health fixtures require an isolated test database');
    const admin = postgres(base, {max:1});
    try {
      await admin`CREATE DATABASE ${admin(name)}`;
      created = true;
    } finally { await admin.end(); }
    target.pathname = '/' + name;
    vi.stubEnv('DATABASE_URL',target.href);
    vi.stubEnv('PCP_STATS_ENABLED','true');
    vi.stubEnv('PCP_APPROVAL_ENABLED','true');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP','');
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN','1');
    vi.stubEnv('PCP_ADMIN_TOKEN',token);
    vi.stubEnv('PCP_INSTANCE_SECRET',randomBytes(32).toString('hex'));
    execFileSync(process.execPath,['scripts/deploy-init.js'],{env:process.env,stdio:'pipe',timeout:20000});
    sql = postgres(target.href,{onnotice:()=>{}});
    await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin) VALUES
      ('reader','https://id.test','one','One',false),('other','https://id.test','two','Two',true)`;
    web = await import('../src/lib/web-session');
    receipts = await import('../src/lib/sync-receipts');
    owner = await web.createWebSession('reader');
    other = await web.createWebSession('other');
    route = await import('../src/app/api/v1/sessions/[id]/health/route');
    batch = await import('../src/app/api/v1/sessions/health/route');
  },30000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql?.end();
    if (!created || !base) return;
    const admin = postgres(base,{max:1});
    try { await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`; }
    finally { await admin.end(); }
  });

  async function call(id: string | null, auth: Browser | string | null, body?: object, query = '', displayed?: string) {
    const headers: Record<string,string> = {};
    if (typeof auth === 'string') headers.authorization = 'Bearer ' + auth;
    else if (auth) {
      headers.cookie = web.SESSION_COOKIE + '=' + auth.sessionValue;
      headers[web.CSRF_HEADER] = auth.csrfValue;
    }
    if (displayed) headers['X-PCP-Review-Digest'] = displayed;
    const method = body ? 'PUT' : 'GET';
    const request = new NextRequest('https://pcp.test/api/v1/sessions/' + (id ? id + '/' : '') + 'health' + query,
      {method,headers,body:body && JSON.stringify(body)});
    const reply = id === null ? await batch.GET(request) : await route[method](request,{params:{id}});
    expect(reply.headers.get('cache-control')).toBe('private, no-store');
    const data = await reply.json();
    expect(JSON.stringify(data)).not.toMatch(/Private|PCP-OUTCOME|question-secret|device-secret|evidence_hash|snapshot_hash|message_key|history/);
    return {status:reply.status,data};
  }
  async function read(id: string): Promise<SessionHealth> {
    const result = await call(id,owner);
    expect(result.status,result.data.code).toBe(200);
    return result.data;
  }
  async function decide(id: string, outcome: string | null = 'done') {
    const {revision} = await read(id);
    const response = await call(id,owner,{revision,outcome});
    expect(response.status,response.data.code).toBe(200);
    return response.data as SessionHealth;
  }
  async function confirm(id: string) {
    const rows = await sql<{role:string;ordinal:number;content:string}[]>`
      SELECT role,content,ordinal FROM messages WHERE session_id=${id} ORDER BY ordinal`;
    const hash = receipts.syncSnapshotHash(rows);
    await sql`INSERT INTO sync_receipts(session_id,source_key,provider,device_id,state,cursor,confirmed_at,snapshot_hash)
      VALUES (${id},${'desk:codex:'+id},'codex','desk','synced',${rows.at(-1)?.ordinal ?? 0},now(),${hash})
      ON CONFLICT(session_id) DO UPDATE SET state='synced',snapshot_hash=excluded.snapshot_hash,
        cursor=excluded.cursor,confirmed_at=now()`;
    return hash;
  }
  async function createSession(id: string) {
    await sql`INSERT INTO tasks(id,title,owner_user_id) VALUES (${'t-'+id},'Private task','reader')`;
    await sql`INSERT INTO sessions(id,title,owner_user_id,task_id,agent_name,device_id,external_key)
      VALUES (${id},'Private session','reader',${'t-'+id},'codex','desk',${'desk:codex:'+id})`;
  }
  async function importTurn(id: string, role: string, timestamp: string | null) {
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at,external_message_id,provider_timestamp) VALUES
      (${id+'-1'},${id},1,'user','Private question',now(),${external(1)},NULL),
      (${id+'-2'},${id},2,${role},${answer},now(),${external(2)},${timestamp})`;
    await sql`INSERT INTO session_stats(session_id,event_key,message_id,message_key,kind,state,sequence,round_key) VALUES
      (${id},${round},${id+'-1'},${external(1)},'round','complete',0,${round}),
      (${id},${'d'.repeat(64)},${id+'-2'},${external(2)},'message','complete',2,${round})`;
    return confirm(id);
  }
  async function seed(id: string, role = 'assistant') {
    await createSession(id);
    return importTurn(id,role,null);
  }

  it('allows an initial import but rejects suggestions made before a task edit or reassignment', async () => {
    const earlier = '2001-01-01T00:00:00Z';
    for (const id of ['initial','edited','moved']) {
      await createSession(id);
      if (id === 'edited') await sql`UPDATE tasks SET description='Revised requirements' WHERE id='t-edited'`;
      if (id === 'moved') {
        await sql`INSERT INTO tasks(id,title,owner_user_id) VALUES ('destination','New task','reader')`;
        await sql`UPDATE sessions SET task_id='destination' WHERE id='moved'`;
      }
      await importTurn(id,'assistant',earlier);
      expect(await read(id)).toMatchObject({verified:true,activity:completed,task_completed:false,
        agent:id === 'initial' ? suggested : null,owner:null});
      expect(await sql`SELECT FROM session_outcomes WHERE session_id=${id}`).toHaveLength(0);
    }
    expect((await decide('initial','done')).task_completed).toBe(false);
    expect((await read('initial')).task_completed).toBe(false);
  });

  it('restricts single and batch reads, browser identity, query, CSRF, task scope and server membership', async () => {
    await seed('access');
    await sql`UPDATE sessions SET principal='fixture:link' WHERE id='access'`;
    await sql`INSERT INTO identities(principal,user_id,link_method) VALUES ('fixture:link','other','admin')`;
    expect((await call('access',null)).status).toBe(401);
    expect((await call('access',token)).status).toBe(403);
    expect((await call('access',other)).status).toBe(404);
    expect((await call('access',other,{revision:fake,outcome:'done'})).status).toBe(404);
    expect((await call(null,other,undefined,'?id=access')).data).toEqual({items:[]});
    const query = '?id=access&id=missing';
    expect((await call(null,owner,undefined,query)).data).toEqual({items:[await read('access')]});
    for (const q of ['', '?id=access&id=access','?id=access&owner=reader','?id=',
      '?' + Array.from({length:51},(_,i)=>'id='+i).join('&')]) expect((await call(null,owner,undefined,q)).status).toBe(400);
    expect((await call('access',owner,undefined,'?id=access')).status).toBe(400);
    const change = {revision:(await read('access')).revision,outcome:'done'};
    expect((await call('access',{...owner,csrfValue:'bad'},change)).status).toBe(403);
    for (const invalid of [{...change,outcome:'complete'},{...change,owner:'other'},{...change,revision:'x'},{}]) {
      expect((await call('access',owner,invalid)).status).toBe(400);
    }
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP','removed');
    try {
      expect((await call('access',owner)).status).toBe(403);
      expect((await call('access',owner,change)).status).toBe(403);
    } finally { vi.stubEnv('PCP_OIDC_REQUIRED_GROUP',''); }
    const revoked = await web.createWebSession('reader');
    await web.destroyWebSession(revoked.sessionValue);
    expect((await call('access',revoked)).status).toBe(401);
    await sql`UPDATE sessions SET archived=true WHERE id='access'`;
    expect((await call('access',owner)).status).toBe(404);
    await sql`UPDATE sessions SET archived=false,mode='locked' WHERE id='access'`;
    expect((await call('access',owner,change)).status).toBe(404);
    await sql`UPDATE sessions SET mode='wild',class='group' WHERE id='access'`;
    expect((await call('access',owner)).status).toBe(404);
    await sql`UPDATE sessions SET class='trusted' WHERE id='access'`;
    await sql`UPDATE tasks SET owner_user_id='other' WHERE id='t-access'`;
    expect((await call('access',owner)).status).toBe(404);
    expect((await call(null,owner,undefined,query)).data).toEqual({items:[]});
  });

  it('binds the displayed result, records one concurrent choice, and makes clear a new revision', async () => {
    const hash = await seed('race');
    const initial = await read('race');
    expect(initial).toMatchObject({verified:true,activity:completed,agent:suggested,owner:null,task_completed:false});
    expect((await call('race',owner,undefined,'',hash)).status).toBe(200);
    expect((await call('race',owner,undefined,'',fake)).status).toBe(409);
    const pending = (outcome:string) => call('race',owner,{revision:initial.revision,outcome});
    const saves = await Promise.all([pending('ready_for_review'),pending('terminated')]);
    expect(saves.map(s=>s.status).sort()).toEqual([200,409]);
    const current = await read('race');
    expect(current.revision).not.toBe(initial.revision);
    expect(current.owner).toBe(saves.find(s=>s.status===200)!.data.owner);
    expect(current.owner_at).toMatch(/Z$/);
    expect(current.agent).toBe(suggested);
    expect((await pending('done')).data.code).toBe('HEALTH_CHANGED');
    const cleared = await decide('race',null);
    expect(cleared).toMatchObject({owner:null,owner_at:null,agent:suggested,superseded:false,task_completed:false});
    expect(cleared.revision).not.toBe(initial.revision);
    expect(cleared.revision).not.toBe(current.revision);
    const log = await sql`SELECT outcome FROM session_outcomes WHERE session_id='race' ORDER BY id`;
    expect(log.map(r=>r.outcome)).toEqual([current.owner,'clear']);
    await expect(sql`UPDATE session_outcomes SET outcome='done' WHERE session_id='race'`).rejects.toMatchObject({code:'55000'});
    await expect(sql`DELETE FROM session_outcomes WHERE session_id='race'`).rejects.toMatchObject({code:'55000'});
    expect(await sql`SELECT completed FROM tasks WHERE id='t-race'`).toEqual([{completed:false}]);
    expect(await sql`SELECT FROM notification_deliveries WHERE object_id='race'`).toHaveLength(0);
    await sql`DELETE FROM messages WHERE session_id='race'`;
    await sql`DELETE FROM sessions WHERE id='race'`;
    expect(await sql`SELECT FROM session_outcomes WHERE session_id='race'`).toHaveLength(0);
  });

  it('rejects old reviews when late tool and round events change the evidence, retaining the owner mark', async () => {
    const id = 'late-tool';
    await seed(id);
    const prior = await decide(id,'ready_for_review');
    expect(prior.agent).toBe(suggested);
    await sql`UPDATE session_stats SET duration_ms=20 WHERE session_id=${id} AND kind='round'`;
    expect((await read(id)).revision).toBe(prior.revision);

    await sql`INSERT INTO session_stats(session_id,event_key,message_id,message_key,kind,state,sequence,round_key,tool)
      VALUES (${id},${fake},${id+'-2'},${external(2)},'tool','complete',3,${round},'other')`;
    const changed = await read(id);
    if (standalone) {
      expect(changed).toEqual(prior);
      return;
    }
    expect(changed).toMatchObject({activity:'turn_complete',agent:null,owner:'ready_for_review',superseded:false});
    expect(changed.revision).not.toBe(prior.revision);
    expect(await call(id,owner,{revision:prior.revision,outcome:'done'}))
      .toMatchObject({status:409,data:{code:'HEALTH_CHANGED'}});

    const next = 'e'.repeat(64);
    await sql`INSERT INTO session_stats(session_id,event_key,message_id,message_key,kind,state,sequence,round_key)
      VALUES (${id},${next},${id+'-2'},${external(2)},'round','running',4,${next})`;
    expect(await call(id,owner,{revision:changed.revision,outcome:'done'}))
      .toMatchObject({status:409,data:{code:'HEALTH_CHANGED'}});
    expect(await read(id)).toMatchObject({activity:'unknown',owner:'ready_for_review',superseded:false});
    expect(await sql`SELECT outcome FROM session_outcomes WHERE session_id=${id}`)
      .toMatchObject([{outcome:'ready_for_review'}]);
  });

  it('does not accept a form opened before a delayed cancellation was reported', async () => {
    const id = 'late-cancel';
    await seed(id);
    await sql`UPDATE session_stats SET state='running' WHERE session_id=${id} AND kind='round'`;
    const prior = await read(id);
    expect(prior).toMatchObject({activity:'unknown',agent:null});
    await sql`UPDATE session_stats SET state='cancelled' WHERE session_id=${id} AND kind='round'`;
    if (standalone) {
      expect(await read(id)).toEqual(prior);
      expect(await call(id,owner,{revision:prior.revision,outcome:'terminated'}))
        .toMatchObject({status:200,data:{activity:'unknown',owner:'terminated'}});
      return;
    }
    expect(await call(id,owner,{revision:prior.revision,outcome:'terminated'}))
      .toMatchObject({status:409,data:{code:'HEALTH_CHANGED'}});
    expect(await read(id)).toMatchObject({activity:'interrupted',agent:null,owner:null});
    expect(await sql`SELECT FROM session_outcomes WHERE session_id=${id}`).toHaveLength(0);
  });

  it('distinguishes an interrupted round, delayed completion, lost reporter and fresh work', async () => {
    await seed('signal');
    await sql`UPDATE session_stats SET state='cancelled' WHERE kind='round' AND session_id='signal'`;
    expect(await read('signal')).toMatchObject({activity:standalone ? 'unknown' : 'interrupted',agent:null});
    await sql`UPDATE session_stats SET state='running' WHERE kind='round' AND session_id='signal'`;
    await sql`INSERT INTO notification_completions(session_id,reporter,completion_id) VALUES ('signal','codex','late')`;
    expect(await read('signal')).toMatchObject({activity:'unknown',agent:null});
    await sql`INSERT INTO session_presence(session_id,reporter,run_id,state,activity,seen_at)
      VALUES ('signal','codex','report','synced','working',now()-interval '70 seconds')`;
    expect((await read('signal')).activity).toBe('stale');
    await sql`UPDATE session_presence SET seen_at=now() WHERE session_id='signal'`;
    expect((await read('signal')).activity).toBe('working');
    await sql`UPDATE session_presence SET state='closed' WHERE session_id='signal'`;
    expect((await read('signal')).activity).toBe('unknown');
    await sql`UPDATE session_stats SET state='complete',message_key=${external(3)} WHERE kind='round' AND session_id='signal'`;
    expect(await read('signal')).toMatchObject({activity:'unknown',agent:null});
    await seed('not-agent','user');
    expect((await read('not-agent')).agent).toBeNull();
    await seed('unmeasured');
    vi.stubEnv('PCP_STATS_ENABLED','false');
    try {
      expect(await read('unmeasured')).toMatchObject({activity:'unknown',agent:null,verified:true});
      expect(await decide('unmeasured')).toMatchObject({owner:'done',agent:null,task_completed:false});
    } finally { vi.stubEnv('PCP_STATS_ENABLED','true'); }
  });

  it('does not resurrect a verdict after edits, an undo, later messages, removal or a changed result attachment', async () => {
    await seed('edits');
    const current = await decide('edits');
    await sql`UPDATE sync_receipts SET state='failed' WHERE session_id='edits'`;
    expect(await read('edits')).toMatchObject({verified:false,owner:null,revision:null,agent:null});
    await confirm('edits');
    expect(await read('edits')).toEqual(current);
    await sql`UPDATE messages SET content='Changed' WHERE id='edits-2'`;
    expect((await call('edits',owner,{revision:current.revision,outcome:'terminated'})).data.code).toBe('HEALTH_UNVERIFIED');
    expect(await read('edits')).toMatchObject({verified:false,activity:'stale',owner:null,agent:null});
    await sql`UPDATE messages SET content=${answer} WHERE id='edits-2'`;
    expect(await read('edits')).toMatchObject({verified:true,superseded:true,owner:null,agent:null});
    await decide('edits');
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      VALUES ('next','edits',3,'user','More work',now())`;
    expect((await read('edits')).verified).toBe(false);
    await confirm('edits');
    expect(await read('edits')).toMatchObject({superseded:true,owner:null,activity:'unknown',agent:null});
    await sql`DELETE FROM messages WHERE id='next'`;
    await confirm('edits');
    expect((await read('edits')).superseded).toBe(true);
    await sql`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,size_bytes,mime_type,filename)
      VALUES ('att','edits','edits-2','att-key',${fake},${fake},1,'text/plain','Private.txt')`;
    await decide('edits');
    await sql`UPDATE attachments SET blob_sha256=${round} WHERE id='att'`;
    expect((await read('edits')).superseded).toBe(true);
  });

  it('keeps heartbeats and compaction neutral and tracks task scope and ownership across reversals', async () => {
    await seed('scope');
    const current = await decide('scope');
    await sql`INSERT INTO session_presence(session_id,reporter,run_id,state,activity)
      VALUES ('scope','codex','presence','synced','idle')`;
    await sql`INSERT INTO compactions(id,session_id,summary) VALUES ('summary','scope','Private compaction')`;
    expect(await read('scope')).toEqual(current);
    await sql`UPDATE tasks SET completed=true WHERE id='t-scope'`;
    await sql`UPDATE tasks SET completed=false WHERE id='t-scope'`;
    expect(await read('scope')).toMatchObject({superseded:true,task_completed:false,owner:null});
    await decide('scope');
    await sql`UPDATE tasks SET owner_user_id='other' WHERE id='t-scope'`;
    await sql`UPDATE tasks SET owner_user_id='reader' WHERE id='t-scope'`;
    expect((await read('scope')).superseded).toBe(true);
    await decide('scope');
    await sql`UPDATE sessions SET owner_user_id='other' WHERE id='scope'`;
    await sql`UPDATE sessions SET owner_user_id='reader' WHERE id='scope'`;
    expect((await read('scope')).superseded).toBe(true);
    await sql`INSERT INTO tasks(id,title,owner_user_id) VALUES ('parent','Parent','reader')`;
    await sql`UPDATE tasks SET parent_id='parent' WHERE id='t-scope'`;
    await decide('scope');
    await sql`INSERT INTO task_published_briefs(task_id,publisher,revision,body)
      VALUES ('parent','reader',1,'{"goal":"New requirements"}')`;
    expect((await read('scope')).superseded).toBe(true);
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled) VALUES ('t-scope','reader',false)`;
    const restricted = await decide('scope');
    await sql`INSERT INTO task_published_briefs(task_id,publisher,revision,body)
      VALUES ('parent','reader',2,'{"goal":"Outside the scope"}')`;
    expect(await read('scope')).toEqual(restricted);
    await sql`UPDATE task_context_policies SET revision=2 WHERE task_id='t-scope'`;
    expect((await read('scope')).superseded).toBe(true);
  });

  it('only shows a live, authorized, answerable request and ignores delivery of an unchanged answer', async () => {
    await seed('approval');
    await decide('approval');
    await sql`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
      VALUES ('owner-plugin','reader','desk','device-secret',${randomBytes(32).toString('hex')},
        '{"schema_version":1,"sync_enabled":true,"poll_seconds":60}',now()+interval '1 hour')`;
    await sql`INSERT INTO connection_sessions(instance_id,session_id,purpose,local_key)
      VALUES ('owner-plugin','approval','upload','desk:codex:approval')`;
    await sql`INSERT INTO session_writer_locks(session_id,run_id,owner_key,expires_at)
      VALUES ('approval','writer','plugin:owner-plugin',now()+interval '1 hour')`;
    await sql`INSERT INTO session_writer_runs(session_id,run_id,owner_key) VALUES ('approval','writer','plugin:owner-plugin')`;
    await sql`INSERT INTO approval_questions(id,owner_id,session_id,task_id,instance_id,device_id,agent,native_id,
      run_id,grant_created_at,state,can_clarify,request_hash,question,expires_at)
      SELECT ${randomUUID()}::uuid,'reader','approval','t-approval','owner-plugin','desk','codex','approval',
        'writer',created_at,'open',true,${fake},'{"title":"question-secret"}'::jsonb,now()+interval '1 hour'
      FROM connection_sessions WHERE session_id='approval'`;
    const activity = async () => (await read('approval')).activity;
    if (!approvalInstalled) {
      expect(await activity()).not.toBe('waiting_approval');
      return;
    }
    expect(await read('approval')).toMatchObject({activity:'waiting_approval',superseded:true,owner:null,agent:null});
    vi.stubEnv('PCP_APPROVAL_ENABLED','false');
    try { expect(await activity()).not.toBe('waiting_approval'); }
    finally { vi.stubEnv('PCP_APPROVAL_ENABLED','true'); }
    await sql`UPDATE users SET component_preferences='{"contextapproval":false}' WHERE id='reader'`;
    expect(await activity()).not.toBe('waiting_approval');
    await sql`UPDATE users SET component_preferences='{}' WHERE id='reader'`;
    await sql`UPDATE session_writer_locks SET expires_at=now() WHERE session_id='approval'`;
    expect(await activity()).not.toBe('waiting_approval');
    await sql`UPDATE session_writer_locks SET expires_at=now()+interval '1 hour' WHERE session_id='approval'`;
    await sql`UPDATE approval_questions SET expires_at=now() WHERE session_id='approval'`;
    expect(await activity()).not.toBe('waiting_approval');
    await sql`UPDATE approval_questions SET expires_at=now()+interval '1 hour',state='clarification' WHERE session_id='approval'`;
    expect(await activity()).not.toBe('waiting_approval');
    await sql`UPDATE approval_questions SET state='open',revision=2 WHERE session_id='approval'`;
    expect(await activity()).toBe('waiting_approval');
    await sql`UPDATE plugin_instances SET revoked=true WHERE id='owner-plugin'`;
    expect(await activity()).not.toBe('waiting_approval');
    await sql`UPDATE approval_questions SET state='answered',decision='{"choice_id":"A"}' WHERE session_id='approval'`;
    const result = await decide('approval','ready_for_review');
    await sql`UPDATE approval_questions SET state='claimed' WHERE session_id='approval'`;
    await sql`UPDATE approval_questions SET state='consumed' WHERE session_id='approval'`;
    expect(await read('approval')).toEqual(result);
  });

  it('requires a verified receipt for the correct device and a final assistant turn for an advisory marker', async () => {
    await seed('provenance');
    await sql`UPDATE sync_receipts SET device_id='different' WHERE session_id='provenance'`;
    expect(await read('provenance')).toMatchObject({verified:false,agent:null,revision:null});
    await sql`UPDATE sync_receipts SET device_id='desk',cursor=1 WHERE session_id='provenance'`;
    expect((await read('provenance')).verified).toBe(false);
    await confirm('provenance');
    expect((await read('provenance')).agent).toBe(suggested);
    await sql`INSERT INTO session_stats(session_id,event_key,message_id,message_key,kind,state,sequence,round_key,tool)
      VALUES ('provenance',${fake},'provenance-2',${external(2)},'tool','complete',3,${round},'other')`;
    expect((await read('provenance')).agent).toBeNull();
    await sql`INSERT INTO session_stats(session_id,event_key,message_id,message_key,kind,state,sequence,round_key)
      VALUES ('provenance',${'e'.repeat(64)},'provenance-2',${external(2)},'round','running',4,${'e'.repeat(64)})`;
    expect(await read('provenance')).toMatchObject({activity:'unknown',agent:null,verified:true});
    await sql`INSERT INTO session_presence(session_id,reporter,run_id,state,activity)
      VALUES ('provenance','codex','later','unsynced','working')`;
    expect(await read('provenance')).toMatchObject({activity:'working',agent:null,verified:false,revision:null});
  });
});
