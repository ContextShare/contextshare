import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import * as crypto from 'node:crypto';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const base = process.env.PCP_TEST_DATABASE_URL || '';
const enabled = Boolean(base) && /test/i.test(new URL(base || 'postgres://x/none').pathname);
const url = enabled ? new URL(base) : null;
if (url) { url.pathname += '_plugins'; process.env.DATABASE_URL = url.toString(); }
const config = { schema_version: 1, sync_enabled: true, poll_seconds: 30 };
const legacyConfig = { ...config, model: 'fixture-model', reasoning_effort: 'high' };
const unknownConfig = { ...config, model: null, reasoning_effort: null };
const native = '01a23d4e-3900-75b1-a4b1-98cfb79a3aef', fingerprint = 'a'.repeat(64);
describe.skipIf(!enabled)('owner scoped plugin settings and verified sync (PostgreSQL)', () => {
  let raw: ReturnType<typeof postgres>;
  let browser: { sessionValue: string; csrfValue: string };
  let other: typeof browser;
  let instances: typeof import('../src/app/api/v1/plugin-instances/route');
  let checkin: typeof import('../src/app/api/v1/plugin/check-in/route');
  let sync: typeof import('../src/app/api/v1/plugin/sync/route');
  let handoff: typeof import('../src/app/api/v1/plugin/handoff/route');
  let bindRequest: typeof import('../src/app/api/v1/plugin/bind/request/route');
  let bindStatus: typeof import('../src/app/api/v1/plugin/bind/status/route');
  let bindApprove: typeof import('../src/app/api/v1/plugin/bind/approve/route');
  let bindPoll: typeof import('../src/app/api/v1/plugin/bind/poll/route');
  let deviceAuthorization: typeof import('../src/app/oauth/device_authorization/route');
  let oauthToken: typeof import('../src/app/oauth/token/route');
  let token: string, instanceId: string;
  function req(body?: unknown, auth?: string | typeof browser, method = 'POST') {
    const headers: Record<string,string> = {'content-type':'application/json'};
    if (typeof auth === 'string') headers.authorization = `Bearer ${auth}`;
    else if (auth) { headers.cookie = `__Host-pcp_session=${auth.sessionValue}`; headers['x-pcp-csrf']=auth.csrfValue; }
    return new NextRequest('https://pcp.test/api/v1/plugin', {method,headers,...(body === undefined ? {} : {body:JSON.stringify(body)})});
  }
  function form(fields: Record<string,string>) {
    return new NextRequest('https://pcp.test/oauth/token', {method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body:new URLSearchParams(fields).toString()});
  }
  async function pair(device: string) {
    const secret = 'pcpi_' + randomBytes(32).toString('hex');
    const response = await bindRequest.POST(req({device_id:device,label:device,plugin_version:'0.4.4',platform:'linux',capabilities:[],credential_hash:createHash('sha256').update(secret).digest('hex')}));
    expect(response.status).toBe(201);
    const pending = await response.json();
    const approved = await bindApprove.POST(req({bind_id:pending.bind_id,bind_code:pending.bind_code,config},browser));
    expect(approved.status).toBe(200);
    return {id:(await approved.json()).instance_id,token:secret};
  }
  beforeAll(async()=>{
    process.env.PCP_INSTANCE_SECRET='plugin-test-instance-secret-0123456789abcdef';
    const admin=postgres(base,{max:1,onnotice:()=>{}});
    const name=url!.pathname.slice(1).replace(/"/g,'');
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE "${name}"`);await admin.end();
    raw=postgres(url!.toString(),{max:2,onnotice:()=>{}});
    for(let i=0;i<2;i++)execFileSync('node',['scripts/deploy-init.js'],{env:{...process.env,PCP_ADMIN_TOKEN:'x'.repeat(40)},stdio:'pipe'});
    const {ensureDatabaseSchema}=await import('../src/lib/setup-schema');await ensureDatabaseSchema();
    await raw`INSERT INTO users (id,oidc_issuer,oidc_sub,display_name) VALUES ('usr_plugin','https://idp.test','plugin','Plugin test'),('usr_other','https://idp.test','other','Other test')`;
    const {createWebSession}=await import('../src/lib/web-session');
    browser=await createWebSession('usr_plugin');other=await createWebSession('usr_other');
    instances=await import('../src/app/api/v1/plugin-instances/route');checkin=await import('../src/app/api/v1/plugin/check-in/route');sync=await import('../src/app/api/v1/plugin/sync/route');handoff=await import('../src/app/api/v1/plugin/handoff/route');
    bindRequest=await import('../src/app/api/v1/plugin/bind/request/route');bindStatus=await import('../src/app/api/v1/plugin/bind/status/route');bindApprove=await import('../src/app/api/v1/plugin/bind/approve/route');bindPoll=await import('../src/app/api/v1/plugin/bind/poll/route');
    deviceAuthorization=await import('../src/app/oauth/device_authorization/route');oauthToken=await import('../src/app/oauth/token/route');
  },30000);
  afterAll(async()=>{await raw?.end();});
  it('enrollment requires browser and CSRF; credential is hashed and owner isolated',async()=>{
    const body={label:'Fixture',device_id:'fixture',config};
    expect((await instances.POST(req(body))).status).toBe(401);
    expect((await instances.POST(req(body,{...browser,csrfValue:'wrong'}))).status).toBe(403);
    expect((await instances.POST(req(body,browser))).status).toBe(400);
    const data=await pair('fixture');token=data.token;instanceId=data.id;
    const [row]=await raw`SELECT token_hash, desired_config FROM plugin_instances WHERE id=${instanceId}`;expect(row.token_hash).not.toContain(token);expect(row.token_hash).toHaveLength(64);expect(row.desired_config).toEqual(unknownConfig);
    const list=await (await instances.GET(req(undefined,other,'GET'))).json();expect(list.instances).toHaveLength(0);
    expect((await instances.PATCH(req({id:instanceId,revision:1,config},other,'PATCH'))).status).toBe(409);
    expect((await instances.GET(req(undefined,token,'GET'))).status).toBe(401);
  });
  it('bind link requires approval and authorizes only the originating device secret', async()=>{
    const metadata={device_id:'bind-device',label:'Bind fixture',plugin_version:'0.4.1',platform:'linux',capabilities:['settings.pull.v1'],suggested_config:legacyConfig,credential_hash:createHash('sha256').update('pcpi_'+'c'.repeat(64)).digest('hex')};
    const started=await bindRequest.POST(req(metadata));expect(started.status).toBe(201);const pending=await started.json();
    expect(pending.approval_url).not.toContain('pcpi_');
    const status=await bindStatus.POST(req({bind_id:pending.bind_id,bind_code:pending.bind_code},browser));expect(status.status).toBe(200);expect((await status.json()).suggested_config).toEqual(unknownConfig);
    expect((await bindApprove.POST(req({bind_id:pending.bind_id,bind_code:pending.bind_code,config},undefined))).status).toBe(401);
    expect((await bindApprove.POST(req({bind_id:pending.bind_id,bind_code:pending.bind_code,config},{...browser,csrfValue:'wrong'}))).status).toBe(403);
    expect((await bindPoll.POST(req({bind_id:pending.bind_id,poll_code:pending.bind_code.slice(5)}))).status).toBe(410);
    expect((await bindPoll.POST(req({bind_id:pending.bind_id,poll_code:pending.poll_code}))).status).toBe(202);
    expect((await checkin.POST(req({},'pcpi_'+'c'.repeat(64)))).status).toBe(401);
    expect((await bindApprove.POST(req({bind_id:pending.bind_id,bind_code:pending.bind_code,config:legacyConfig},browser))).status).toBe(200);
    expect((await raw`SELECT desired_config FROM plugin_instances WHERE device_id='bind-device'`)[0].desired_config).toEqual(unknownConfig);
    const first=await bindPoll.POST(req({bind_id:pending.bind_id,poll_code:pending.poll_code}));expect(first.status).toBe(200);const delivered=await first.json();expect(delivered.token).toBeUndefined();
    expect((await bindPoll.POST(req({bind_id:pending.bind_id,poll_code:pending.poll_code}))).status).toBe(409);
    expect((await bindApprove.POST(req({bind_id:pending.bind_id,bind_code:pending.bind_code,config},other))).status).toBe(409);
    expect((await checkin.POST(req({protocol:1,plugin_version:'0.4.0',agent_version:'fixture',platform:'linux',capabilities:[],applied_revision:0,config_state:'pending',effective_model:null,diagnostics:[]},'pcpi_'+'c'.repeat(64)))).status).toBe(200);
  });
  it('expired and incorrect browser links cannot enroll a device',async()=>{
    const started=await bindRequest.POST(req({device_id:'expired',label:'Expired',plugin_version:'0.4.1',platform:'linux',capabilities:[],credential_hash:'d'.repeat(64)}));
    const pending=await started.json();
    expect((await bindApprove.POST(req({bind_id:pending.bind_id,bind_code:'pcpb_'+'e'.repeat(64),config},browser))).status).toBe(409);
    await raw`UPDATE plugin_bind_requests SET expires_at=now()-interval '1 minute' WHERE id=${pending.bind_id}`;
    expect((await bindApprove.POST(req({bind_id:pending.bind_id,bind_code:pending.bind_code,config},browser))).status).toBe(409);
    expect((await bindPoll.POST(req({bind_id:pending.bind_id,poll_code:pending.poll_code}))).status).toBe(410);
  });
  it('check-in accepts only instance reports and settings edits compare revisions',async()=>{
    const report={protocol:1,plugin_version:'0.4.0',agent_version:'fixture',platform:'linux',capabilities:[],applied_revision:0,config_state:'pending',effective_model:null,diagnostics:[]};
    expect((await checkin.POST(req(report,browser))).status).toBe(401);
    expect((await checkin.POST(req({...report,config},token))).status).toBe(400);
    await raw`UPDATE plugin_instances SET desired_config=${raw.json(legacyConfig)} WHERE id=${instanceId}`;
    const checked=await checkin.POST(req(report,token));expect(checked.status).toBe(200);expect((await checked.json()).config).toEqual(unknownConfig);
    const listed=await (await instances.GET(req(undefined,browser,'GET'))).json();expect(listed.instances.find((row:{id:string})=>row.id===instanceId).desired_config).toEqual(unknownConfig);
    expect((await instances.PATCH(req({id:instanceId,revision:1,config:legacyConfig},browser,'PATCH'))).status).toBe(200);
    expect((await raw`SELECT desired_config FROM plugin_instances WHERE id=${instanceId}`)[0].desired_config).toEqual(unknownConfig);
    expect((await instances.PATCH(req({id:instanceId,revision:1,config:legacyConfig},browser,'PATCH'))).status).toBe(409);
  });
  it('sync is idempotent, owner-bound and cannot hand off incomplete or edited records',async()=>{
    const body={native_id:native,title:'Verify transcript replay',fingerprint,messages:[{external_id:'turn-one',role:'user',content:'hello',provider:'codex'}]};
    const [first,second]=await Promise.all([sync.POST(req(body,token)),sync.POST(req(body,token))]);expect(first.status).toBe(200);expect(second.status).toBe(200);
    const key=`fixture:codex:${native}`;
    const [owned]=await raw`SELECT id FROM sessions WHERE external_key=${key}`;
    const {POST:authorize}=await import('../src/app/api/v1/connections/authorize/route');
    expect((await authorize(req({instance_id:instanceId,session_id:owned.id,purpose:'resume'},browser))).status).toBe(200);
    expect((await handoff.POST(req({source_key:key},token))).status).toBe(409);
    expect((await sync.POST(req({...body,messages:[],expected_ids:['missing'],expected_hash:'a'.repeat(64)},token))).status).toBe(409);
    const confirmed=await sync.POST(req({...body,messages:[],expected_ids:['turn-one'],expected_hash:createHash('sha256').update(JSON.stringify([['turn-one','user','hello']])).digest('hex')},token));expect(confirmed.status).toBe(200);
    const result=await confirmed.json();expect(result.sync.state).toBe('synced');
    expect(Number((await raw`SELECT count(*) AS n FROM messages WHERE session_id=${result.session_id}`)[0].n)).toBe(1);
    const collision = await sync.POST(req({...body,messages:[{...body.messages[0],content:'different bytes'}]},token));
    expect(collision.status).toBe(409);
    expect((await handoff.POST(req({source_key:key},token))).status).toBe(409);
    expect((await sync.POST(req({...body,messages:[],expected_ids:['turn-one'],expected_hash:createHash('sha256').update(JSON.stringify([['turn-one','user','hello']])).digest('hex')},token))).status).toBe(200);
    const snapshot=await handoff.POST(req({source_key:key},token));expect(snapshot.status).toBe(200);expect((await snapshot.json()).transcript).toContain('hello');
    await raw`UPDATE messages SET content='human edit' WHERE session_id=${result.session_id}`;
    expect((await handoff.POST(req({source_key:key},token))).status).toBe(409);
    await raw`UPDATE sessions SET owner_user_id='usr_other' WHERE id=${result.session_id}`;
    expect((await sync.POST(req(body,token))).status).toBe(403);
    expect((await handoff.POST(req({source_key:key},token))).status).toBe(404);
  });
  it('migration clears legacy model policy without changing identity, sync settings or credentials',async()=>{
    const legacy={...legacyConfig,sync_enabled:false,poll_seconds:90};
    await raw`UPDATE plugin_instances SET desired_config=${raw.json(legacy)} WHERE id=${instanceId}`;
    await raw`UPDATE plugin_bind_requests SET desired_config=${raw.json(legacy)} WHERE device_id='bind-device'`;
    const [before]=await raw`SELECT * FROM plugin_instances WHERE id=${instanceId}`;
    const {readFileSync}=await import('node:fs');const migration=readFileSync('drizzle/029_plugin_unknown_model.sql','utf8');
    for(let i=0;i<2;i++)await raw.unsafe(migration);
    const [after]=await raw`SELECT * FROM plugin_instances WHERE id=${instanceId}`;
    expect(after).toEqual({...before,desired_config:{...legacy,model:null,reasoning_effort:null}});
    expect((await raw`SELECT desired_config FROM plugin_bind_requests WHERE device_id='bind-device'`)[0].desired_config).toEqual({...legacy,model:null,reasoning_effort:null});
    // Both deploy and runtime bootstrap preserve the normalized rows on repeat.
    execFileSync('node',['scripts/deploy-init.js'],{env:{...process.env,PCP_ADMIN_TOKEN:'x'.repeat(40)},stdio:'pipe'});
    expect((await raw`SELECT * FROM plugin_instances WHERE id=${instanceId}`)[0]).toEqual(after);
  });
  it('sorts by latest confirmed sync, then contact, creation and ID, with never-synced devices last',async()=>{
    const ids:string[]=[];
    for(const device of ['recent','older','unseen','tie','synced','oldsync','synctwin']) {
      ids.push((await pair(device)).id);
    }
    await raw`UPDATE plugin_instances SET last_seen_at='2026-12-04T12:00:00Z',created_at='2026-12-01T12:00:00Z' WHERE id=${ids[0]}`;
    await raw`UPDATE plugin_instances SET last_seen_at='2026-12-03T12:00:00Z',created_at='2026-12-02T12:00:00Z' WHERE id=${ids[1]}`;
    await raw`UPDATE plugin_instances SET last_seen_at=null,created_at='2026-12-04T12:00:00Z' WHERE id=${ids[2]}`;
    await raw`UPDATE plugin_instances SET last_seen_at='2026-12-04T12:00:00Z',created_at='2026-12-02T12:00:00Z' WHERE id=${ids[3]}`;
    await raw`UPDATE plugin_instances SET last_confirmed_sync_at='2026-12-03T12:00:00Z',last_seen_at='2026-12-03T12:00:00Z',
      created_at='2026-12-01T12:00:00Z' WHERE id IN (${ids[4]},${ids[6]})`;
    await raw`UPDATE plugin_instances SET last_confirmed_sync_at='2026-12-01T12:00:00Z',last_seen_at='2026-12-10T12:00:00Z' WHERE id=${ids[5]}`;
    const list=await (await instances.GET(req(undefined,browser,'GET'))).json();
    expect(list.instances.map((row:{id:string})=>row.id).filter((id:string)=>ids.includes(id)))
      .toEqual([...[ids[4],ids[6]].sort().reverse(),ids[5],ids[3],ids[0],ids[1],ids[2]]);
    const otherList=await (await instances.GET(req(undefined,other,'GET'))).json();
    expect(otherList.instances.some((row:{id:string})=>ids.includes(row.id))).toBe(false);
  });
  it('renames only an owned display label without changing device identity, reports, sync, credentials or grants', async () => {
    const {id,token} = await pair('rename');
    const patch = (body: object, who: typeof browser | string = browser) =>
      instances.PATCH(req({ id, revision: 1, ...body }, who, 'PATCH'));
    const rename = {label: '  Office Raspberry Pi  '};
    expect((await patch(rename, token)).status).toBe(401);
    expect((await patch(rename, {...browser, csrfValue: 'wrong'})).status).toBe(403);
    expect((await patch(rename, other)).status).toBe(409);
    for (const bad of [
      {}, {label: ''}, {label: '   '}, {label: 'x'.repeat(81)}, {label: 'unsafe\nname'}, {label: 'a\u202eb'},
      {label: false}, {...rename, config}, {...rename, revoke:true}, {...rename, device_id:'new'},
      {...rename, instance_id:'new'}, {...rename, session_id:'other'}, {...rename, owner_user_id:'usr_other'},
    ]) expect((await patch(bad)).status).toBe(400);
    const native_id = crypto.randomUUID();
    const response = await sync.POST(req({native_id,title:'Verify an upload before renaming',fingerprint,
      messages:[{external_id:'one',role:'user',content:'hello',provider:'codex'}]},token));
    expect(response.status).toBe(200);
    const [before] = await raw`SELECT * FROM plugin_instances WHERE id=${id}`;
    const bindings = await raw`SELECT * FROM connection_sessions WHERE instance_id=${id}`;
    expect(bindings).toHaveLength(1);
    expect(await (await patch(rename)).json()).toEqual({ok:true,revision:2});
    expect((await patch({label:'Stale'})).status).toBe(409);
    expect((await patch({revoke:true})).status).toBe(409);
    const [after] = await raw`SELECT * FROM plugin_instances WHERE id=${id}`;
    expect(after).toEqual({...before,label:'Office Raspberry Pi',revision:2,updated_at:after.updated_at});
    expect(await raw`SELECT * FROM connection_sessions WHERE instance_id=${id}`).toEqual(bindings);
    const changes = await raw`SELECT details_json FROM events WHERE action='plugin.renamed' AND details_json->>'instance_id'=${id}`;
    expect(changes).toHaveLength(1);
    expect(changes[0].details_json).toEqual({instance_id:id,revision:2,by:'usr_plugin'});
    expect((await patch({revoke:true,revision:2})).status).toBe(200);
    expect((await patch({label:'Revoked',revision:3})).status).toBe(409);
  });
  it('manual purposes enforce owner, resource and operation scope with explicit expiry',async()=>{
    const {POST:authorize}=await import('../src/app/api/v1/connections/authorize/route');
    const {GET:transcript}=await import('../src/app/r/[sessionId]/transcript/route');
    await raw`INSERT INTO sessions(id,title,owner_user_id,class,external_key) VALUES ('ses_scope_a','A','usr_plugin','trusted','scope:a'),('ses_scope_b','B','usr_plugin','trusted','scope:b')`;
    const mint=async(purpose:string,session='ses_scope_a',expires='24h')=>instances.POST(req({label:'Fallback',device_id:'fallback',config,client_type:'manual',purpose,session_id:session,expires_in:expires},browser));
    expect((await mint('resume')).status).toBe(400);
    expect((await instances.POST(req({label:'Missing scope',device_id:'fallback',config,client_type:'manual'},browser))).status).toBe(400);
    const upload=await (await mint('upload')).json(),resume=await (await mint('resume','ses_scope_a','1h')).json();
    const body={session_id:'ses_scope_a',fingerprint,messages:[{external_id:'manual-one',role:'user',content:'one'}]};
    expect((await sync.POST(req(body,upload.token))).status).toBe(200);
    expect((await sync.POST(req({...body,session_id:'ses_scope_b'},upload.token))).status).toBe(403);
    expect((await sync.POST(req(body,resume.token))).status).toBe(403);
    expect((await transcript(req(undefined,resume.token,'GET'),{params:{sessionId:'ses_scope_a'}})).status).toBe(200);
    expect((await transcript(req(undefined,resume.token,'GET'),{params:{sessionId:'ses_scope_b'}})).status).toBe(403);
    expect((await transcript(req(undefined,upload.token,'GET'),{params:{sessionId:'ses_scope_a'}})).status).toBe(403);
    expect((await authorize(req({instance_id:upload.id,session_id:'ses_scope_b',purpose:'resume'},browser))).status).toBe(403);
    const manager=await import('../src/app/api/v1/manager/sessions/[id]/tokens/route');
    expect((await manager.POST(req({},upload.token),{params:{id:'ses_scope_a'}})).status).toBe(401);
    await raw`UPDATE sessions SET owner_user_id='usr_other' WHERE id='ses_scope_a'`;
    expect((await sync.POST(req(body,upload.token))).status).toBe(403);
    expect((await transcript(req(undefined,resume.token,'GET'),{params:{sessionId:'ses_scope_a'}})).status).toBe(403);
    expect((await mint('upload')).status).toBe(403);
    await raw`UPDATE plugin_instances SET credential_expires_at=now()-interval '1 second' WHERE id=${upload.id}`;
    expect((await checkin.POST(req({},upload.token))).status).toBe(401);
  });
  it('keeps a mixed legacy Codex prompt intact when a clean replay would duplicate it',async()=>{
    const writer=await pair('projection-upgrade');
    const sample={external_id:'old-id',role:'user',provider:'codex',provider_timestamp:'2026-01-01T00:00:00.000Z',
      content:'Keep my request\n<pcp_context>historical block</pcp_context>\nAnd this line'};
    const body={native_id:crypto.randomUUID(),title:'Import a historical conversation',fingerprint,messages:[sample]};
    const original=await sync.POST(req(body,writer.token));
    expect(original.status).toBe(200);
    const {session_id}=await original.json();
    const clean={...sample,external_id:'new-id',content:'Keep my request\nAnd this line'};
    const replay=(m:typeof sample)=>sync.POST(req({...body,messages:[m]},writer.token));
    const collision=await replay(clean);
    expect(collision.status).toBe(409);
    expect((await collision.json()).code).toBe('MESSAGE_ID_CONTENT_CONFLICT');
    expect(await raw`SELECT content FROM messages WHERE session_id=${session_id}`).toMatchObject([{content:sample.content}]);
    expect((await replay({...clean,provider_timestamp:'2026-01-01T00:00:01.000Z'})).status).toBe(200);
    expect((await replay(sample)).status).toBe(200);
  });
  it('protects the original upload binding from temporary grants for the same or a different UUID',async()=>{
    const {POST:authorize}=await import('../src/app/api/v1/connections/authorize/route');
    const source=await pair('permanent-source');
    const native=crypto.randomUUID();
    const body={native_id:native,title:'Protect the original recording',fingerprint,
      messages:[{external_id:'protected-turn',role:'user',content:'original message'}]};
    const first=await sync.POST(req(body,source.token));
    expect(first.status).toBe(200);
    const {session_id}=await first.json();
    const binding=()=>raw`SELECT local_key,expires_at,created_at::text FROM connection_sessions
      WHERE instance_id=${source.id} AND session_id=${session_id} AND purpose='upload'`;
    const original=await binding();
    expect(original).toMatchObject([{local_key:`permanent-source:codex:${native}`,expires_at:null}]);
    for (const native_id of [native,crypto.randomUUID()]) {
      const result=await authorize(req({instance_id:source.id,session_id,purpose:'upload',native_id},browser));
      expect(result.status).toBe(409);
      expect((await result.json()).code).toBe('PERMANENT_UPLOAD_BINDING_PROTECTED');
    }
    expect(await binding()).toEqual(original);
    expect(await raw`SELECT id FROM events WHERE session_id=${session_id} AND action='connection.session_authorized'`).toHaveLength(0);
    expect((await sync.POST(req(body,source.token))).status).toBe(200);
  });
  it('destination authorization cannot transfer recording identity and disconnect revokes grants',async()=>{
    const native=crypto.randomUUID();
    const {POST:authorize}=await import('../src/app/api/v1/connections/authorize/route');
    const source=await pair('source');
    const destination=await pair('destination');
    const body={native_id:native,title:'Check canonical identity',fingerprint,messages:[{external_id:'canonical-one',role:'user',content:'canonical content'}]};
    const first=await (await sync.POST(req(body,source.token))).json();
    const verified={...body,messages:[],expected_ids:['canonical-one'],expected_hash:createHash('sha256').update(JSON.stringify([['canonical-one','user','canonical content']])).digest('hex')};
    expect((await sync.POST(req(verified,source.token))).status).toBe(200);
    expect((await handoff.POST(req({session_id:first.session_id},destination.token))).status).toBe(200);
    expect((await authorize(req({instance_id:destination.id,session_id:first.session_id,purpose:'resume'},other))).status).toBe(403);
    expect((await authorize(req({instance_id:destination.id,session_id:first.session_id,purpose:'resume'},browser))).status).toBe(200);
    expect((await handoff.POST(req({session_id:first.session_id},destination.token))).status).toBe(200);
    expect((await authorize(req({instance_id:destination.id,session_id:first.session_id,purpose:'upload',native_id:native},browser))).status).toBe(200);
    expect((await sync.POST(req(body,destination.token))).status).toBe(403);
    expect((await sync.POST(req(verified,destination.token))).status).toBe(403);
    expect(Number((await raw`SELECT count(*) AS n FROM messages WHERE session_id=${first.session_id}`)[0].n)).toBe(1);
    expect((await raw`SELECT external_key FROM sessions WHERE id=${first.session_id}`)[0].external_key).toBe(`source:codex:${native}`);
    const {POST:presence}=await import('../src/app/api/v1/plugin/presence/route');
    expect((await presence(req({native_id:native,completions:['continued']},destination.token))).status).toBe(200);
    await raw`UPDATE connection_sessions SET expires_at=now()-interval '1 second' WHERE instance_id=${destination.id} AND purpose='upload'`;
    expect((await presence(req({native_id:native,completions:['expired']},destination.token))).status).toBe(404);
    expect((await authorize(req({instance_id:destination.id,session_id:first.session_id,purpose:'upload',native_id:native},browser))).status).toBe(200);
    expect((await presence(req({native_id:native,completions:['renewed']},destination.token))).status).toBe(200);
    await raw`UPDATE connection_sessions SET expires_at=now()-interval '1 second' WHERE instance_id IN (${destination.id},${source.id})`;
    expect((await sync.POST(req(body,source.token))).status).toBe(403);
    expect((await sync.POST(req(body,destination.token))).status).toBe(403);
    expect((await handoff.POST(req({session_id:first.session_id},destination.token))).status).toBe(200);
    expect((await instances.PATCH(req({id:destination.id,revision:1,revoke:true},browser,'PATCH'))).status).toBe(200);
    expect((await checkin.POST(req({},destination.token))).status).toBe(401);
    expect((await handoff.POST(req({session_id:first.session_id},destination.token))).status).toBe(401);
  });
  it('retries a historical leased child in place with selected preview and read-only task context',async()=>{
    const {POST:start}=await import('../src/app/api/v1/plugin/lifecycle/route');
    const {POST:grant}=await import('../src/app/api/v1/plugin/context-grants/route');
    const {GET:manifest}=await import('../src/app/api/v1/agent/context/route');
    const {GET:detail}=await import('../src/app/api/v1/sessions/[id]/route');
    const device=await pair('windows');
    await raw`UPDATE plugin_instances SET report='{"platform":"win32"}' WHERE id=${device.id}`;
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES('tsk_parent','Parent work','usr_plugin')`;
    await raw`INSERT INTO sessions(id,title,task_id,owner_user_id) VALUES('ses_original','Original','tsk_parent','usr_plugin'),('ses_hidden','Unselected','tsk_parent','usr_plugin')`;
    await raw`INSERT INTO messages(id,session_id,role,content,ordinal,observed_at) VALUES('msg_original','ses_original','user','First',1,now())`;
    const run={native_id:crypto.randomUUID(),run_id:crypto.randomUUID()};
    const key=`windows:codex:${run.native_id}`;
    await raw`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES('tsk_old','Continue Parent work','usr_plugin','tsk_parent')`;
    await raw`INSERT INTO sessions(id,title,task_id,owner_user_id,device_id,agent_name,external_key)
      VALUES('ses_old','Continue Parent work','tsk_old','usr_plugin','windows','codex',${key})`;
    await raw`INSERT INTO connection_sessions(instance_id,session_id,purpose,local_key) VALUES(${device.id},'ses_old','upload',${key})`;
    await raw`INSERT INTO session_continuations(destination_id,source_id,parent_id,owner_user_id,platform)
      VALUES('ses_old','ses_original','tsk_parent','usr_plugin','win32')`;
    const launch={...run,action:'start',resume_from:'ses_original',expected_parent:'tsk_parent'};
    const post=(data=launch)=>start(req(data,device.token));
    expect((await post({...launch,expected_parent:'tsk_wrong'})).status).toBe(409);
    const [one,two]=await Promise.all([post(),post()]);
    expect(one.status).toBe(200);
    const child=await one.json();expect((await two.json()).session_id).toBe(child.session_id);
    expect(child.title).toBe('Continue Parent work');
    expect((await raw`SELECT parent_id FROM tasks WHERE id=${child.task_id}`)[0].parent_id).toBe('tsk_parent');
    expect((await post({...launch,resume_from:'ses_hidden'})).status).toBe(409);
    expect((await (await post({...launch,run_id:crypto.randomUUID()})).json()).code).toBe('SESSION_LOCKED');
    expect(await raw`SELECT * FROM connection_sessions WHERE instance_id=${device.id} AND session_id='ses_original'`).toHaveLength(0);
    const token=(await (await grant(req(run,device.token))).json()).access_token;
    const read=()=>manifest(req(undefined,token,'GET'));
    const before=await (await read()).json();
    expect(before.sources.map((s:{id:string})=>s.id)).toEqual([child.session_id,'ses_hidden','ses_original'].sort());
    expect(before.continuation.source_id).toBe('ses_original');
    expect(before.continuation.recent[0].content).toBe('First');
    const ui=req(undefined,browser,'GET');ui.nextUrl.searchParams.set('resume','1');
    const info=await (await detail(ui,{params:{id:'ses_original'}})).json();
    expect(info.resume).toMatchObject({parent:{id:'tsk_parent'},last:{platform:'win32',destination_id:child.session_id},revision:before.continuation.revision});
    await raw`UPDATE messages SET content='Updated' WHERE id='msg_original'`;
    const after=await (await read()).json();
    expect(after.continuation.recent[0].content).toBe('Updated');
    expect(after.continuation.revision).not.toBe(before.continuation.revision);
    await raw`INSERT INTO task_context_policies(task_id,owner_user_id,enabled) VALUES('tsk_parent','usr_plugin',false)`;
    expect((await read()).status).toBe(403);
    const restricted=await (await grant(req(run,device.token))).json();
    const sourceOnly=()=>manifest(req(undefined,restricted.access_token,'GET'));
    expect((await (await sourceOnly()).json()).sources.map((s:{id:string})=>s.id)).toEqual(['ses_original']);
    await raw`UPDATE sessions SET archived=true WHERE id='ses_original'`;
    expect((await sourceOnly()).ok).toBe(false);
    expect((await post({...launch,native_id:crypto.randomUUID()})).status).toBe(404);
    await raw`UPDATE sessions SET archived=false,class='group' WHERE id='ses_original'`;
    expect((await post({...launch,native_id:crypto.randomUUID()})).status).toBe(404);
    await raw`UPDATE sessions SET class='trusted',owner_user_id='usr_other' WHERE id='ses_original'`;
    expect((await post({...launch,native_id:crypto.randomUUID()})).status).toBe(404);
  });
  it('OAuth device flow validates clients, throttles polling, delivers one-use credentials, and handles expiry/revocation',async()=>{
    expect((await deviceAuthorization.POST(form({client_id:'wrong'}))).status).toBe(400);
    expect((await deviceAuthorization.POST(form({client_id:'pcp-sync',scope:'resume'}))).status).toBe(400);
    const started=await deviceAuthorization.POST(form({client_id:'pcp-sync',scope:'upload',label:'OAuth helper'}));
    expect(started.status).toBe(200);
    const pending=await started.json();expect(pending.device_code).toMatch(/^[^.]+\.[a-f0-9]{64}$/);expect(pending.interval).toBe(5);
    const pendingPoll=await oauthToken.POST(form({client_id:'pcp-sync',grant_type:'urn:ietf:params:oauth:grant-type:device_code',device_code:pending.device_code}));
    expect(pendingPoll.status).toBe(400);expect((await pendingPoll.json()).error).toBe('authorization_pending');
    const fastPoll=await oauthToken.POST(form({client_id:'pcp-sync',grant_type:'urn:ietf:params:oauth:grant-type:device_code',device_code:pending.device_code}));
    expect(fastPoll.status).toBe(400);expect((await fastPoll.json()).error).toBe('slow_down');
    const bindId=String(pending.device_code).split('.')[0];
    await raw`UPDATE plugin_bind_requests SET next_poll_at=null WHERE id=${bindId}`;
    expect((await bindApprove.POST(req({bind_id:bindId,bind_code:pending.user_code,config},browser))).status).toBe(200);
    await raw`UPDATE plugin_bind_requests SET next_poll_at=null WHERE id=${bindId}`;
    const delivered=await oauthToken.POST(form({client_id:'pcp-sync',grant_type:'urn:ietf:params:oauth:grant-type:device_code',device_code:pending.device_code}));
    expect(delivered.status).toBe(200);const credential=await delivered.json();expect(credential.access_token).toMatch(/^pcpi_[a-f0-9]{64}$/);expect(credential.scope).toBe('upload');
    const [oauthInstance]=await raw`SELECT instance_id FROM plugin_bind_requests WHERE id=${bindId}`;
    await raw`UPDATE plugin_instances SET revoked=true WHERE id=${oauthInstance.instance_id}`;
    expect((await checkin.POST(req({},credential.access_token))).status).toBe(401);
    expect((await oauthToken.POST(form({client_id:'pcp-sync',grant_type:'urn:ietf:params:oauth:grant-type:device_code',device_code:pending.device_code}))).status).toBe(400);
    const expired=await deviceAuthorization.POST(form({client_id:'pcp-sync'}));const expiredBody=await expired.json();
    await raw`UPDATE plugin_bind_requests SET expires_at=now()-interval '1 second' WHERE id=${String(expiredBody.device_code).split('.')[0]}`;
    expect((await oauthToken.POST(form({client_id:'pcp-sync',grant_type:'urn:ietf:params:oauth:grant-type:device_code',device_code:expiredBody.device_code}))).status).toBe(400);
    expect((await oauthToken.POST(form({client_id:'pcp-sync',grant_type:'urn:ietf:params:oauth:grant-type:device_code',device_code:'bad'}))).status).toBe(400);
  });
  it('OAuth claims are atomic and reject wrong clients, secrets, expired and disconnected instances', async()=>{
    const exchange = (device_code:string, client_id='pcp-sync') => oauthToken.POST(form({client_id,grant_type:'urn:ietf:params:oauth:grant-type:device_code',device_code}));
    async function approved() {
      const pending=await (await deviceAuthorization.POST(form({client_id:'pcp-sync'}))).json();
      const id=pending.device_code.split('.')[0];
      const response=await bindApprove.POST(req({bind_id:id,bind_code:pending.user_code,config},browser));
      expect(response.status).toBe(200);
      return {...pending,id,instance:(await response.json()).instance_id};
    }
    const pending=await approved();
    expect((await (await exchange(pending.device_code,'other-client')).json()).error).toBe('invalid_client');
    expect((await (await exchange(pending.id+'.'+'0'.repeat(64))).json()).error).toBe('invalid_grant');
    expect((await bindPoll.POST(req({bind_id:pending.id,poll_code:pending.device_code.split('.')[1]}))).status).toBe(410);
    const results=await Promise.all([exchange(pending.device_code),exchange(pending.device_code)]);
    expect(results.map(r=>r.status).sort()).toEqual([200,400]);
    expect((await raw`SELECT pending_credential FROM plugin_bind_requests WHERE id=${pending.id}`)[0].pending_credential).toBeNull();
    for (const condition of ['revoked','expired']) {
      const device=await approved();
      if(condition==='revoked')await raw`UPDATE plugin_instances SET revoked=true WHERE id=${device.instance}`;
      else await raw`UPDATE plugin_instances SET credential_expires_at=now()-interval '1 second' WHERE id=${device.instance}`;
      expect((await (await exchange(device.device_code)).json()).error).toBe('access_denied');
    }
    const expired=await approved();
    await raw`UPDATE plugin_bind_requests SET expires_at=now()-interval '1 second' WHERE id=${expired.id}`;
    expect((await (await exchange(expired.device_code)).json()).error).toBe('expired_token');
  });
  it('rotation rejects old secrets and cannot revive revoked, expired or manual credentials',async()=>{
    const {POST:rotate}=await import('../src/app/api/v1/plugin/rotate/route');
    const old='pcpi_'+'c'.repeat(64),next='pcpi_'+'f'.repeat(64),hash=createHash('sha256').update(next).digest('hex');
    const changed=await rotate(req({credential_hash:hash},old));expect(changed.status).toBe(200);
    expect((await checkin.POST(req({},old))).status).toBe(401);
    expect((await checkin.POST(req({},next))).status).toBe(400);
    const manual=await (await instances.POST(req({label:'Manual',device_id:'manual',config,purpose:'upload',session_id:'ses_scope_b',expires_in:'1h'},browser))).json();
    expect((await rotate(req({credential_hash:'a'.repeat(64)},manual.token))).status).toBe(403);
    await raw`UPDATE plugin_instances SET revoked=true WHERE token_hash=${hash}`;
    expect((await rotate(req({credential_hash:'a'.repeat(64)},next))).status).toBe(401);
  });
  it('links nested agent sessions and dedicated tasks out of order without granting access',async()=>{
    const {POST:start}=await import('../src/app/api/v1/plugin/lifecycle/route');
    const {GET:list}=await import('../src/app/api/v1/sessions/route');
    const device=await pair('spawn-tree');
    const nodes=Array.from({length:5},(_,i)=>({native_id:crypto.randomUUID(),run_id:crypto.randomUUID(),title:`Explore branch ${i}`,action:'start'}));
    const launch=(child:number,parent?:number,secret=device.token)=>start(req({...nodes[child],parent_native_id:parent===undefined?undefined:nodes[parent].native_id},secret));
    const ids:string[]=[],tasks:string[]=[];
    const parents=async()=>{
      const result=await (await list(req(undefined,browser,'GET'))).json();
      return Object.fromEntries(result.sessions.map((s:{id:string;parent_session_id:string|null})=>[s.id,s.parent_session_id]));
    };
    for(const i of [3,2,1,0,4]){
      const response=await launch(i,i===0?undefined:i===4?1:i-1);
      expect(response.status).toBe(200);
      const row=await response.json();ids[i]=row.session_id;
      tasks[i]=row.task_id;
      if(i===3)expect((await parents())[ids[3]]).toBeNull();
    }
    expect(new Set(ids).size).toBe(5);
    expect(new Set(tasks).size).toBe(5);
    const placement=await raw`SELECT id,parent_id FROM tasks WHERE id IN ${raw(tasks)}`;
    expect(tasks.map(id=>placement.find(t=>t.id===id)?.parent_id)).toEqual([null,tasks[0],tasks[1],tasks[2],tasks[1]]);
    expect((await (await launch(3,2)).json()).session_id).toBe(ids[3]);
    expect((await launch(0,0)).status).toBe(400);
    expect((await (await launch(0,3)).json()).code).toBe('SESSION_PARENT_CYCLE');
    expect((await (await launch(3,0)).json()).code).toBe('SESSION_PARENT_CONFLICT');
    const tree=await parents();
    expect(ids.map(id=>tree[id])).toEqual([null,ids[0],ids[1],ids[2],ids[1]]);
    const second=await pair('other-spawn-tree');
    expect((await launch(3,2,second.token)).status).toBe(409);
    const isolated=await (await start(req({...nodes[3],native_id:crypto.randomUUID(),parent_native_id:nodes[2].native_id},second.token))).json();
    expect((await parents())[isolated.session_id]).toBeNull();
    await raw`UPDATE sessions SET class='group' WHERE id=${ids[1]}`;
    const visible=await parents();
    expect(visible[ids[1]]).toBeUndefined();
    expect(visible[ids[2]]).toBeNull();
    expect(visible[ids[3]]).toBe(ids[2]);
  });
  it('revoked credentials cannot check in or sync',async()=>{
    expect((await instances.PATCH(req({id:instanceId,revision:2,revoke:true},browser,'PATCH'))).status).toBe(200);
    expect((await checkin.POST(req({},token))).status).toBe(401);
    expect((await sync.POST(req({},token))).status).toBe(401);
  });
});
