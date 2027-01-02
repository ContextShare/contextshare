import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { beforeAll, expect, it, vi } from 'vitest';
import { fixtureHash as hash, postgresSuite, seedMemberAndAdmin, type TestSql } from './isolated-postgres';
import { expectConcurrentStatuses, expectJson, expectJsonExcludes, jsonRequest, loginPair, request, type Login } from './route-request';
import type { WebPlugins } from '../src/lib/web-plugins-contract';

const base = '/api/v1/web-plugins';
const provider = 'chatgpt';
const secret = () => randomBytes(32).toString('hex');
const json = (response: Promise<Response> | Response, status=200) => expectJson(response,status,'private, no-store');
type Pair = {pair_id:string; device_code:string; user_code:string; verification_uri:string; token:string};

postgresSuite('web_pairing','Browser import authorization (isolated PostgreSQL)', fixture => {
  let sql: TestSql, owner: Login, other: Login, recovery: Login;
  const admin = secret();
  let web: typeof import('../src/lib/web-session');
  let begin: typeof import('../src/app/api/v1/web-plugins/pair/route').POST;
  let poll: typeof import('../src/app/api/v1/web-plugins/poll/route').POST;
  let confirm: typeof import('../src/app/api/v1/web-plugins/confirm/route').POST;
  let disconnect: typeof import('../src/app/api/v1/web-plugins/disconnect/route').POST;
  let registry: typeof import('../src/app/api/v1/web-plugins/route').GET;
  let manage: typeof import('../src/app/api/v1/chatgpt-import/route');
  let upload: typeof import('../src/app/api/v1/agent/chatgpt/route').POST;

  beforeAll(async()=>{
    sql=await fixture.migrate({PCP_OIDC_USE_ENV:'1',PCP_BREAK_GLASS_ADMIN_LOGIN:'1',PCP_ADMIN_TOKEN:admin,PCP_APP_URL:'https://pcp.test'});
    await seedMemberAndAdmin(sql,'owner','other');
    web=await import('../src/lib/web-session');
    [owner,other]=await loginPair(web.createWebSession,'owner','other');
    recovery=await web.createWebSession('owner',new Date(),{method:'recovery'});
    begin=(await import('../src/app/api/v1/web-plugins/pair/route')).POST;
    poll=(await import('../src/app/api/v1/web-plugins/poll/route')).POST;
    confirm=(await import('../src/app/api/v1/web-plugins/confirm/route')).POST;
    disconnect=(await import('../src/app/api/v1/web-plugins/disconnect/route')).POST;
    registry=(await import('../src/app/api/v1/web-plugins/route')).GET;
    manage=await import('../src/app/api/v1/chatgpt-import/route');
    upload=(await import('../src/app/api/v1/agent/chatgpt/route')).POST;
  },30000);

  const post = (path:string, body:object, actor?:Login|string) => jsonRequest(base+'/'+path,'POST',actor,body);
  const start = (token:string) => begin(post('pair',{provider,credential_hash:hash(token)}));
  const claim = ({pair_id,device_code}:Pair) => poll(post('poll',{provider,pair_id,device_code}));
  const approve = ({pair_id,user_code}:Pair, actor:Login|string=owner) => confirm(post('confirm',{provider,pair_id,user_code},actor));
  const list = async (actor:Login|string=owner, status=200):Promise<WebPlugins> => json(registry(jsonRequest(base,'GET',actor)),status);
  const revoke = (token_id:string,actor:Login) => manage.PATCH(jsonRequest('/api/v1/chatgpt-import','PATCH',actor,{token_id,revoke:true}));
  const send = (token:string,payload:object) => upload(jsonRequest('/api/v1/agent/chatgpt','POST',token,payload));
  async function pair(token='pcp_cgpt_'+secret()): Promise<Pair> {
    const response=await json(start(token),201);
    expect(response).toEqual({pair_id:expect.stringMatching(/^[a-f0-9-]{36}$/),device_code:expect.stringMatching(/^[a-f0-9]{64}$/),
      user_code:expect.stringMatching(/^[A-F0-9]{4}(?:-[A-F0-9]{4}){2}$/),interval:5,expires_in:600,
      verification_uri:'/settings/web-plugins?pair_id='+response.pair_id});
    expectJsonExcludes(response,token,hash(token));
    return {...response,token};
  }
  const byHash = (token:string) => sql`SELECT id,owner_id,revoked_at FROM chatgpt_import_tokens WHERE token_hash=${hash(token)}`;

  it('keeps old settings and tokens, requires HTTPS or loopback, and rejects unsupported providers and extra fields',async()=>{
    const issued=await json(manage.POST(jsonRequest('/api/v1/chatgpt-import','POST',owner,{name:'Existing'})),201);
    await sql.unsafe(await readFile('drizzle/076_web_plugin_pairings.sql','utf8'));
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version='076_web_plugin_pairings'
      AND checksum='web_plugin_pairings_v1'`).toHaveLength(1);
    const {token,...metadata}=issued;
    const snapshot=await list();
    expect(snapshot).toEqual({providers:[{id:provider,name:'ChatGPT',scope:'chatgpt:import',tokens:[metadata]}]});
    expectJsonExcludes(snapshot,token,hash(token),'owner_id','session_hash');
    expect((await list(other)).providers[0].tokens).toEqual([]);
    await list(recovery,403);
    await list(admin,403);
    await json(registry(jsonRequest(base,'GET')),401);
    const fields={provider,credential_hash:secret()};
    for (const overrides of [{provider:'unknown'},{provider:'constructor'},{credential_hash:'raw'},{owner:'other'},
      {purpose:'upload'},{desired_config:{}},{credential:'pcp_cgpt_'+secret()}]) {
      await json(begin(post('pair',{...fields,...overrides})),400);
    }
    await json(begin(post('pair?code=bad',fields)),400);
    await json(begin(post('pair',{...fields,extra:'x'.repeat(4096)})),413);
    const plain=(host:string)=>begin(request('http://'+host+base+'/pair',{method:'POST',headers:{host},body:fields}));
    expect((await json(plain('pcp.test'),400)).code).toBe('HTTPS_REQUIRED');
    await json(plain('127.0.0.1:3000'),400);
    vi.stubEnv('PCP_APP_URL','http://127.0.0.1:3000');
    try {
      await json(plain('127.0.0.1:3000'),201);
      await json(plain('pcp.test'),400);
    } finally { vi.stubEnv('PCP_APP_URL','https://pcp.test'); }
    expect((await list()).providers[0].tokens).toEqual([metadata]);
    await json(revoke(metadata.id,owner));
  });

  it('requires the owner code and the separate browser secret, activates once and allows only imports and self-revocation',async()=>{
    const p=await pair();
    const record=await sql`SELECT * FROM web_plugin_pairings WHERE pair_id=${p.pair_id}`;
    expect(record).toHaveLength(1);
    expectJsonExcludes(record,p.token,p.device_code,p.user_code);
    expect(record[0]).toMatchObject({credential_hash:hash(p.token),device_hash:hash(p.device_code),owner_id:null});
    const batch={conversation_id:randomUUID(),messages:[{id:randomUUID(),role:'user',content:'Fixture'}]};
    await json(send(p.token,batch),401);
    await json(start(p.token),409);
    await json(confirm(post('confirm',{pair_id:p.pair_id,provider,user_code:p.user_code})),401);
    await json(approve(p,{...owner,csrfValue:'invalid'}),403);
    await json(approve(p,recovery),403);
    await json(approve(p,admin),403);
    await json(confirm(post('confirm',{provider,pair_id:p.pair_id,user_code:p.user_code,owner_id:'other'},owner)),400);
    await json(claim({...p,device_code:secret()}),404);
    expect(await json(claim(p),202)).toEqual({status:'pending',interval:5});
    expect(await json(claim(p),429)).toMatchObject({code:'SLOW_DOWN',interval:10});
    expect(await json(approve({...p,user_code:p.user_code.toLowerCase()}))).toEqual({ok:true,provider});
    expect((await json(approve(p,other),409)).code).toBe('ALREADY_CONFIRMED');
    expect(await byHash(p.token)).toHaveLength(0);
    await json(send(p.token,batch),401);
    await sql`UPDATE web_plugin_pairings SET next_poll_at=now()-interval '1 second' WHERE pair_id=${p.pair_id}`;
    await json(claim({...p,device_code:secret()}),404);
    const responses=await expectConcurrentStatuses([claim(p),claim(p)],[200,404]);
    const success=await json(responses.find(r=>r.status===200)!);
    expect(success).toEqual({status:'paired',provider,token_id:expect.any(String),expires_at:expect.any(String)});
    expect((await json(claim(p),404)).code).toBe('PAIR_NOT_FOUND');
    await json(approve(p),404);
    expect(await byHash(p.token)).toMatchObject([{id:success.token_id,owner_id:'owner',revoked_at:null}]);
    const metadata=async()=>(await list()).providers[0].tokens.find(t=>t.id===success.token_id)!;
    const created=await metadata();
    expect(created).toMatchObject({name:'ChatGPT browser',status:'active',last_used_at:null,expires_at:success.expires_at});
    expect(Date.parse(created.expires_at)-Date.parse(created.created_at)).toBe(30*86400000);
    expect((await list(other)).providers[0].tokens).toEqual([]);
    await json(revoke(success.token_id,other),404);
    const {authenticatePlugin}=await import('../src/lib/plugin-auth');
    const {authenticateUi}=await import('../src/lib/ui-auth');
    const bearer=jsonRequest(base,'GET',p.token);
    expect(await authenticatePlugin(bearer)).toBeNull();
    expect('error' in await authenticateUi(bearer)).toBe(true);
    await json(send(p.token,{...batch,session_id:'unrelated'}),400);
    expect((await metadata()).last_used_at).toBeNull();
    const receipt=await json(send(p.token,batch));
    expect(receipt).toMatchObject({ok:true,accepted:1});
    expect(await json(send(p.token,batch))).toEqual({...receipt,accepted:0});
    expect((await metadata()).last_used_at).toBeTruthy();
    await json(disconnect(post('disconnect',{provider},owner)),401);
    await json(disconnect(post('disconnect',{provider},'pcpi_'+secret())),401);
    await json(disconnect(post('disconnect',{provider,token_id:randomUUID()},p.token)),400);
    expect(await json(disconnect(post('disconnect',{provider},p.token)))).toEqual({ok:true,id:success.token_id,revoked:true});
    await json(send(p.token,batch),401);
    expect((await metadata()).status).toBe('revoked');
    const audit=await sql`SELECT actor,details_json FROM events WHERE details_json->>'token_id'=${success.token_id}`;
    expect(audit).toHaveLength(2);
    expectJsonExcludes(audit,p.token,p.device_code,p.user_code,hash(p.token));
  });

  it('caps confirmation attempts, expires requests and rejects revoked approvals and recycled credentials',async()=>{
    const p=await pair();
    const bad={...p,user_code:(p.user_code[0]==='0'?'1':'0')+p.user_code.slice(1)};
    for (let i=0;i<4;i++) expect((await json(approve(bad),400)).code).toBe('INVALID_CODE');
    expect((await json(approve(bad),429)).code).toBe('ATTEMPTS_EXCEEDED');
    await json(approve(p),404);
    await json(claim(p),404);
    expect(await byHash(p.token)).toHaveLength(0);
    const late=await pair();
    await sql`UPDATE web_plugin_pairings SET created_at=now()-interval '12 minutes',expires_at=now()-interval '1 minute'
      WHERE pair_id=${late.pair_id}`;
    expect((await json(approve(late),410)).code).toBe('PAIR_EXPIRED');
    expect((await json(claim(late),410)).code).toBe('PAIR_EXPIRED');
    const signedOut=await pair();
    expect(await sql`SELECT 1 FROM web_plugin_pairings WHERE pair_id=${late.pair_id}`).toHaveLength(0);
    const once=await web.createWebSession('owner');
    await json(approve(signedOut,once));
    await web.destroyWebSession(once.sessionValue);
    await json(claim(signedOut),404);
    expect(await byHash(signedOut.token)).toHaveLength(0);
    const blocked=await pair();
    await json(approve(blocked));
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP','unavailable');
    try {
      await list(owner,403);
      expect((await json(claim(blocked),403)).code).toBe('ACCESS_DENIED');
    } finally { vi.stubEnv('PCP_OIDC_REQUIRED_GROUP',''); }
    await json(claim(blocked),404);
    expect(await byHash(blocked.token)).toHaveLength(0);
    const issued=await pair();
    await json(approve(issued));
    const {token_id}=await json(claim(issued));
    await json(revoke(token_id,owner));
    const replay=await pair(issued.token);
    await json(approve(replay,other));
    expect((await json(claim(replay),409)).code).toBe('CREDENTIAL_IN_USE');
    expect(await byHash(issued.token)).toMatchObject([{id:token_id,owner_id:'owner',revoked_at:expect.anything()}]);
  });

  it('bounds outstanding requests and reclaims expired requests before enforcing the limit',async()=>{
    await sql`DELETE FROM web_plugin_pairings`;
    await sql`INSERT INTO web_plugin_pairings(pair_id,provider,credential_hash,device_hash,code_hash,expires_at)
      SELECT gen_random_uuid(),'chatgpt',lpad(to_hex(i),64,'0'),lpad(to_hex(1000+i),64,'0'),
        lpad(to_hex(2000+i),64,'0'),clock_timestamp()+interval '5 minutes' FROM generate_series(1,1000) i`;
    expect((await json(start('pcp_cgpt_'+secret()),429)).code).toBe('PAIR_LIMIT');
    await sql`UPDATE web_plugin_pairings SET created_at=now()-interval '12 minutes',expires_at=now()-interval '1 minute'
      WHERE pair_id=(SELECT pair_id FROM web_plugin_pairings LIMIT 1)`;
    await pair();
    expect((await sql`SELECT count(*)::int AS total FROM web_plugin_pairings`)[0].total).toBe(1000);
  });
});
