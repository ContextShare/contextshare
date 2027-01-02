import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { expectJsonExcludes, expectJson, expectStatus, jsonRequest, loginPair, type Login } from './route-request';
import { fixtureHash as hash, postgresSuite, seedAdditionNode, seedMemberAndAdmin, seedProject, seedTask, type TestSql } from './isolated-postgres';
import { beforeAll, expect, it, vi } from 'vitest';
import { standalone } from '../src/lib/component-mode';
import { maxBatchBytes } from '../src/lib/chatgpt-contract';
import { historyPlan, historyUploadBatches } from '../src/lib/chatgpt-history';
import { transcriptOrder } from '../src/components/dashboard/chatgpt-message';
import type { Message } from '../src/components/dashboard/types';

const prompt = (content = 'Question') => ({id:randomUUID(),role:'user',content});
const conversation = () => ({conversation_id:randomUUID(),title:'  Conversation  ',
  messages:[prompt('  Question\r\n'),{...prompt('**Answer**\n'),role:'assistant'}]});
type Method = 'GET' | 'POST' | 'PATCH';

postgresSuite('chatgpt_import', 'Owner-only ChatGPT import (isolated PostgreSQL)', fixture => {
  const admin = randomBytes(32).toString('hex');
  let raw: TestSql, owner: Login, other: Login, recovery: Login;
  let manage:typeof import('../src/app/api/v1/chatgpt-import/route');
  let upload:typeof import('../src/app/api/v1/agent/chatgpt/route');
  let verifyUi:typeof import('../src/lib/ui-auth').authenticateUi;
  let verifyPlugin:typeof import('../src/lib/plugin-auth').authenticatePlugin;

  function web(method: Method, body?: object, login: Login | string = owner) {
    return jsonRequest('/api/v1/chatgpt-import', method, login, body);
  }
  async function settings(method: Method, body?: object, login: Login | string = owner, status=200) {
    return expectJson(manage[method](web(method, body, login)), status, 'private, no-store');
  }
  const issue = async (login=owner) => settings('POST',{},login,201);
  async function submitHistory(body: object, login: Login | string=owner, status=200) {
    const {POST}=await import('../src/app/api/v1/chatgpt-import/history/route');
    return expectJson(POST(jsonRequest('/api/v1/chatgpt-import/history', 'POST', login, body)), status, 'private, no-store');
  }
  function uploadBody(token: string, body: BodyInit, headers: Record<string,string> = {}) {
    return upload.POST(new NextRequest('https://pcp.test/api/v1/agent/chatgpt', {
      method: 'POST', headers: {'content-type':'application/json', authorization:'Bearer '+token, ...headers}, body,
    }));
  }
  async function send(token: string, body: object | string, status=200, headers?: Record<string,string>) {
    const response = await uploadBody(token, typeof body === 'string' ? body : JSON.stringify(body), headers);
    const data = await expectJson(response, status, 'private, no-store');
    expect(response.headers.get('X-ContextShare-ChatGPT-Order')).toBe(status===200?'following_message_ids':null);
    if (status!==200) expect(Object.keys(data).sort()).toEqual(['code','error']);
    return data;
  }
  async function expectNotImported({conversation_id}: {conversation_id: string}) {
    expect(await raw`SELECT 1 FROM chatgpt_conversations WHERE conversation_id=${conversation_id}`).toHaveLength(0);
  }
  const rows = (id: string) => raw`SELECT content,role,ordinal,topic_id,provider FROM messages
    WHERE session_id=${id} ORDER BY ordinal`;
  const assignment = async (id: string) => (await raw`SELECT s.title,s.owner_user_id,s.public,s.agent_name,
    s.task_id,s.project_id,s.topic_id,t.parent_id,t.title AS task_title,t.topic_id AS task_topic,
    p.title AS parent_title,p.owner_user_id AS parent_owner,p.parent_id AS grandparent FROM sessions s
    LEFT JOIN tasks t ON t.id=s.task_id LEFT JOIN tasks p ON p.id=t.parent_id WHERE s.id=${id}`)[0];

  beforeAll(async()=>{
    raw = await fixture.migrate({
      PCP_RULES_ENABLED: 'true', PCP_RULES_DELIVERY: 'true', PCP_STATS_ENABLED: 'true',
      PCP_OIDC_USE_ENV: '1', PCP_BREAK_GLASS_ADMIN_LOGIN: '1', PCP_ADMIN_TOKEN: admin,
    });
    expect(await raw`SELECT 1 FROM schema_migrations WHERE version='068_chatgpt_import'`).toHaveLength(1);
    expect(await raw`SELECT 1 FROM schema_migrations WHERE version='072_chatgpt_web_history'
      AND checksum='chatgpt_web_history_v1'`).toHaveLength(1);
    expect(await raw`SELECT 1 FROM schema_migrations WHERE version='073_chatgpt_web_groups'
      AND checksum='chatgpt_web_groups_v1'`).toHaveLength(1);
    await seedMemberAndAdmin(raw, 'owner', 'other');
    const {createWebSession}=await import('../src/lib/web-session');
    [owner, other] = await loginPair(createWebSession, 'owner', 'other');
    recovery=await createWebSession('owner',new Date(),{method:'recovery'});
    manage=await import('../src/app/api/v1/chatgpt-import/route');
    upload=await import('../src/app/api/v1/agent/chatgpt/route');
    verifyUi=(await import('../src/lib/ui-auth')).authenticateUi;
    verifyPlugin=(await import('../src/lib/plugin-auth')).authenticatePlugin;
  },30000);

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
    await expectNotImported(batch);
  });

  it('rejects malformed or oversized requests and arbitrary target IDs without creating work',async()=>{
    const {token,id} = await issue(), batch=conversation();
    const invalid = [
      '{', {...batch,conversation_id:'not-a-uuid'}, {...batch,session_id:'ses_target'},
      {...batch,task_id:'tsk_target'}, {...batch,owner:'other'}, {...batch,project_label:'  '},
      {...batch,following_message_ids:[batch.messages[0].id]},
      {...batch,following_message_ids:Array.from({length:21},()=>randomUUID())},
      {...batch,messages:[{...prompt(),source_json:{chatgpt_before_ordinal:1}}]},
      {...batch,project_label:'x'.repeat(257)}, {...batch,title:'x'.repeat(201)},
      {...batch,messages:[]}, {...batch,messages:Array.from({length:21},()=>prompt())},
      ...[{...prompt(),id:'?','extra':1},{...prompt(),id:'x'},{...prompt(),role:'tool'},prompt(''),
        prompt('\x00'),prompt('\ud800')].map(m=>({...batch,messages:[m]})),
    ];
    for (const body of invalid) await send(token,body,400);
    // A malformed byte inside otherwise valid JSON must never become a
    // replacement character with a permanently recorded message digest.
    const bytes = Buffer.from(JSON.stringify(batch));
    const mark = bytes.indexOf('Question');
    expect(mark).toBeGreaterThan(0);
    bytes[mark] = 0xff;
    await expectStatus(uploadBody(token, bytes), 400);
    await send(token,batch,400,{'content-type':'text/plain'});
    await send(token,batch,413,{'content-length':String(maxBatchBytes+1)});
    await send(token,{...batch,messages:[prompt('界'.repeat(100000)),prompt('界'.repeat(100000))]},413);
    const escaped={...batch,messages:[prompt('"'.repeat(maxBatchBytes/2))]};
    expect((await send(token,escaped,413)).code).toBe('BODY_TOO_LARGE');
    expect((await submitHistory(escaped,owner,413)).code).toBe('BODY_TOO_LARGE');
    await expectNotImported(batch);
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
    expect(pair).toMatchObject({owner_user_id:'owner',public:false,agent_name:'chatgpt-web',title:'Conversation',
      task_title:'Conversation',parent_title:'chat-gpt-web',parent_owner:'owner',grandparent:null,project_id:null});
    expect((await raw`SELECT last_used_at FROM chatgpt_import_tokens WHERE id=${first.id}`)[0].last_used_at).toBeTruthy();
    await raw.unsafe(readFileSync('drizzle/068_chatgpt_import.sql','utf8'));
    const retry = {...batch,conversation_id:batch.conversation_id.toUpperCase(),
      messages:batch.messages.map(m=>({...m,id:m.id.toUpperCase()}))};
    expect(await send(second.token,retry)).toEqual({ok:true,session_id:a.session_id,accepted:0});
    const owner2=await send(another.token,batch), fresh=await send(first.token,{...batch,conversation_id:randomUUID()});
    expect(new Set([a.session_id,owner2.session_id,fresh.session_id]).size).toBe(3);
    const separate=await assignment(owner2.session_id);
    expect(separate).toMatchObject({owner_user_id:'other',parent_owner:'other',parent_title:'chat-gpt-web'});
    expect(separate.parent_id).not.toBe(pair.parent_id);
    expect((await assignment(fresh.session_id)).parent_id).toBe(pair.parent_id);
    expect([owner2.accepted,fresh.accepted]).toEqual([2,2]);
    const eventData = await raw`SELECT details_json FROM events WHERE session_id=${a.session_id}`;
    expect(JSON.stringify(eventData)).not.toMatch(/pcp_cgpt_|Question|Answer/);
  });

  it('records one long reply with its original ID and metadata across history and browser retries',async()=>{
    const {token}=await issue(), batch=conversation();
    const [question,answer]=batch.messages;
    const reply={...answer,content:'文'.repeat(103_560)+'\r\n',model:'reported',parent_id:question.id};
    const data={...batch,title:'Long imported answer',messages:[question,reply,prompt('Next question')]};
    const {session_id,accepted}=await submitHistory(data);
    expect(accepted).toBe(3);
    expect(await send(token,data)).toEqual({ok:true,session_id,accepted:0});
    const changed={...reply,content:reply.content.slice(0,-1)+'!'};
    expect((await send(token,{...data,messages:[changed]},409)).code).toBe('MESSAGE_CONFLICT');
    const saved=await raw`SELECT r.message_id,m.ordinal,m.role,m.content,m.base_model,m.metadata_json
      FROM messages m LEFT JOIN chatgpt_import_receipts r USING (session_id,ordinal)
      WHERE m.session_id=${session_id} ORDER BY m.ordinal`;
    expect(saved.map(row=>row.message_id)).toEqual(data.messages.map(m=>m.id));
    expect(saved[1]).toMatchObject({ordinal:2,role:'assistant',content:reply.content,
      base_model:reply.model,metadata_json:{parent_id:question.id}});
  });

  it('rejects foreign links, targets, private payloads and inconsistent or unbounded measurements',async()=>{
    const {token}=await issue(), batch=conversation(), message=batch.messages[1];
    const link='https://chatgpt.com/c/'+batch.conversation_id;
    const now=Date.parse('2025-02-01T00:00:00Z');
    const invalid=[
      ...[link+'?token=secret',link+'#fragment',link.replace('.com/','.com.invalid/'),
        link.replace('//','//user@'),'https://chatgpt.com/c/'+randomUUID()].map(source_url=>({source_url})),
      {project_id:'pcp_project'}, {project_id:'g-p-'+randomUUID()+'-slug'}, {active_leaf_id:'invalid'},
      {created_at:'yesterday'}, {updated_at:'1999-12-12T20:00:00Z'},
      {created_at:'2026-01-01T00:00:00Z',updated_at:'2025-01-01T00:00:00Z'},
      ...[{model:'x'.repeat(129)},{model:'new\nline'},{provider_timestamp:'2025-05-01'},
        {parent_id:message.id},{duration_ms:-1},{duration_ms:2678400001},{usage:{}},
        {usage:{input_tokens:2147483648}},{usage:{cached_tokens:6,input_tokens:5}},
        {usage:{reasoning_tokens:2,output_tokens:1}},{usage:{total_tokens:3,cached_tokens:4}},
        {usage:{input_tokens:1,output_tokens:2,total_tokens:4}},{tool_name:'web.search'},
        {tool_calls:Array.from({length:65},()=>({name:'web'}))},
        {tool_calls:[{id:'a',name:'web'},{id:'a',name:'web'}]},
        ...[{name:'web',arguments:'secret'},{name:'web',state:'ok'},{name:'web',id:'bad id'},
          {name:'web',start_ms:now,end_ms:now-1},{name:'web',start_ms:now,end_ms:now+3,duration_ms:5},
          {name:'web',start_ms:0},{name:'<unsafe>'}].map(call=>({tool_calls:[call]})),
      ].map(fields=>({messages:[{...message,...fields}]})),
    ];
    for (const fields of invalid) await send(token,{...batch,...fields},400);
    await expectNotImported(batch);
  });

  it('imports dated history, branching, tool results and only reported metrics with stable owner-scoped anchors',async()=>{
    const {token}=await issue(), batch=conversation();
    const created_at='2025-01-03T01:02:03.000Z', updated_at='2025-01-03T01:03:00.000Z';
    const user={...batch.messages[0],provider_timestamp:created_at};
    const start=Date.parse('2025-01-03T01:02:18.000Z');
    const call={name:'web.search',id:'web:1',state:'complete',start_ms:start,end_ms:start+300,duration_ms:300};
    const assistant={...batch.messages[1],provider_timestamp:'2025-01-03T02:02:17.000+01:00',
      model:'recorded-model',parent_id:user.id,duration_ms:2200,
      usage:{input_tokens:31,output_tokens:12,reasoning_tokens:5,cached_tokens:0,total_tokens:43},
      tool_calls:[call,{name:'unrecognized.tool',state:'unknown'}]};
    const result={...prompt('Tool output'),role:'tool',parent_id:assistant.id,tool_call_id:'web:1',tool_name:'web.search'};
    const history={...batch,project_id:'g-p-'+randomUUID().replaceAll('-',''),project_label:'Workspace example',
      source_url:'https://chatgpt.com/c/'+batch.conversation_id,created_at,updated_at,active_leaf_id:result.id,
      messages:[user,assistant,result]};
    const {accepted,session_id:id}=await send(token,history);
    expect(accepted).toBe(3);
    const source=async()=>(await raw`SELECT c.*,s.created_at,s.last_message_at,s.updated_at
      FROM chatgpt_conversations c JOIN sessions s ON s.id=c.session_id WHERE c.session_id=${id}`)[0];
    const original=await source();
    expect(original).toMatchObject({source_project_id:history.project_id,active_leaf_id:result.id,
      owner_id:'owner',source_created_at:new Date(created_at),source_updated_at:new Date(updated_at),
      created_at:new Date(created_at),last_message_at:new Date(updated_at)});
    expect((await send(token,history)).accepted).toBe(0);
    expect(await source()).toEqual(original);
    const saved=await raw`SELECT id,role,ordinal,provider_timestamp,observed_at,base_model,metadata_json,
      source_json,external_message_id FROM messages WHERE session_id=${id} ORDER BY ordinal`;
    expect(saved.map(m=>m.role)).toEqual(['user','assistant','tool']);
    const at=new Date(assistant.provider_timestamp);
    expect(saved[0]).toMatchObject({ordinal:1,base_model:null,provider_timestamp:new Date(created_at)});
    expect(saved[1]).toMatchObject({ordinal:2,base_model:assistant.model,provider_timestamp:at,observed_at:at,
      external_message_id:hash('chatgpt:'+assistant.id)+':0',metadata_json:{parent_id:user.id}});
    expect(saved[2]).toMatchObject({ordinal:3,provider_timestamp:null,metadata_json:{
      parent_id:assistant.id,tool_name:'web.search',tool_call_id:'web:1'}});
    expectJsonExcludes(saved, batch.conversation_id, history.project_id);
    const stats=await raw`SELECT s.kind,s.state,s.tool,s.detail,s.input_tokens,s.output_tokens,
      s.reasoning_tokens,s.cached_tokens,s.total_tokens,s.duration_ms::int AS elapsed
      FROM session_stats s JOIN messages m ON s.message_id=m.id AND s.session_id=m.session_id
        AND s.message_key=m.external_message_id WHERE s.session_id=${id} ORDER BY s.sequence`;
    if (standalone) {
      expect(stats).toHaveLength(0);
      expect(saved[1].metadata_json.usage).toBeUndefined();
    } else {
      expect(saved[1].metadata_json).toMatchObject({usage:assistant.usage,duration_ms:2200,tool_calls:assistant.tool_calls});
      expect(stats.map(row=>row.kind)).toEqual(['message','message','tool','tool','message']);
      expect(stats[1]).toMatchObject({...assistant.usage,elapsed:2200});
      expect(stats[2]).toMatchObject({tool:'web',state:'complete',elapsed:300,detail:{name:'web.search'}});
      expect(stats[3]).toMatchObject({tool:'other',detail:null,elapsed:null});
      expect(stats[4]).toMatchObject({input_tokens:null,output_tokens:null,total_tokens:null});
    }
    const latest={...history,active_leaf_id:assistant.id,updated_at:'2025-01-03T01:04:00.000Z',messages:[assistant]};
    expect((await send(token,latest)).accepted).toBe(0);
    await send(token,history);
    await send(token,{...history,updated_at:undefined});
    expect(await source()).toMatchObject({active_leaf_id:assistant.id,source_updated_at:new Date(latest.updated_at),
      last_message_at:new Date(latest.updated_at)});
    const alternative={...assistant,id:randomUUID(),content:'Different branch'};
    await send(token,{...latest,active_leaf_id:alternative.id,messages:[user,alternative]});
    expect((await rows(id)).map(m=>m.ordinal)).toEqual([1,2,3,4]);
    expect((await source()).active_leaf_id).toBe(alternative.id);
    const live={...assistant,id:randomUUID(),content:'A live reply without a conversation date'};
    await send(token,{...batch,active_leaf_id:live.id,messages:[live]});
    expect((await source()).active_leaf_id).toBe(live.id);
  });

  it('displays earlier turns on incremental review without rewriting receipts, cursors or owner data',async()=>{
    const {GET}=await import('../src/app/api/v1/sessions/[id]/review/route');
    const {token}=await issue(), batch=conversation();
    const messages=Array.from({length:8},(_,i)=>prompt('Turn '+(i+1)));
    const {session_id:id}=await send(token,{...batch,messages:messages.slice(2)});
    async function read(after=0,cursor=''):Promise<{messages:Message[];append:boolean;cursor:string}> {
      const path='/api/v1/sessions/'+id+'/review?after='+after+'&cursor='+cursor;
      const response = await expectStatus(GET(jsonRequest(path,'GET',owner),{params:{id}}), 200);
      return response.json();
    }
    const first=await read();
    expect(first.messages).toHaveLength(6);
    const upload={...batch,messages};
    expect((await send(token,upload)).accepted).toBe(2);
    const newer=await read(6,first.cursor);
    expect(newer.append).toBe(true);
    expect(newer.messages.map(m=>m.ordinal)).toEqual([7,8]);
    expect(newer.messages.map(m=>m.sourceJson)).toEqual([{chatgpt_before_ordinal:1},{chatgpt_before_ordinal:1}]);
    const recording=first.messages.concat(newer.messages);
    expect(transcriptOrder(recording).map(m=>m.content)).toEqual(messages.map(m=>m.content));
    expect(await read(recording.at(-1)!.ordinal,newer.cursor)).toMatchObject({append:true,messages:[]});
    expect((await send(token,upload)).accepted).toBe(0);
    const enriched={...messages[0],model:'reported'};
    await send(token,{...batch,messages:[enriched]});
    const latest=await read();
    expect(latest.messages.slice(0,6)).toEqual(first.messages);
    expect(latest.messages[6]).toMatchObject({id:newer.messages[0].id,ordinal:7,BaseModel:'reported',
      sourceJson:{chatgpt_before_ordinal:1}});
    const middle=prompt('Inside'), tail=prompt('Tail');
    await send(token,{...batch,messages:[messages[4],middle,...messages.slice(5),tail]});
    const complete=await read();
    expect(transcriptOrder(complete.messages).map(m=>m.ordinal)).toEqual([7,8,1,2,3,9,4,5,6,10]);
    expect(complete.messages.at(-1)?.sourceJson).toBeNull();
    expect((await raw`SELECT count(*)::int AS n FROM chatgpt_import_receipts WHERE session_id=${id}`)[0].n).toBe(10);
  });

  it('only confirms a matching live branch with the submitted message order',async()=>{
    const {token}=await issue(), data=conversation();
    const body={...data,active_leaf_id:data.messages[1].id,updated_at:'2026-01-03T00:00:00.000Z'};
    const post=(batch:object)=>send(token,batch,200,{'X-ContextShare-ChatGPT-Receipt':'1'});
    const receipt={conversation_id:data.conversation_id,active_leaf_id:body.active_leaf_id,message_ids:data.messages.map(m=>m.id)};
    const initial=await post(body);
    expect(initial).toMatchObject({accepted:2,receipt});
    expect(await post(body)).toMatchObject({accepted:0,session_id:initial.session_id,receipt});
    const otherTip=await post({...body,active_leaf_id:data.messages[0].id,updated_at:'2026-01-02T00:00:00.000Z'});
    expect(otherTip.receipt).toBeNull();
    expectJsonExcludes(otherTip,body.active_leaf_id);
    await raw`UPDATE messages SET content='Owner edit' WHERE session_id=${initial.session_id} AND ordinal=1`;
    expect((await post(body)).receipt).toBeNull();
    await raw`DELETE FROM messages WHERE session_id=${initial.session_id} AND ordinal=2`;
    expect((await post({...body,messages:[data.messages[1]]})).receipt).toBeNull();
  });

  it.each(['browser','signed-in'])('selects a live branch tip only in its own %s batch',async mode=>{
    const token=mode==='browser' ? (await issue()).token : '';
    const post=(body:object,status=200)=>mode==='browser' ? send(token,body,status) : submitHistory(body,owner,status);
    const data=conversation(), answer=data.messages[1];
    const messages=[...Array.from({length:20},()=>prompt()),answer];
    const {batches}=historyPlan(JSON.stringify({...data,active_leaf_id:answer.id,messages}));
    expect(batches).toHaveLength(2);
    await post({...batches[0],active_leaf_id:answer.id},400);
    await expectNotImported(data);
    const {session_id}=await post(batches[0]);
    const leaf=async()=>(await raw`SELECT active_leaf_id FROM chatgpt_conversations WHERE session_id=${session_id}`)[0].active_leaf_id;
    expect(await leaf()).toBeNull();
    expect((await post(batches[0])).accepted).toBe(0);
    expect(await leaf()).toBeNull();
    expect((await post(batches[1])).accepted).toBe(1);
    expect(await leaf()).toBe(answer.id);
    await raw`DELETE FROM messages WHERE session_id=${session_id} AND ordinal=1`;
    await raw`UPDATE messages SET content='Owner edit' WHERE session_id=${session_id} AND ordinal=2`;
    for (const message of messages.slice(0,2)) {
      expect((await post({...data,messages:[message],active_leaf_id:message.id})).accepted).toBe(0);
      expect(await leaf()).toBe(answer.id);
    }
    const saved=await rows(session_id);
    expect(saved).toHaveLength(20);
    expect(saved[0]).toMatchObject({ordinal:2,content:'Owner edit'});
    expect(await raw`SELECT ordinal FROM chatgpt_import_receipts WHERE session_id=${session_id}`).toHaveLength(21);
  });

  it('checks split history lookahead against the same live conversation and safely resumes',async()=>{
    const {token}=await issue(), batch=conversation();
    const {session_id:id}=await send(token,batch);
    const earlier=Array.from({length:21},(_,i)=>prompt('Earlier '+i));
    const {batches}=historyPlan(JSON.stringify({...batch,messages:[...earlier,...batch.messages]}));
    expect(batches).toHaveLength(2);
    for (const part of [batches[0],batches[0],batches[1],...batches]) await send(token,part);
    const ordered=await raw`SELECT ordinal,source_json FROM messages WHERE session_id=${id} ORDER BY ordinal`;
    expect(ordered).toHaveLength(23);
    for (const row of ordered.slice(2)) expect(row.source_json).toEqual({chatgpt_before_ordinal:1});
    const foreign=conversation();
    await send(token,foreign);
    await raw`UPDATE messages SET content='Owner edit' WHERE session_id=${id} AND ordinal=1`;
    await raw`DELETE FROM messages WHERE session_id=${id} AND ordinal=2`;
    const following_message_ids=[foreign.messages[0].id,...batch.messages.map(m=>m.id),randomUUID()];
    await send(token,{...batch,messages:[prompt('No verified overlap')],following_message_ids});
    await send(token,{...batch,messages:[prompt('Still no overlap'),...batch.messages]});
    const end=await raw`SELECT ordinal,content,source_json FROM messages WHERE session_id=${id}
      AND (ordinal<=2 OR ordinal>23) ORDER BY ordinal`;
    expect(end.map(r=>[r.ordinal,r.content,r.source_json])).toEqual([
      [1,'Owner edit',null],[24,'No verified overlap',null],[25,'Still no overlap',null],
    ]);
  });

  it('places 40 earlier messages and long interior gaps before the nearest recorded turns, even on retry',async()=>{
    const {token}=await issue(), data=conversation();
    const turns=Array.from({length:157},(_,i)=>prompt('Turn '+i));
    const saved=[turns[40],turns[92],turns[93],turns[151]];
    const {session_id:id}=await send(token,{...data,messages:saved});
    const original=await rows(id);
    const reviewed=historyPlan(JSON.stringify({...data,messages:turns}));
    const prepare=()=>historyUploadBatches(reviewed,body=>submitHistory(body));
    const first=await prepare();
    expect(first[0].following_message_ids?.[0]).toBe(turns[40].id);
    expect((await submitHistory(first[0])).accepted).toBe(20);
    let accepted=20;
    for (const batch of await prepare()) {
      const result=await submitHistory(batch);
      expect(result.session_id).toBe(id);
      accepted+=result.accepted;
    }
    expect(accepted).toBe(turns.length-saved.length);
    const recorded=()=>raw<Message[]>`SELECT id,ordinal,role,content,provider,source_json AS "sourceJson"
      FROM messages WHERE session_id=${id} ORDER BY ordinal`;
    const all=await recorded();
    expect(transcriptOrder(all).map(m=>m.content)).toEqual(turns.map(m=>m.content));
    expect((await rows(id)).slice(0,saved.length)).toEqual(original);
    expect(all.slice(saved.length).map(m=>m.content)).toEqual(turns.filter(t=>!saved.includes(t)).map(t=>t.content));
    for (const batch of await prepare()) expect((await submitHistory(batch)).accepted).toBe(0);
    expect(await recorded()).toEqual(all);
    expect(await raw`SELECT 1 FROM chatgpt_import_receipts WHERE session_id=${id}`).toHaveLength(turns.length);
  });

  it('checks only supplied positions for the signed-in owner without creating work or exposing identifiers',async()=>{
    const {token}=await issue(), data=conversation();
    const ids=data.messages.map(m=>m.id);
    const query={conversation_id:data.conversation_id,check_message_ids:[randomUUID(),...ids]};
    const empty={ok:true,matched:[]};
    expect(await submitHistory(query)).toEqual(empty);
    expect(await raw`SELECT 1 FROM chatgpt_conversations WHERE conversation_id=${data.conversation_id}::uuid`).toHaveLength(0);
    const {session_id:id}=await send(token,data);
    await send(token,query,400);
    await submitHistory(query,token,401);
    await submitHistory(query,recovery,403);
    await submitHistory(query,admin,403);
    await submitHistory(query,{...owner,csrfValue:'wrong'},403);
    for (const invalid of [{check_message_ids:[]},{check_message_ids:['bad']},{check_message_ids:[ids[0],ids[0].toUpperCase()]},
      {check_message_ids:Array.from({length:65},()=>randomUUID())},{owner_id:'other'},{session_id:id},{messages:data.messages}]) {
      await submitHistory({...query,...invalid},owner,400);
    }
    expect(await submitHistory(query,other)).toEqual(empty);
    expect(await submitHistory({...query,conversation_id:randomUUID()})).toEqual(empty);
    expect(await submitHistory(query)).toEqual({ok:true,matched:[1,2]});
    await raw`UPDATE messages SET content='Owner edit' WHERE session_id=${id} AND ordinal=1`;
    expect(await submitHistory(query)).toEqual({ok:true,matched:[2]});
    await raw`DELETE FROM messages WHERE session_id=${id} AND ordinal=2`;
    expect(await submitHistory(query)).toEqual(empty);
    await raw`UPDATE sessions SET public=true WHERE id=${id}`;
    await submitHistory(query,owner,403);
    await raw`UPDATE sessions SET public=false WHERE id=${id}`;
    await raw`INSERT INTO session_writer_locks(session_id,run_id,owner_key,expires_at)
      VALUES(${id},'history-order','history-writer',now()+interval '1 hour')`;
    await submitHistory(query,owner,409);
  });

  it('shares tool categories across browser and channel imports without retaining arbitrary tool labels in Stats',async()=>{
    if (standalone) return;
    const {token}=await issue(), batch=conversation();
    const tool_calls=['bash','edit','web_search','file_search','image_gen','private.custom'].map(name=>({name}));
    const {session_id:id}=await send(token,{...batch,messages:[{...batch.messages[1],tool_calls}]});
    const rows=await raw`SELECT tool,detail FROM session_stats WHERE session_id=${id} AND kind='tool' ORDER BY sequence`;
    expect(rows.map(r=>r.tool)).toEqual(['exec_command','apply_patch','web','search','image','other']);
    expect(rows.at(-1)?.detail).toBeNull();
  });

  it('enriches legacy receipts in place and never regresses completed calls or duplicates usage',async()=>{
    const {token}=await issue(), batch=conversation(), [question,answer]=batch.messages;
    const {session_id:id}=await send(token,batch);
    await raw`UPDATE sessions SET agent_name='chatgpt' WHERE id=${id}`;
    await raw`DELETE FROM session_stats WHERE session_id=${id}`;
    await raw`UPDATE messages SET external_message_id=${'chatgpt:'+answer.id} WHERE session_id=${id} AND ordinal=2`;
    const [original]=await raw`SELECT id,ordinal FROM messages WHERE session_id=${id} AND ordinal=2`;
    await raw.unsafe(readFileSync('drizzle/072_chatgpt_web_history.sql','utf8'));
    await raw.unsafe(readFileSync('drizzle/072_chatgpt_web_history.sql','utf8'));
    expect((await assignment(id)).agent_name).toBe('chatgpt-web');
    const timestamp='2024-10-12T08:17:11.000Z';
    const initial={...answer,parent_id:question.id,model:'real-model',provider_timestamp:timestamp,
      usage:{input_tokens:12},tool_calls:[{name:'web.search',state:'running'}]};
    const complete={...answer,usage:{output_tokens:4},tool_calls:[{name:'web.search',id:'call:s',state:'complete'}]};
    for (const m of [initial,complete,initial,{...initial,model:'changed'},answer]) {
      expect((await send(token,{...batch,messages:[m]})).accepted).toBe(0);
    }
    const [saved]=await raw`SELECT id,ordinal,metadata_json,base_model,provider_timestamp FROM messages
      WHERE session_id=${id} AND ordinal=2`;
    expect(saved).toMatchObject({...original,provider_timestamp:new Date(timestamp),base_model:'real-model',
      metadata_json:{parent_id:question.id,tool_calls:complete.tool_calls}});
    const [session]=await raw`SELECT last_message_at FROM sessions WHERE id=${id}`;
    expect(session.last_message_at).toEqual(new Date(timestamp));
    if (!standalone) {
      const stats=await raw`SELECT kind,state,input_tokens,output_tokens,total_tokens FROM session_stats
        WHERE session_id=${id} ORDER BY sequence`;
      expect(stats).toHaveLength(2);
      expect(stats[0]).toMatchObject({kind:'message',input_tokens:12,output_tokens:4,total_tokens:null});
      expect(stats[1]).toMatchObject({kind:'tool',state:'complete'});
    }
  });

  it('rejects conflicting call IDs atomically and enriches an alias under the original name',async()=>{
    const {token}=await issue(), batch=conversation(), answer=batch.messages[1];
    const start=1704067200000;
    const call={name:'web.search',id:'call-1',state:'running',start_ms:start};
    const first={...answer,tool_calls:[call]};
    const result={...prompt('Result'),role:'tool',tool_name:call.name,tool_call_id:call.id};
    const {session_id:id}=await submitHistory({...batch,messages:[first,result]});
    const replay=(name:string)=>({...answer,tool_calls:[{name,id:call.id,state:'complete',end_ms:start+500}]});
    const saved=async()=>(await raw`SELECT metadata_json FROM messages WHERE session_id=${id} AND ordinal=1`)[0].metadata_json;
    const recorded=await saved();
    const conflict=await send(token,{...batch,messages:[prompt('New'),replay('web.open')]},409);
    expect(conflict.code).toBe('MESSAGE_CONFLICT');
    for (const other of [{tool_name:'web.open'},{tool_call_id:'different'}]) {
      await send(token,{...batch,messages:[{...result,...other,duration_ms:500}]},409);
    }
    expect(await rows(id)).toHaveLength(2);
    expect(await saved()).toEqual(recorded);
    expect((await send(token,{...batch,messages:[replay('web_search'),{...result,tool_name:'web_search'}]})).accepted).toBe(0);
    expect((await saved()).tool_calls).toEqual([{name:call.name,id:call.id,state:'complete',
      ...(!standalone && {start_ms:start,end_ms:start+500})}]);
    if (!standalone) {
      const stats=await raw`SELECT state,start_ms::text AS start,end_ms::text AS finish FROM session_stats
        WHERE session_id=${id} AND kind='tool'`;
      expect(stats).toEqual([{state:'complete',start:String(start),finish:String(start+500)}]);
    }
  });

  it('keeps tool identity while excluding measurements for an owner with Stats turned off',async()=>{
    const {token}=await issue(other), batch=conversation();
    const call={name:'web.search',state:'complete',duration_ms:3,start_ms:1700000000000};
    const message={...batch.messages[1],model:'original',duration_ms:15,usage:{total_tokens:14},tool_calls:[call]};
    await raw`UPDATE users SET component_preferences='{"contextstats":false}' WHERE id='other'`;
    try {
      const {session_id:id}=await send(token,{...batch,messages:[message]});
      const [saved]=await raw`SELECT metadata_json,base_model FROM messages WHERE session_id=${id}`;
      expect(saved.base_model).toBe('original');
      expect(saved.metadata_json).toEqual({tool_calls:[{name:'web.search',state:'complete'}]});
      expect(await raw`SELECT 1 FROM session_stats WHERE session_id=${id}`).toHaveLength(0);
    } finally {
      await raw`UPDATE users SET component_preferences='{}' WHERE id='other'`;
    }
  });

  it('rejects divergence atomically and preserves independently edited and deleted messages',async()=>{
    const {token}=await issue(), batch=conversation(), [m,n]=batch.messages;
    const next=prompt('Question');
    await send(token,{...batch,messages:[m,{...m,content:'Changed'}]},409);
    await expectNotImported(batch);
    const {session_id:id}=await send(token,{...batch,messages:[m,m,n]});
    expect(await rows(id)).toHaveLength(2);
    for (const conflict of [{...m,content:'Question'},{...n,role:'user'}]) {
      const result=await send(token,{...batch,messages:[next,conflict]},409);
      expect(result.code).toBe('MESSAGE_CONFLICT');
      expect(await rows(id)).toHaveLength(2);
    }
    await raw`UPDATE messages SET content='My edits' WHERE session_id=${id} AND ordinal=1`;
    await raw`DELETE FROM messages WHERE session_id=${id} AND ordinal=2`;
    const retry=await send(token,{...batch,messages:[{...m,model:'new'},{...n,model:'new'},next]});
    expect(retry.accepted).toBe(1);
    expect((await raw`SELECT base_model FROM messages WHERE session_id=${id} AND ordinal=1`)[0].base_model).toBeNull();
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
    await seedTask(raw,'manual','Manually assigned','owner');
    await seedProject(raw,'manual-project','git:repo.test/team/app','Application','owner');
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

  it('serializes competing folder imports, ignores unrelated titles and preserves retired parent tasks',async()=>{
    const first=await issue(), second=await issue(), another=await issue(other);
    const label='Café notes';
    await seedTask(raw,'unrelated',label,'owner');
    const create=(token:string,project_label:string)=>send(token,{...conversation(),title:label,project_label});
    const [a,b]=await Promise.all([create(first.token,label),create(second.token,' CAFE\u0301   NOTES ')]);
    const parent=await assignment(a.session_id);
    expect(parent.parent_id).not.toBe('unrelated');
    expect(parent.parent_owner).toBe('owner');
    expect(parent.title).not.toBe(parent.parent_title);
    expect((await assignment(b.session_id)).parent_id).toBe(parent.parent_id);
    const foreign=await create(another.token,label);
    expect((await assignment(foreign.session_id)).parent_id).not.toBe(parent.parent_id);
    await raw`UPDATE tasks SET completed=true,completed_at=now() WHERE id=${parent.parent_id}`;
    await raw.unsafe(readFileSync('drizzle/073_chatgpt_web_groups.sql','utf8'));
    const fresh=await create(first.token,label);
    const replacement=await assignment(fresh.session_id);
    expect(replacement).toMatchObject({parent_title:label,parent_owner:'owner',grandparent:null});
    expect(replacement.parent_id).not.toBe(parent.parent_id);
    expect((await assignment(a.session_id)).parent_id).toBe(parent.parent_id);
    expect(await raw`SELECT 1 FROM tasks WHERE id=${parent.parent_id} AND completed`).toHaveLength(1);
    const same=await create(second.token,label);
    expect((await assignment(same.session_id)).parent_id).toBe(replacement.parent_id);
  });

  it('keeps an explicit owner mapping and creates private roots for unmapped folders',async()=>{
    const {token}=await issue(), rule=randomUUID(), text='Group by the selected label.';
    await raw`INSERT INTO topics(id,title,owner_user_id) VALUES('study','Study','owner')`;
    await raw`INSERT INTO tasks(id,title,owner_user_id,topic_id) VALUES
      ('study-parent','Mathematics','owner','study'),('fallback','General life','owner',NULL)`;
    await seedAdditionNode(raw,rule,'owner',null,'pcp:global');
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
    expect(await assignment(id)).toMatchObject({parent_owner:'owner',topic_id:topic,task_topic:topic,
      ...(standalone ? {parent_title:'STUDY'} : {parent_id:'study-parent'})});
    expect((await rows(id)).map(r=>r.topic_id)).toEqual([topic,topic,topic]);
    const unknown=await send(token,{...conversation(),project_label:'Study notes'});
    expect(await assignment(unknown.session_id)).toMatchObject({parent_title:'Study notes',
      parent_owner:'owner',grandparent:null,topic_id:null});
    const hidden={...conversation(),project_label_unavailable:true};
    await send(token,{...hidden,project_label:'Study'},400);
    await send(token,{...hidden,project_label_unavailable:false},400);
    const imported=await send(token,hidden);
    expect(imported.accepted).toBe(2);
    const original=await assignment(imported.session_id);
    expect(original).toMatchObject({parent_title:'chat-gpt-web',parent_owner:'owner'});
    await send(token,{...hidden,project_label_unavailable:undefined,project_label:'Study',messages:[prompt()]});
    expect((await assignment(imported.session_id)).parent_id).toBe(original.parent_id);
    const fallback=await send(token,conversation());
    expect(await assignment(fallback.session_id)).toMatchObject({parent_title:'chat-gpt-web',parent_owner:'owner'});
  });

  it('imports for the exact signed-in owner and shares receipts with scoped browser sync', async()=>{
    const {POST} = await import('../src/app/api/v1/chatgpt-import/history/route');
    const data = conversation();
    const submit = (login: Login | string, body:object=data) => POST(web('POST',body,login));
    for (const login of [admin, recovery, {...owner, csrfValue:'wrong'}]) await expectStatus(submit(login), 403);
    await expectStatus(submit(owner, {...data, owner_id:'other'}), 400);
    const {session_id, accepted} = await expectJson(submit(owner), 200, 'private, no-store');
    expect(accepted).toBe(2);
    expect(await assignment(session_id)).toMatchObject({owner_user_id:'owner',parent_title:'chat-gpt-web'});
    const {token,id}=await issue();
    await expectStatus(submit(token), 401);
    expect(await send(token,data)).toMatchObject({session_id,accepted:0});
    expect((await (await submit(other)).json()).session_id).not.toBe(session_id);
    await settings('PATCH',{token_id:id,revoke:true});
  });
});
