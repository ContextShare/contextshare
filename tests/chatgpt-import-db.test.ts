import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { standalone } from '../src/lib/component-mode';

const base = process.env.PCP_TEST_DATABASE_URL;
const target = base ? new URL(base) : null;
const safe = target && /test/i.test(target.pathname) && (
  ['localhost','127.0.0.1','[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const prompt = (content = 'Question') => ({id:randomUUID(),role:'user',content});
const conversation = () => ({conversation_id:randomUUID(),title:'  Conversation  ',
  messages:[prompt('  Question\r\n'),{...prompt('**Answer**\n'),role:'assistant'}]});
type Login = {sessionValue:string; csrfValue:string};
type Method = 'GET' | 'POST' | 'PATCH';

describe.skipIf(!safe)('Owner-only ChatGPT import (isolated PostgreSQL)', () => {
  const name = 'pcp_test_chatgpt_'+randomUUID().replaceAll('-','');
  const admin = randomBytes(32).toString('hex');
  let raw:ReturnType<typeof postgres>, created=false, owner:Login, other:Login, recovery:Login;
  let manage:typeof import('../src/app/api/v1/chatgpt-import/route');
  let upload:typeof import('../src/app/api/v1/agent/chatgpt/route');
  let verifyUi:typeof import('../src/lib/ui-auth').authenticateUi;
  let verifyPlugin:typeof import('../src/lib/plugin-auth').authenticatePlugin;

  function web(method: Method, body?: object, login: Login | string = owner) {
    const headers:Record<string,string> = {'content-type':'application/json'};
    if (typeof login==='string') headers.authorization='Bearer '+login;
    else {
      headers.cookie='__Host-pcp_session='+login.sessionValue;
      headers['x-pcp-csrf']=login.csrfValue;
    }
    return new NextRequest('https://pcp.test/api/v1/chatgpt-import',{method,headers,
      body:body && JSON.stringify(body)});
  }
  async function settings(method: Method, body?: object, login: Login | string = owner, status=200) {
    const response = await manage[method](web(method,body,login));
    const data = await response.json();
    expect(response.status,data.code).toBe(status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    return data;
  }
  const issue = async (login=owner) => settings('POST',{},login,201);
  async function send(token: string, body: object | string, status=200, headers:Record<string,string>={}) {
    const response = await upload.POST(new NextRequest('https://pcp.test/api/v1/agent/chatgpt',{
      method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token,...headers},
      body:typeof body==='string' ? body : JSON.stringify(body),
    }));
    const data = await response.json();
    expect(response.status,data.code).toBe(status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    if (status!==200) expect(Object.keys(data).sort()).toEqual(['code','error']);
    return data;
  }
  const rows = (id: string) => raw`SELECT content,role,ordinal,topic_id,provider FROM messages
    WHERE session_id=${id} ORDER BY ordinal`;
  const assignment = async (id: string) => (await raw`SELECT s.title,s.owner_user_id,s.public,s.agent_name,
    s.task_id,s.project_id,s.topic_id,t.parent_id,t.title AS task_title,t.topic_id AS task_topic FROM sessions s
    LEFT JOIN tasks t ON t.id=s.task_id WHERE s.id=${id}`)[0];

  beforeAll(async()=>{
    if (!safe || !base || !target) throw Error('Requires a disposable test database');
    const pg=postgres(base,{max:1});
    try { await pg`CREATE DATABASE ${pg(name)}`; created=true; } finally { await pg.end(); }
    target.pathname='/'+name;
    for (const [k,v] of Object.entries({DATABASE_URL:target.href,PCP_RULES_ENABLED:'true',PCP_RULES_DELIVERY:'true',
      PCP_OIDC_REQUIRED_GROUP:'',PCP_OIDC_USE_ENV:'1',PCP_BREAK_GLASS_ADMIN_LOGIN:'1',PCP_ADMIN_TOKEN:admin,
      PCP_INSTANCE_SECRET:randomBytes(32).toString('hex')})) vi.stubEnv(k,v);
    execFileSync(process.execPath,['scripts/deploy-init.js'],{env:process.env,stdio:'pipe',timeout:20000});
    raw=postgres(target.href,{onnotice(){}});
    expect(await raw`SELECT 1 FROM schema_migrations WHERE version='068_chatgpt_import'`).toHaveLength(1);
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin)
      VALUES('owner','https://id.test','one','One',false),('other','https://id.test','two','Two',true)`;
    const {createWebSession}=await import('../src/lib/web-session');
    owner=await createWebSession('owner');
    other=await createWebSession('other');
    recovery=await createWebSession('owner',new Date(),{method:'recovery'});
    manage=await import('../src/app/api/v1/chatgpt-import/route');
    upload=await import('../src/app/api/v1/agent/chatgpt/route');
    verifyUi=(await import('../src/lib/ui-auth')).authenticateUi;
    verifyPlugin=(await import('../src/lib/plugin-auth')).authenticatePlugin;
  },30000);
  afterAll(async()=>{
    vi.unstubAllEnvs();
    await raw?.end();
    if (!created || !base) return;
    const pg=postgres(base,{max:1});
    try {await pg`DROP DATABASE ${pg(name)} WITH (FORCE)`;} finally {await pg.end();}
  });

  it('requires fresh owner access and CSRF, shows a secret only on issue and persists only its hash',async()=>{
    await settings('GET',undefined,admin,403);
    await settings('POST',{},recovery,403);
    await settings('GET',undefined,recovery,403);
    await settings('POST',{}, {...owner,csrfValue:'wrong'},403);
    await settings('POST',{name:' '},owner,400);
    await settings('POST',{expires_in:'never'},owner,400);
    await settings('POST',{owner_id:'other'},owner,400);
    const {token,id,...metadata} = await settings('POST',{name:' Browser ',expires_in:'1h'},owner,201);
    expect(token).toMatch(/^pcp_cgpt_[a-f0-9]{64}$/);
    expect(metadata).toMatchObject({name:'Browser',status:'active',last_used_at:null});
    expect(Date.parse(metadata.expires_at)-Date.parse(metadata.created_at)).toBe(3600000);
    const [stored] = await raw`SELECT * FROM chatgpt_import_tokens WHERE id=${id}`;
    expect(stored.token_hash).toBe(hash(token));
    expect(JSON.stringify(stored).includes(token)).toBe(false);
    expect((await settings('GET')).tokens).toEqual([{id,...metadata}]);
    expect((await settings('GET',undefined,other)).tokens).toEqual([]);
    const request=web('GET',undefined,token);
    expect(await verifyPlugin(request)).toBeNull();
    expect('error' in await verifyUi(request)).toBe(true);
    const revoke={token_id:id,revoke:true};
    await settings('PATCH',revoke,other,404);
    await settings('PATCH',revoke,{...owner,csrfValue:'wrong'},403);
    await settings('PATCH',revoke);
    expect(await settings('PATCH',revoke)).toEqual({id,ok:true,revoked:true});
    expect((await settings('GET')).tokens[0].status).toBe('revoked');
    await send(token,conversation(),401);
    expect(await raw`SELECT 1 FROM chatgpt_conversations`).toHaveLength(0);
  });

  it('checks membership, expiry, authorization scheme and dedicated credential on every write',async()=>{
    const {token,id} = await issue();
    const batch=conversation();
    for (const invalid of [admin,'pcpi_'+randomBytes(32).toString('hex'),'pcp_cgpt_'+randomBytes(32).toString('hex')]) {
      await send(invalid,batch,401);
    }
    await send(token,batch,401,{authorization:token});
    await send(token,batch,401,{authorization:'',cookie:'__Host-pcp_session='+owner.sessionValue});
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP','blocked');
    try {
      await send(token,batch,401);
      await settings('POST',{},owner,403);
    } finally {vi.stubEnv('PCP_OIDC_REQUIRED_GROUP','');}
    await raw`UPDATE chatgpt_import_tokens SET created_at=now()-interval '2 days',
      expires_at=now()-interval '1 day' WHERE id=${id}`;
    await send(token,batch,401);
    expect(await raw`SELECT 1 FROM chatgpt_conversations WHERE conversation_id=${batch.conversation_id}`).toHaveLength(0);
  });

  it('rejects malformed or oversized requests and arbitrary target IDs without creating work',async()=>{
    const {token,id} = await issue(), batch=conversation();
    const invalid = [
      '{', {...batch,conversation_id:'not-a-uuid'}, {...batch,session_id:'ses_target'},
      {...batch,task_id:'tsk_target'}, {...batch,owner:'other'}, {...batch,project_label:'  '},
      {...batch,project_label:'x'.repeat(257)}, {...batch,title:'x'.repeat(201)},
      {...batch,messages:[]}, {...batch,messages:Array.from({length:21},()=>prompt())},
      ...[{...prompt(),id:'?','extra':1},{...prompt(),id:'x'},{...prompt(),role:'tool'},prompt(''),
        prompt('\x00'),prompt('\ud800'),prompt('x'.repeat(100001))].map(m=>({...batch,messages:[m]})),
    ];
    for (const body of invalid) await send(token,body,400);
    // A malformed byte inside otherwise valid JSON must never become a
    // replacement character with a permanently recorded message digest.
    const bytes = Buffer.from(JSON.stringify(batch));
    const mark = bytes.indexOf('Question');
    expect(mark).toBeGreaterThan(0);
    bytes[mark] = 0xff;
    const malformed = await upload.POST(new NextRequest('https://pcp.test/api/v1/agent/chatgpt',{
      method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:bytes,
    }));
    expect(malformed.status).toBe(400);
    await send(token,batch,400,{'content-type':'text/plain'});
    await send(token,batch,413,{'content-length':String(500*1024+1)});
    await send(token,{...batch,messages:[prompt('界'.repeat(100000)),prompt('界'.repeat(100000))]},413);
    expect(await raw`SELECT 1 FROM chatgpt_conversations WHERE conversation_id=${batch.conversation_id}`).toHaveLength(0);
    expect((await raw`SELECT last_used_at FROM chatgpt_import_tokens WHERE id=${id}`)[0].last_used_at).toBeNull();
  });

  it('serializes simultaneous first uploads across tokens and separates users and conversations',async()=>{
    const first=await issue(), second=await issue(), another=await issue(other);
    const batch = conversation();
    const [a,b] = await Promise.all([send(first.token,batch),send(second.token,batch)]);
    expect(a.session_id).toBe(b.session_id);
    expect([a.accepted,b.accepted].sort()).toEqual([0,2]);
    expect(Object.keys(a).sort()).toEqual(['accepted','ok','session_id']);
    expect(a.ok).toBe(true);
    const saved = await rows(a.session_id);
    expect(saved.map(r=>[r.role,r.content,r.ordinal,r.provider])).toEqual([
      ['user','  Question\r\n',1,'chatgpt'],['assistant','**Answer**\n',2,'chatgpt'],
    ]);
    const pair = await assignment(a.session_id);
    expect(pair).toMatchObject({owner_user_id:'owner',public:false,agent_name:'chatgpt',title:'Conversation',
      task_title:'Conversation',parent_id:null,project_id:null});
    expect((await raw`SELECT last_used_at FROM chatgpt_import_tokens WHERE id=${first.id}`)[0].last_used_at).toBeTruthy();
    await raw.unsafe(readFileSync('drizzle/068_chatgpt_import.sql','utf8'));
    const retry = {...batch,conversation_id:batch.conversation_id.toUpperCase(),
      messages:batch.messages.map(m=>({...m,id:m.id.toUpperCase()}))};
    expect(await send(second.token,retry)).toEqual({ok:true,session_id:a.session_id,accepted:0});
    const owner2=await send(another.token,batch), fresh=await send(first.token,{...batch,conversation_id:randomUUID()});
    expect(new Set([a.session_id,owner2.session_id,fresh.session_id]).size).toBe(3);
    expect((await assignment(owner2.session_id)).owner_user_id).toBe('other');
    expect([owner2.accepted,fresh.accepted]).toEqual([2,2]);
    const eventData = await raw`SELECT details_json FROM events WHERE session_id=${a.session_id}`;
    expect(JSON.stringify(eventData)).not.toMatch(/pcp_cgpt_|Question|Answer/);
  });

  it('rejects divergence atomically and preserves independently edited and deleted messages',async()=>{
    const {token}=await issue(), batch=conversation(), [m,n]=batch.messages;
    const next=prompt('Question');
    await send(token,{...batch,messages:[m,{...m,content:'Changed'}]},409);
    expect(await raw`SELECT 1 FROM chatgpt_conversations WHERE conversation_id=${batch.conversation_id}`).toHaveLength(0);
    const {session_id:id}=await send(token,{...batch,messages:[m,m,n]});
    expect(await rows(id)).toHaveLength(2);
    for (const conflict of [{...m,content:'Question'},{...n,role:'user'}]) {
      const result=await send(token,{...batch,messages:[next,conflict]},409);
      expect(result.code).toBe('MESSAGE_CONFLICT');
      expect(await rows(id)).toHaveLength(2);
    }
    await raw`UPDATE messages SET content='My edits' WHERE session_id=${id} AND ordinal=1`;
    await raw`DELETE FROM messages WHERE session_id=${id} AND ordinal=2`;
    const retry=await send(token,{...batch,messages:[m,n,next]});
    expect(retry.accepted).toBe(1);
    expect((await rows(id)).map(r=>[r.ordinal,r.content])).toEqual([[1,'My edits'],[3,'Question']]);
    await raw`DELETE FROM messages WHERE session_id=${id}`;
    const last=await send(token,{...batch,messages:[next,prompt('After deletion')]});
    expect(last.accepted).toBe(1);
    expect((await rows(id)).map(r=>r.ordinal)).toEqual([4]);
    expect((await raw`SELECT ordinal FROM chatgpt_import_receipts WHERE session_id=${id} ORDER BY ordinal`)
      .map(r=>r.ordinal)).toEqual([1,2,3,4]);
  });

  it('honors owner locks and assignment changes without resuming an exposed or transferred session',async()=>{
    const {token}=await issue(), batch=conversation();
    const {session_id:id}=await send(token,batch);
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES('manual','Manually assigned','owner')`;
    await raw`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
      VALUES('manual-project','git:repo.test/team/app','Application','owner')`;
    await raw`UPDATE sessions SET title='My name',task_id='manual',project_id='manual-project' WHERE id=${id}`;
    const updated={...batch,title:'Overwrite name',project_label:'Other',messages:[prompt('Third')]};
    expect((await send(token,updated)).accepted).toBe(1);
    expect(await assignment(id)).toMatchObject({task_id:'manual',title:'My name',project_id:'manual-project'});
    await raw`UPDATE sessions SET archived=true WHERE id=${id}`;
    await send(token,updated,403);
    await raw`UPDATE sessions SET archived=false,public=true WHERE id=${id}`;
    await send(token,updated,403);
    await raw`UPDATE sessions SET public=false,mode='locked' WHERE id=${id}`;
    await send(token,updated,403);
    await raw`UPDATE sessions SET mode='wild',owner_user_id='other' WHERE id=${id}`;
    await send(token,updated,403);
    await raw`UPDATE sessions SET owner_user_id='owner' WHERE id=${id}`;
    await raw`INSERT INTO session_writer_locks(session_id,run_id,owner_key,expires_at)
      VALUES(${id},'run','other-writer',now()+interval '1 hour')`;
    await send(token,{...batch,messages:[prompt('Blocked')]},409);
    expect(await rows(id)).toHaveLength(3);
  });

  it('applies an opted-in owner parent exactly once and never guesses an unknown project',async()=>{
    const {token}=await issue(), rule=randomUUID(), text='Group by the selected label.';
    await raw`INSERT INTO topics(id,title,owner_user_id) VALUES('study','Study','owner')`;
    await raw`INSERT INTO tasks(id,title,owner_user_id,topic_id) VALUES
      ('study-parent','Mathematics','owner','study'),('fallback','General life','owner',NULL)`;
    await raw`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind)
      VALUES(${rule},'owner',NULL,'pcp:global','addition')`;
    await raw`INSERT INTO rule_bodies(owner_id,digest,body) VALUES('owner',${hash(text)},${text})`;
    await raw`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,rationale,applicability)
      VALUES('owner',${rule},1,'Grouping','published',${hash(text)},'Review','When starting a task.')`;
    const version=randomUUID();
    await raw`INSERT INTO rule_task_grouping(owner_id,version,node_id,revision,label,label_key,parent_id,is_default)
      VALUES('owner',${version},${rule},1,'Study','study','study-parent',false),
        ('owner',${version},${rule},1,'General life','general life','fallback',true)`;
    const batch={...conversation(),project_label:'  STUDY '};
    const {session_id:id}=await send(token,batch);
    await send(token,{...batch,project_label:'General life',messages:[prompt()]});
    const topic=standalone ? null : 'study';
    expect(await assignment(id)).toMatchObject({parent_id:standalone ? null : 'study-parent',topic_id:topic,task_topic:topic});
    expect((await rows(id)).map(r=>r.topic_id)).toEqual([topic,topic,topic]);
    const unknown=await send(token,{...conversation(),project_label:'Study notes'});
    expect((await assignment(unknown.session_id)).parent_id).toBeNull();
    const hidden={...conversation(),project_label_unavailable:true};
    await send(token,{...hidden,project_label:'Study'},400);
    await send(token,{...hidden,project_label_unavailable:false},400);
    const imported=await send(token,hidden);
    expect(imported.accepted).toBe(2);
    expect((await assignment(imported.session_id)).parent_id).toBeNull();
    await send(token,{...hidden,project_label_unavailable:undefined,project_label:'Study',messages:[prompt()]});
    expect((await assignment(imported.session_id)).parent_id).toBeNull();
    const fallback=await send(token,conversation());
    expect((await assignment(fallback.session_id)).parent_id).toBe(standalone ? null : 'fallback');
  });
});
