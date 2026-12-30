import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  attributes, bodiesSelector, browser, codeSample, confirmHistory, element, id, mainPath, message,
  metadata, origin, panel, setup, textNode, token, tool,
} from './chatgpt-fixture.mjs';

test('runs only in the top-level ChatGPT origin and asks before enabling',()=>{
  for (const options of [{host:'https://chatgpt.com.example.test'},{frame:true}]) {
    const app=browser(options);app.tick();
    assert.equal(app.menus.size,0);
    assert.deepEqual(app.requests,[]);
  }
  const app=browser({config:null});
  app.tick();assert.equal(app.requests.length,0);
  app.action('Open import settings');
  assert.equal(app.tabs.pop(),'https://pcp.trance-0.com/settings#chatgpt-import');
  app.prompts.push('');app.action('Configure');
  assert.deepEqual(app.tabs,['https://pcp.trance-0.com/settings#chatgpt-import']);
  app.prompts.push('wrong-key');app.action('Configure');
  app.prompts.push(token);app.answers.push(false);app.action('Configure');
  app.tick();assert.equal(app.requests.length,0);
  app.prompts.push(token);app.answers.push(true);app.action('Configure');
  app.tick();assert.equal(app.requests.length,1);
  assert.equal(app.state.config.token,token);
  assert.ok(!app.alerts.join(' ').includes(token));
});

test('rejects shared, temporary, signed-out, hidden, streaming and non-conversation pages',()=>{
  for (const path of ['/','/share/'+id(5),'/g/g-p-id/project','/c/invalid','/c/'+id(3)+'/settings']) {
    const app=browser({path}); app.tick(); assert.equal(app.requests.length,0);
  }
  const app=browser({visible:false});app.tick();assert.equal(app.requests.length,0);
  app.location.search='?temporary-chat=true';app.hide(false);app.tick();
  app.location.search='';app.state.account=false;app.render([message(2,'Ordinary conversation')]);app.tick();
  app.state.account=true;app.state.streaming=true;app.change();app.tick();
  assert.equal(app.requests.length,0);
  app.state.streaming=false;app.change();app.tick();assert.equal(app.requests.length,1);
});

test('submits only visible stable turns, with scoped authentication and an explicit project label',()=>{
  const app=browser({path:'/g/g-p-checkout/c/'+id(2)});
  app.state.label='  Billing  ';
  app.render([{...message(1),nodes:[textNode('Question'),element({matches:()=>true,childNodes:[textNode('private')]}),
    element({style:{display:'none'},childNodes:[textNode('hidden')]}),element({tagName:'BR'}),textNode('again')]},
    message(1,'duplicate'),message(2,'Bearer verysecret123','assistant'),
    {...message(3,'private'),hidden:true},message(4,'untrusted','system'),message(5,'untrusted','tool'),
    {...message(6,'unknown body'),unknown:true},{...message(7,'broken'),id:'not-uuid'}]);
  app.tick(1500);assert.equal(app.requests.length,0);
  app.tick();
  const {details,data}=app.requests[0];
  assert.equal(details.url,'https://pcp.trance-0.com/api/v1/agent/chatgpt');
  assert.equal(details.method,'POST');
  assert.equal(details.headers.Authorization,'Bearer '+token);
  assert.equal(details.redirect,'error');assert.equal(details.anonymous,true);
  assert.ok(!details.data.includes(token));
  assert.deepEqual(data,{...metadata(2,2),title:'Checkout',project_label:'Billing',
    messages:[{id:id(1),role:'user',content:'Question\nagain'},
      {id:id(2),role:'assistant',content:'Bearer [credential removed]'}]});
  app.respond();app.change();app.tick();assert.equal(app.requests.length,1);
});

test('syncs explicit projects with missing, hidden or invalid labels without requesting a fallback',()=>{
  for (const label of [null,'    ','x'.repeat(257),'Hidden']) {
    const app=browser({path:'/g/g-p-checkout/c/'+id(2)});
    app.state.label=label;
    app.state.labelHidden=label==='Hidden';
    app.tick();
    assert.deepEqual(app.requests[0].data,{...metadata(2,1),title:'Checkout',project_label_unavailable:true,
      messages:[{id:id(1),role:'user',content:'Question'}]});
  }
  for (const path of [mainPath,'/g/g-custom/c/'+id(2)]) {
    const app=browser({path});app.tick();
    assert.equal(app.requests[0].data.project_label_unavailable,undefined);
  }
});

test('removes bare PCP credentials from titles, labels and visible turns',()=>{
  const app=browser({path:'/g/g-p-checkout/c/'+id(2)});
  const prefixes=['pcpb_', 'pcpc_', 'pcpi_', 'pcpm_', 'pcps_', 'pcp_cgpt_'];
  const values=prefixes.map(prefix=>prefix+'a'.repeat(64));
  app.document.title='Check '+token+' — ChatGPT';
  app.state.label='Study '+values[0];
  app.render([message(1,values.join(' ')),message(2,'_'+token+'_','assistant')]);
  app.tick();
  const {data,details}=app.requests[0];
  assert.equal(data.title,'Check [credential removed]');
  assert.equal(data.project_label,undefined);
  assert.equal(data.project_label_unavailable,true);
  assert.equal(data.messages[0].content,values.map(()=>'[credential removed]').join(' '));
  assert.equal(data.messages[1].content,'_[credential removed]_');
  assert.ok(![...values,token].some(value=>details.data.includes(value)));
  assert.equal(details.headers.Authorization,'Bearer '+token);
});

test('unsettled responses do not leak into another chat or resume after pause and disconnect',()=>{
  const app=browser();
  app.tick(550);app.render([message(1,'changed')]);app.tick(1800);assert.equal(app.requests.length,0);
  app.tick();assert.equal(app.requests.length,1);
  app.navigate('/c/'+id(81));
  assert.ok(app.requests[0].aborted);app.respond();app.tick();
  assert.equal(app.requests.length,1);
  app.render([message(2,'New chat')]);app.tick();assert.equal(app.requests[1].data.conversation_id,id(81));
  app.action('Pause sync');assert.ok(app.requests[1].aborted);
  app.change();app.tick();assert.equal(app.requests.length,2);
  app.action('Resume sync');app.tick();assert.equal(app.requests.length,3);
  app.hide(true);assert.ok(app.requests[2].aborted);
  app.hide(false);app.tick();assert.equal(app.requests.length,4);
  app.remote({token,enabled:false});assert.ok(app.requests[3].aborted);
  app.answers.push(true);app.action('Disconnect');app.tick();
  assert.equal(app.state.config,undefined);
  assert.equal(app.requests.length,4);
});

test('a rejected token pauses, conflicts stop the chat and retryable failures retry the same IDs',()=>{
  const app=browser();app.tick();app.respond(401);
  assert.equal(app.state.config.enabled,false);app.tick(60000);assert.equal(app.requests.length,1);
  app.action('Resume sync');app.tick();app.respond(409);app.change();app.tick(60000);
  assert.equal(app.requests.length,2);
  app.action('Sync this chat now');app.tick();app.respond(503);
  app.tick(4000);assert.equal(app.requests.length,3);
  app.tick(4000);assert.equal(app.requests.length,4);
  assert.deepEqual(app.requests[3].data,app.requests[2].data);
  app.acknowledgeDuplicate(3);
  app.tick(30000);assert.equal(app.requests.length,4);
});

test('sends ordered bounded batches, skips local duplicates and never truncates oversized messages',()=>{
  const app=browser();
  app.render(Array.from({length:23},(_,i)=>message(i,'Hello '+i)));
  app.tick();assert.equal(app.requests[0].data.messages.length,20);
  assert.equal(app.requests[0].data.active_leaf_id,undefined);
  app.respond();app.tick();assert.equal(app.requests[1].data.messages.length,3);
  assert.equal(app.requests[1].data.active_leaf_id,id(22));
  app.respond();app.tick();assert.equal(app.requests.length,2);
  assert.deepEqual(app.requests.flatMap(r=>r.data.messages.map(m=>m.id)),Array.from({length:23},(_,i)=>id(i)));
  app.render([message(40,'字'.repeat(99000)),message(41,'字'.repeat(99000))]);
  app.tick();assert.equal(app.requests[2].data.messages.length,1);
  assert.equal(app.requests[2].data.active_leaf_id,undefined);
  assert.ok(Buffer.byteLength(app.requests[2].details.data)<500*1024);
  app.respond();app.tick();assert.equal(app.requests[3].data.messages[0].id,id(41));
  assert.equal(app.requests[3].data.active_leaf_id,id(41));
  app.respond();app.render([message(42,'x'.repeat(500*1024+1))]);app.tick();
  assert.equal(app.requests.length,4);
});

test('invalid text and oversized UTF-8 or escaped replies stop sync before the next turn',()=>{
  for (const content of ['字'.repeat(171000),'"'.repeat(256000),'bad\ud800','bad\udc00','bad\0']) {
    const app=browser();
    app.render([message(1,'Before'),message(2,content,'assistant'),message(3,'After')]);
    app.tick();
    assert.deepEqual(app.requests[0].data.messages,[{id:id(1),role:'user',content:'Before'}]);
    assert.equal(app.requests[0].data.active_leaf_id,undefined);
    app.respond();app.tick();
    app.assertStatus(/ChatGPT sync stopped/);
    app.change();app.tick(10000);
    assert.equal(app.requests.length,1);
  }
});

test('a rejected first batch never points at the unsent final reply',()=>{
  const turns=Array.from({length:22},(_,i)=>({...message(i+1,'Turn '+i,i%2?'assistant':'user'),turn:i>>1}));
  const app=browser({panels:[panel(id(91),turns)]});
  app.tick();
  assert.equal(app.requests[0].data.messages.length,20);
  assert.equal(app.requests[0].data.active_leaf_id,undefined);
  app.respond(409);app.tick(4000);
  assert.equal(app.requests.length,1);
  app.action('Sync this chat now');app.tick();
  assert.equal(app.requests[1].data.active_leaf_id,undefined);
  app.respond();app.tick();
  assert.deepEqual(app.requests[2].data.messages.map(m=>m.id),[id(21),id(22)]);
  assert.equal(app.requests[2].data.active_leaf_id,id(22));
});

test('retained or remounted shared and temporary turns stay excluded after navigation',()=>{
  for (const path of ['/share/'+id(91),'/']) {
    const app=browser({path});
    if (path==='/') app.location.search='?temporary-chat=true';
    const old=message(10,'Excluded text');
    app.render([old]);app.tick();
    app.location.search='';
    app.navigate('/c/'+id(75));app.tick(5000);
    assert.equal(app.requests.length,0);
    app.render([old,message(11,'New chat')]);app.tick();
    assert.deepEqual(app.requests[0].data.messages,[{id:id(11),role:'user',content:'New chat'}]);
    assert.equal(app.requests[0].data.conversation_id,id(75));
  }
});

test('new chats can render their first message before receiving a conversation URL',()=>{
  for (const path of ['/','/g/g-test','/g/g-p-math/project']) {
    const app=browser({path});
    app.render([message(10,'First message')]);app.tick();
    assert.equal(app.requests.length,0);
    app.navigate('/c/'+id(75));app.tick();
    assert.equal(app.requests[0].data.messages[0].content,'First message');
  }
});

test('old browser titles cannot follow fresh messages into a different conversation',()=>{
  for (const path of [mainPath,'/share/'+id(91)]) {
    const app=browser({path});
    app.document.title='Excluded title';app.render([message(1,'Old chat')]);
    app.navigate('/c/'+id(75));app.render([message(10,'Fresh chat')]);app.tick();
    assert.equal(app.requests[0].data.title,undefined);
    app.respond();
    app.navigate('/c/'+id(76));app.document.title='New title – ChatGPT';
    app.render([message(11,'Another fresh chat')]);app.tick();
    assert.equal(app.requests[1].data.title,'New title');
  }
});

test('untitled conversations never use a generic label or the opening prompt as their title',()=>{
  const opening='Private Café\n  notes';
  for (const title of ['New Chat','  NEW   CHAT — ChatGPT  ','chatgpt','Private Cafe\u0301 notes – ChatGPT']) {
    const app=browser();
    app.document.title=title;
    app.render([message(1,opening),message(2,'Answer','assistant')]);app.tick();
    assert.equal(app.requests[0].data.title,undefined);
    assert.equal(app.requests[0].data.messages[0].content,opening);
    app.respond();
    // The same title can outlive the opening prompt in a virtualized pane.
    app.render([message(3,'Later question')]);app.tick();
    assert.equal(app.requests[1].data.title,undefined);
    assert.equal(app.state.historyReads,0);
  }
});

test('the displayed conversation title takes priority while prompts and folders stay separate',()=>{
  const project='g-p-'+'f'.repeat(32), opening='Sensitive question';
  for (const title of ['New chat',opening,'Meeting notes']) {
    const app=browser({path:'/g/'+project+mainPath,panels:[panel(id(91),[
      message(1,opening),message(2,'Answer','assistant'),
    ])]});
    const node=textNode(title);
    app.document.title=opening+' - ChatGPT';
    app.state.menu=element({firstChild:node,childNodes:[node]});
    app.state.label='Meetings';
    app.tick();
    const {data}=app.requests[0];
    assert.equal(data.title,title==='Meeting notes'?title:undefined);
    assert.equal(data.project_id,project);
    assert.equal(data.project_label,'Meetings');
    assert.equal(data.messages[0].content,opening);
    assert.equal(app.state.historyReads,0);
    app.respond();
    app.state.menu=undefined;
    app.remountPanels([panel(id(91),[message(3,'Another question'),message(4,'Reply','assistant')])]);
    app.tick();
    assert.equal(app.requests[1].data.title,undefined);
  }
});

test('streaming turns and turns past the batch limit stay with the original chat',()=>{
  for (const streaming of [true,false]) {
    const app=browser();
    app.state.streaming=streaming;
    const old=Array.from({length:21},(_,i)=>message(i,'Old chat turn '+i));
    app.render(old);app.tick();
    const initial=streaming?0:1;
    assert.equal(app.requests.length,initial);
    if (!streaming) assert.equal(app.requests[0].data.messages.length,20);
    app.navigate('/c/'+id(75));app.state.streaming=false;app.change();app.tick(5000);
    assert.equal(app.requests.length,initial);
    app.render([old[20],message(22,'New chat')]);app.tick();
    assert.deepEqual(app.requests[initial].data.messages,[{id:id(22),role:'user',content:'New chat'}]);
    app.respond();app.navigate(mainPath);app.render(old);app.tick();
    assert.equal(app.requests.at(-1).data.conversation_id,id(91));
  }
});

test('restoring a frozen page checks for remote pause and disconnect even without a listener event',()=>{
  for (const changed of [undefined,{...setup,enabled:false}]) {
    const app=browser();
    app.leave();app.change();app.navigate(mainPath);app.tick();
    assert.equal(app.requests.length,0);
    app.state.config=changed;app.restore();app.tick();
    assert.equal(app.requests.length,0);
    app.assertStatus(/paused|Not configured/);
    const hidden=browser();
    hidden.hide(true);hidden.state.config=changed;hidden.hide(false);hidden.tick();
    assert.equal(hidden.requests.length,0);
  }
});

test('the final send rechecks storage and a late rejection cannot undo a disconnect or rotation',()=>{
  for (const changed of [undefined,{...setup,enabled:false}, {...setup,token:'pcp_cgpt_'+'a'.repeat(64)}]) {
    const app=browser();app.tick(2000);app.state.config=changed;app.tick(500);
    assert.equal(app.requests.length,0);
    const active=browser();active.tick();active.state.config=changed;active.respond(401);
    assert.equal(active.state.config,changed);
    active.tick();
    if (changed?.enabled) assert.equal(active.requests.at(-1).details.headers.Authorization,'Bearer '+changed.token);
    else assert.equal(active.requests.length,1);
  }
  const app=browser();app.tick(2000);app.state.storageUnavailable=true;app.tick(5000);
  assert.equal(app.requests.length,0);
});

test('initial account, panel and message visibility can settle without a DOM mutation',()=>{
  for (const missing of ['account','panel','turn']) {
    const main=panel(id(91),[message(1,'Question'),message(2,'Answer','assistant')]);
    if (missing==='panel') main.clientHeight=0;
    const app=browser({panels:missing==='panel'?[main]:[]});
    if (missing==='account') app.state.account=false;
    if (missing==='turn') app.state.turns[0].getClientRects=()=>[];
    app.tick(6000);
    assert.equal(app.requests.length,0);
    main.clientHeight=500;
    app.state.account=true;
    app.state.turns[0].getClientRects=()=>[{}];
    app.tick(1600);
    assert.equal(app.requests.length,0);
    app.tick(3000);
    assert.equal(app.requests.length,1);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.id),missing==='panel'?[id(1),id(2)]:[id(1)]);
    app.respond();app.tick(30000);
    assert.equal(app.requests.length,1);
    assert.equal(app.state.historyReads,0);
    assert.deepEqual(app.state.navigations,[]);
  }
});

test('ordinary render checks stop, then a resize or mutation can resume sync',()=>{
  for (const wake of ['resize','change']) {
    const app=browser();app.state.account=false;
    app.tick(20000);
    app.state.account=true;app.tick(60000);
    assert.equal(app.requests.length,0);
    app[wake]();app.tick();
    assert.equal(app.requests.length,1);
  }
});

test('an expired render window does not carry over to the next conversation',()=>{
  const app=browser();app.state.account=false;app.tick(20000);
  app.navigate('/c/'+id(92));
  app.render([message(3,'Next chat')]);app.tick(6000);
  app.state.account=true;app.tick(5000);
  assert.equal(app.requests.length,1);
  assert.equal(app.requests[0].data.conversation_id,id(92));
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.id),[id(3)]);
});

test('late rendering cannot sync after leaving the chat or disabling sync',()=>{
  for (const leave of [
    app=>app.hide(true),app=>app.leave(),app=>app.action('Pause sync'),
    app=>app.navigate('/share/'+id(91)),app=>{app.location.search='?temporary-chat=true';},
  ]) {
    const app=browser();app.state.account=false;app.tick(3000);
    leave(app);app.state.account=true;app.resize();app.tick(30000);
    assert.equal(app.requests.length,0);
    assert.equal(app.state.historyReads,0);
  }
});

test('a CSS-only end to streaming triggers collection without a mutation',()=>{
  const app=browser();app.state.streaming=true;app.tick(6000);
  assert.equal(app.requests.length,0);
  app.state.streaming=false;app.tick(4000);
  assert.equal(app.requests.length,1);
});

test('explicit sync rechecks acknowledged IDs for conflicts without resending unrelated chats',()=>{
  const app=browser();app.tick();app.respond();
  app.navigate('/c/'+id(75));app.render([message(2,'First answer','assistant')]);app.tick();app.respond();
  app.render([message(2,'Changed answer','assistant')]);app.tick();
  assert.equal(app.requests.length,2);
  app.action('Sync this chat now');app.tick();
  assert.equal(app.requests[2].data.messages[0].content,'Changed answer');
  app.respond(409);app.tick(6000);app.assertStatus(/409/);
  app.navigate(mainPath);app.render([message(1,'Question')]);app.tick();
  assert.equal(app.requests.length,3);
});

test('redacts structured credentials in titles, labels and messages before sending',()=>{
  const app=browser({path:'/g/g-p-math/c/'+id(75)});
  app.document.title='{"api_key":"FICTIONAL-VALUE"}';
  app.state.label='{"secret":"FICTIONAL-VALUE"}';
  const aws='AKIA'+'Z'.repeat(16);
  app.render([message(1,JSON.stringify({password:'FICTIONAL "password"',api_key:'FICTIONAL-KEY',name:'Ordinary text'})),
    message(2,"'pwd': 'FICTIONAL value with spaces'\nCLIENT_SECRET=FICTIONAL-PASSWORD!\n"+aws),
    message(3,'postgresql://user:FICTIONAL-PASSWORD@local/db'),
    message(4,'token='+token+'\nAuthorization: Bearer FICTIONAL-PASSWORD')]);
  app.tick();
  const {data,details}=app.requests[0];
  assert.ok(!details.data.includes('FICTIONAL') && !details.data.includes(aws));
  assert.equal(data.title,'{"api_key":"[credential removed]"}');
  assert.equal(data.project_label_unavailable,true);
  assert.equal(JSON.parse(data.messages[0].content).name,'Ordinary text');
  assert.equal(data.messages[2].content,'postgresql://user:[credential removed]@local/db');
  assert.equal(data.messages[3].content,'token=[credential removed]\nAuthorization: [credential removed]');
});

test('captures only supplied model, usage, timing and safe tool activity and never forwards unknown fields',()=>{
  const app=browser();
  app.location.search='?unrelated=private';
  app.state.mainAttributes={'data-conversation-created-at':'2026-01-02T08:00:00+08:00',
    'data-conversation-updated-at':'2026-01-03T00:00:00Z'};
  const start=Date.parse('2026-01-02T00:00:00Z');
  const call={'data-tool-name':'web.search','data-tool-call-id':'call_1','data-tool-state':'complete',
    'data-start-ms':String(start),'data-end-ms':String(start+200),'data-duration-ms':'200',
    'data-tool-arguments':'private'};
  app.render([
    {...message(1,'Question'),attributes:{'data-message-timestamp':String(start/1000),'data-model':'composer model'}},
    {...message(2,'Answer','assistant'),attributes:{
      'data-parent-message-id':id(1),'data-message-model-slug':'sample-model',
      'data-input-tokens':'30','data-cached-tokens':'0','data-output-tokens':'18',
      'data-reasoning-tokens':'8','data-total-tokens':'48','data-duration-ms':'900',
    },times:[tool({datetime:'2026-01-02T00:00:01Z'})],
    tools:[tool(call),tool(call),tool({'aria-label':'Searched the web'}),
      tool({'aria-label':'Search for private'}),tool({'data-tool-name':'private'}),tool({'data-tool-name':'python'},true)]},
  ]);
  app.tick();
  assert.deepEqual(app.requests[0].data,{
    ...metadata(91,2),title:'Checkout',created_at:'2026-01-02T00:00:00.000Z',updated_at:'2026-01-03T00:00:00.000Z',
    messages:[{id:id(1),role:'user',content:'Question',provider_timestamp:'2026-01-02T00:00:00.000Z'},
      {id:id(2),role:'assistant',content:'Answer',parent_id:id(1),model:'sample-model',duration_ms:900,
        provider_timestamp:'2026-01-02T00:00:01.000Z',
        usage:{input_tokens:30,cached_tokens:0,output_tokens:18,reasoning_tokens:8,total_tokens:48},
        tool_calls:[{name:'web.search',id:'call_1',state:'complete',start_ms:start,end_ms:start+200,duration_ms:200},
          {name:'web.search',state:'complete'}]}],
  });
  assert.ok(!app.requests[0].details.data.includes('private'));
});

const subtle = {digest:async (algorithm,data)=>{
  assert.equal(algorithm,'SHA-256');
  return createHash('sha256').update(data).digest();
}};
const flushDigests = ()=>new Promise(resolve=>setImmediate(resolve));

test('a rejected metadata update requires fresh confirmation even for a previously acknowledged message',async()=>{
  const app=browser({subtle}), reply=message(2,'Reply','assistant');
  app.render([reply]);confirmHistory(app);app.tick();app.respond();await flushDigests();
  app.render([{...reply,attributes:{'data-model':'late'}}]);app.tick();await flushDigests();
  assert.equal(app.requests[1].data.active_leaf_id,undefined);
  app.respond(409,1,{code:'MESSAGE_CONFLICT'});
  app.action('Retry paused history sync');app.tick(5000);await flushDigests();
  assert.deepEqual(app.state.navigations,[]);
  assert.deepEqual(app.requests[2].data.messages,app.requests[1].data.messages);
  app.acknowledgeDuplicate(2);app.tick(3000);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
});

async function pendingMetadata() {
  const app=browser({subtle}), reply=message(2,'Reply','assistant');
  const late={...reply,attributes:{'data-model':'late','data-duration-ms':'125'}};
  app.render([reply]);confirmHistory(app);app.tick();app.respond();await flushDigests();
  app.render([late]);app.tick();await flushDigests();
  assert.equal(app.requests[1].data.active_leaf_id,undefined);
  assert.deepEqual(app.requests[1].data.messages,[{id:id(2),role:'assistant',content:'Reply',model:'late',duration_ms:125}]);
  return {app,reply,late};
}

test('a metadata retry needs its own receipt after a failure, timeout or aborted upload',async()=>{
  for (const reason of ['503','timeout','abort','hidden','bad receipt']) {
    const {app}=await pendingMetadata();
    if (reason==='hidden') {
      app.hide(true);
      assert.ok(app.requests[1].aborted);
      app.tick(65000);
      app.hide(false);
    } else if (reason==='timeout') app.tick(30000);
    else if (reason==='abort') app.requests[1].details.onabort();
    else if (reason==='bad receipt') app.respond(200,1,{ok:true,session_id:'synthetic',accepted:2});
    else app.respond(503);
    app.tick(7000);await flushDigests();
    assert.equal(app.requests.length,3,reason);
    assert.equal(app.requests[2].details.data,app.requests[1].details.data);
    app.acknowledgeDuplicate(1);
    app.tick(5000);
    assert.deepEqual(app.state.navigations,[]);
    assert.deepEqual(app.state.tab,{});
    app.acknowledgeDuplicate(2);app.tick(3000);
    assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
  }
});

test('a repeated metadata upload cannot lose fields, change values, or replay edited text',async()=>{
  for (const change of [
    late=>({...late,attributes:{'data-model':'late'}}),
    late=>({...late,attributes:{...late.attributes,'data-duration-ms':'126'}}),
    late=>({...late,text:'Changed'}),
    late=>({...late,role:'user'}),
  ]) {
    const {app,late}=await pendingMetadata();
    app.respond(503);
    app.render([change(late)]);
    app.tick(10000);await flushDigests();
    assert.equal(app.requests.length,2);
    assert.deepEqual(app.state.navigations,[]);
    app.assertStatus(/unconfirmed message update/);
    app.render([late]);
    app.tick(3000);await flushDigests();
    assert.equal(app.requests.length,3);
    assert.equal(app.requests[2].details.data,app.requests[1].details.data);
    app.acknowledgeDuplicate(2);app.tick(3000);
    assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
  }
});

test('missing metadata pauses history and only the previously attempted addition can retry after one minute',async()=>{
  const {app,reply,late}=await pendingMetadata();
  app.respond(503);
  app.render([reply]);
  app.tick(65000);
  app.assertStatus(/History sync paused.*unconfirmed message update.*Retry paused history sync/);
  assert.deepEqual(app.state.navigations,[]);
  assert.equal(app.requests.length,2);
  app.render([late]);
  app.action('Retry paused history sync');
  app.tick();await flushDigests();
  assert.equal(app.requests[2].details.data,app.requests[1].details.data);
  app.acknowledgeDuplicate(2);app.tick(3000);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
});

test('manual sync preserves a pending metadata retry even if unrelated fields appear',async()=>{
  const {app,late}=await pendingMetadata();
  app.render([{...late,attributes:{...late.attributes,'data-total-tokens':'42'}}]);
  app.action('Sync this chat now');
  assert.ok(app.requests[1].aborted);
  app.tick();await flushDigests();
  assert.equal(app.requests.length,3);
  assert.equal(app.requests[2].details.data,app.requests[1].details.data);
  app.acknowledgeDuplicate(1);app.tick(3000);
  assert.deepEqual(app.state.navigations,[]);
  app.acknowledgeDuplicate(2);app.tick(3000);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
});

test('a previously verified metadata retry cannot outlive the chat deadline',async()=>{
  const {app}=await pendingMetadata();
  app.hide(true);
  app.tick(30*60*1000);
  app.hide(false);
  app.acknowledgeDuplicate(1);
  app.tick(5000);await flushDigests();
  assert.match(app.alerts.at(-1),/30-minute deadline/);
  assert.equal(app.requests.length,2);
  assert.deepEqual(app.state.navigations,[]);
  assert.deepEqual(app.state.tab,{});
});

test('the complete JSON request can fill 500 KiB and late metadata must fit too',async()=>{
  const limit=500*1024;
  const body={...metadata(91,2),title:'Checkout',messages:[{id:id(2),role:'assistant',content:'😀"'}]};
  const content=body.messages[0].content+'x'.repeat(limit-Buffer.byteLength(JSON.stringify(body)));
  const reply=message(2,content,'assistant');
  const app=browser({subtle});
  app.render([reply]);app.tick();
  assert.equal(Buffer.byteLength(app.requests[0].details.data),limit);
  assert.equal(app.requests[0].data.messages[0].content,content);
  app.respond();await flushDigests();
  app.render([{...reply,attributes:{'data-model':'字'.repeat(128)}}]);app.tick();await flushDigests();
  assert.equal(app.requests.length,1);
  app.render([{...reply,attributes:{'data-model':'late'}}]);app.tick();await flushDigests();
  assert.deepEqual(app.requests[1].data.messages,[{id:id(2),role:'assistant',content,model:'late'}]);
  assert.equal(app.requests[1].data.active_leaf_id,undefined);
  assert.ok(Buffer.byteLength(app.requests[1].details.data)<=limit);

  const over=browser();
  over.render([{...reply,text:content+'x'}]);over.tick();
  assert.equal(over.requests.length,0);
  over.assertStatus(/import size limit/);
});

test('late metadata rejects lone surrogates even when UTF-8 encoding would match the receipt',async()=>{
  const app=browser({subtle});
  const reply=message(2,'Answer \ufffd','assistant');
  app.render([reply]);app.tick();app.respond();await flushDigests();
  app.render([{...reply,text:'Answer \ud800',attributes:{'data-model':'late'}}]);
  app.tick();await flushDigests();
  assert.equal(app.requests.length,1);
});

test('one stable replay adds only missing metadata to identical redacted text',async()=>{
  const app=browser({subtle});
  const reply={...message(2,'Answer '+token,'assistant'),attributes:{'data-model':'initial'}};
  app.render([reply]);app.tick();app.respond();
  const late={...reply,attributes:{'data-model':'different','data-total-tokens':'25','data-duration-ms':'900'},
    tools:[tool({'data-tool-name':'web.search','data-tool-arguments':'private'}),
      tool({'data-tool-name':'unknown'}),tool({'data-tool-name':'python'},true)]};
  app.render([late]);
  await flushDigests();app.tick(1000);
  assert.equal(app.requests.length,1);
  app.tick(1800);await flushDigests();
  const replay=app.requests[1];
  assert.deepEqual(replay.data.messages,[{id:id(2),role:'assistant',content:'Answer [credential removed]',
    usage:{total_tokens:25},duration_ms:900,tool_calls:[{name:'web.search'}]}]);
  assert.equal(replay.data.active_leaf_id,undefined);
  assert.ok(!replay.details.data.includes('private'));
  app.acknowledgeDuplicate(1);
  app.render([{...late,attributes:{'data-parent-id':id(1)}}]);app.tick(5000);await flushDigests();
  assert.equal(app.requests.length,2);
  assert.deepEqual(app.state.tab,{});
});

test('late metadata cannot replay edited, stale or unverifiable text',async()=>{
  for (const scenario of ['edited','changed role','expired','unsupported','failed']) {
    const app=browser({subtle:scenario==='unsupported'?undefined:
      scenario==='failed'?{digest:async()=>{throw Error('unavailable');}}:subtle});
    const reply=message(2,'Answer','assistant');
    app.render([reply]);app.tick();app.respond();await flushDigests();
    if (scenario==='expired') app.tick(61000);
    app.render([{...reply,role:scenario==='changed role'?'user':'assistant',text:scenario==='edited'?'Edited':'Answer',
      attributes:{'data-parent-id':id(1),'data-model':'late'}}]);
    app.tick(4000);await flushDigests();app.tick(4000);
    assert.equal(app.requests.length,1,scenario);
  }
});

test('navigation during the digest check cancels the metadata replay',async()=>{
  let finish,first=true;
  const app=browser({subtle:{digest:(...args)=>{
    if (first) { first=false;return subtle.digest(...args); }
    return new Promise(resolve=>{finish=()=>resolve(subtle.digest(...args));});
  }}});
  const reply=message(2,'Answer','assistant');
  app.render([reply]);app.tick();app.respond();await flushDigests();
  app.render([{...reply,attributes:{'data-model':'late'}}]);app.tick(4000);
  assert.equal(typeof finish,'function');
  app.navigate('/c/'+id(99));finish();await flushDigests();app.tick(4000);
  assert.equal(app.requests.length,1);
});

test('malformed metadata cannot spoil a valid turn, expose credentials or report invented usage',()=>{
  const app=browser();
  app.state.mainAttributes={'data-conversation-created-at':'2026-02-30T00:00:00Z',
    'data-conversation-updated-at':'yesterday'};
  const invalid=[
    {'data-total-tokens':'-1'},
    {'data-output-tokens':'2','data-reasoning-tokens':'3'},
    {'data-cached-tokens':'4','data-input-tokens':'2'},
    {'data-output-tokens':'4','data-input-tokens':'2','data-total-tokens':'3'},
    {'data-total-tokens':'3','data-cached-tokens':'1','data-reasoning-tokens':'4'},
  ];
  app.render(invalid.map((usage,i)=>({...message(10+i,'Answer','assistant'),attributes:{
    ...usage,'data-duration-ms':'2678400001','data-model':token,
    'data-parent-id':id(10+i),'data-message-timestamp':'2026-01-01T01:00:00',
  },times:[tool({datetime:'2026-01-01T01:00:00Z'},true)]})));
  app.tick();
  assert.deepEqual(app.requests[0].data,{
    ...metadata(91,14),title:'Checkout',
    messages:invalid.map((_,i)=>({id:id(10+i),role:'assistant',content:'Answer'})),
  });
  app.respond();
  app.render([{...message(30,'More','assistant'),tools:Array.from({length:80},()=>tool({
    'data-tool-name':'web','data-tool-call-id':token,'data-tool-state':'private',
  }))}]);
  app.tick();
  assert.deepEqual(app.requests[1].data.messages[0].tool_calls,Array.from({length:64},()=>({name:'web'})));
});

test('modern ChatGPT imports the matching main pane, final response and breadcrumb only',()=>{
  const project='g-p-'+'f'.repeat(32);
  const turns=[message(1,'Question'),
    {...message(2,'Answer','assistant'),tools:[tool({'aria-label':'Searched the web'})]},
    {...message(3,'Hidden','assistant'),hidden:true},
    {...message(4,'Mismatched','assistant'),selection:id(999)}];
  const app=browser({path:'/g/'+project+'-not-the-name'+mainPath,panels:[
    panel('a'.repeat(50),[message(8,'Other pane','assistant')]),
    panel(id(91),[message(7,'Hidden pane','assistant')],{hidden:true}),
    panel(id(91),turns),
  ]});
  const title=textNode('First conversation');
  app.state.menu=element({firstChild:title,childNodes:[title]});
  app.state.breadcrumb=element({getAttribute:attributes({'aria-label':'Project actions for Billing'})});
  app.tick();
  assert.deepEqual(app.requests[0].data,{
    ...metadata(91,2),project_id:project,project_label:'Billing',title:'First conversation',
    messages:[{id:id(1),role:'user',content:'Question'},
      {id:id(2),role:'assistant',content:'Answer',tool_calls:[{name:'web.search',state:'complete'}]}],
  });
  app.respond();app.change();app.tick();
  assert.equal(app.requests.length,1);
  app.navigate('/g/g-p-'+id(33)+'-another/c/'+id(93));app.tick();
  assert.equal(app.requests.length,1);
  app.remountPanels([panel(id(93),[message(30,'New','assistant')])]);app.tick(6000);
  assert.equal(app.requests[1].data.project_id,'g-p-'+id(33));
  assert.equal(app.requests[1].data.project_label_unavailable,true);
  assert.equal(app.requests[1].data.title,undefined);
});

test('assistant code stays identical across editor hydration, acknowledgements and explicit rechecks',()=>{
  const code=('  if (ready) {\n\treturn "'+token+'";\n  }').padEnd(7814,' ')+'\n\n';
  const short='    print("hello")  ';
  function layout(hydrated) {
    const sample=value=>codeSample(value,{hydrated,action:'Copy code to clipboard'});
    return [panel(id(91),[
      {...message(1,'','assistant'),localFinal:true,nodes:[
        textNode('  Before'),sample(code),textNode('Between'),sample(short),textNode('After  ')]},
      {...message(2,'','assistant'),localFinal:true,nodes:[sample('\tindented\n  \n')]},
      {...message(3,'','assistant'),localFinal:true,nodes:[sample(short)]},
    ])];
  }
  const app=browser({panels:layout(false)});
  app.tick(600);
  app.remountPanels(layout(true));app.tick(1900);
  assert.equal(app.requests.length,1);
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),[
    'Before\n'+code.replace(token,'[credential removed]')+'Between\n'+short+'\nAfter',
    '\tindented\n  \n',short,
  ]);
  assert.ok(!app.requests[0].details.data.includes(token));
  app.respond();
  app.remountPanels(layout(false));app.tick();
  assert.equal(app.requests.length,1);
  app.action('Sync this chat now');app.tick();
  assert.deepEqual(app.requests[1].data,app.requests[0].data);
});

test('hidden or unrelated copy attributes are ignored and incomplete visible editors wait for verification',()=>{
  const render=options=>[panel(id(91),[{...message(1,'','assistant'),localFinal:true,
    nodes:[textNode('Visible'),codeSample('Unverified source',{hydrated:true,untrusted:true,...options})]}])];
  for (const options of [{hidden:true},{nonCode:true}]) {
    const app=browser({panels:render(options)});app.tick();
    assert.equal(app.requests[0].data.messages[0].content,'Visible');
  }
  for (const options of [{hiddenButton:true},{foreign:true},{action:'Copy link'},{action:'Copy code link'},
    {extraCopy:true},{extraCopy:true,hydrated:false},
    {language:false,markdownCopy:true,hiddenButton:true},{language:false,markdownCopy:true,hydrated:false,foreign:true}]) {
    const app=browser({panels:render(options)});app.tick(5000);
    assert.deepEqual(app.requests,[]);
    app.assertStatus(/complete code block/);
    app.remountPanels(render({untrusted:false}));app.tick(3500);
    assert.equal(app.requests[0].data.messages[0].content,'Visible\nUnverified source');
  }
});

test('Markdown copy blocks without a language omit the toolbar before and after hydration',()=>{
  const code='  first\nsecond   ';
  const layout=hydrated=>[panel(id(91),[{...message(1,'','assistant'),localFinal:true,nodes:[
    textNode('Before'),codeSample(code,{hydrated,language:false,markdownCopy:true}),textNode('After'),
  ]}])];
  const app=browser({panels:layout(false)});
  app.tick(600);app.remountPanels(layout(true));app.tick(1900);
  assert.equal(app.requests.length,1);
  assert.equal(app.requests[0].data.messages[0].content,'Before\n'+code+'\nAfter');
  app.respond();
  app.state.panels=layout(false);app.action('Sync this chat now');app.tick();
  assert.deepEqual(app.requests[1].data,app.requests[0].data);
});

test('an annotated preview never establishes the reply ID, even when its search IDs agree',()=>{
  for (const other of [id(2),id(42)]) {
    const user={...message(1,'Question'),turn:1};
    const preview={...message(2,'Partial','assistant'),annotated:true,turn:1,
      ownerAttributes:{'data-chatgpt-search-message-ids':id(2)+' '+other}};
    const complete={...message(2,'Full answer','assistant'),localFinal:true,turn:1};
    const app=browser({panels:[panel(id(91),[user,preview])]});
    app.tick(5500);
    assert.deepEqual(app.requests,[]);
    app.assertStatus(/loading a final assistant reply/);
    app.state.panels=[panel(id(91),[user,{...complete,selection:id(42)}])];
    app.tick(2500);
    assert.deepEqual(app.requests,[]);
    // Hydration can finish without a mutation observed by the userscript.
    app.state.panels=[panel(id(91),[user,complete,{...preview,hidden:true},{...preview,final:false}])];
    app.tick(3500);
    assert.deepEqual(app.requests[0].data.messages,[
      {id:id(1),role:'user',content:'Question'},{id:id(2),role:'assistant',content:'Full answer'},
    ]);
    assert.equal(app.requests[0].data.active_leaf_id,id(2));
    const wrong=browser({panels:[panel(id(91),[user,complete,{...preview,conversation:id(44)}])]});
    wrong.tick(5000);
    assert.deepEqual(wrong.requests,[]);
  }
});

for (const [shape,second] of [['distinct search IDs',id(41)],['a repeated response ID',id(2)]]) {
  test('a final body without a selection message ID verifies its owner with '+shape,()=>{
    const ids=[id(2).toUpperCase(),second,id(43)];
    const reply={...message(2,'Final answer','assistant'),turn:1,localFinal:true,selection:null,searchIds:ids.join(' ')};
    const layout=overrides=>[panel(id(91),[{...message(1,'Prompt'),turn:1},{...reply,...overrides}])];
    const app=browser({panels:layout({})});
    app.tick();
    assert.deepEqual(app.requests[0].data.messages,[
      {id:id(1),role:'user',content:'Prompt'},{id:id(2),role:'assistant',content:'Final answer'},
    ]);
    assert.equal(app.requests[0].data.active_leaf_id,id(2));
    assert.equal(app.state.panels[0].scrollTop,300);
    for (const invalid of [{searchIds:undefined},{searchIds:id(2)},{searchIds:[id(41),id(42),id(43)].join(' ')},
      {searchIds:[id(2),second,id(2)].join(' ')},{searchIds:[id(2),second,second].join(' ')},
      {searchIds:[id(2),'invalid',id(43)].join(' ')},
      {searchIds:[id(41),id(2),id(43)].join(' ')},{searchIds:[...ids,id(45)].join(' ')},{searchIds:ids.join('\t')},
      {extraBody:true},{foreignBody:true},{extraSelection:true},{nestedGroup:true},
      {foreignTurn:true},{foreignSelection:true},{hiddenSelection:true},{conversation:id(41)},{selection:id(43)},{selection:''}]) {
      const blocked=browser({panels:layout(invalid)});
      blocked.tick(5000);
      assert.deepEqual(blocked.requests,[]);
    }
    const shared=browser({path:'/share/'+id(91),panels:[panel(id(91),[reply])]});
    shared.state.panels=[panel(id(91),[{...reply}])];
    shared.navigate(mainPath);shared.tick(5000);
    assert.deepEqual(shared.requests,[]);
  });
}

test('a visible prompt must have one verified ID before ordinary sync can send its answer',()=>{
  const turns=[{...message(1,'Prompt'),turn:1},{...message(2,'Answer','assistant'),turn:1}];
  const legacy=browser();
  legacy.render([{role:'user',text:'Waiting'},turns[1]]);legacy.tick(5000);
  assert.deepEqual(legacy.requests,[]);
  legacy.render(turns);legacy.tick(4000);
  assert.deepEqual(legacy.requests[0].data.messages.map(m=>m.id),[id(1),id(2)]);
  for (const searchIds of ['',id(1)+' '+id(3),'invalid']) {
    const main=panel(id(91),[{...turns[0],searchIds},turns[1]]);
    const app=browser({panels:[main]});
    app.tick(5000);
    assert.deepEqual(app.requests,[]);
    assert.equal(main.scrollTop,300);
    app.assertStatus(/unique message ID/);
    app.state.panels=[panel(id(91),turns)];
    app.tick(4000);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.id),[id(1),id(2)]);
  }
});

test('a turn clock applies only to its first user bubble and never overrides a message time',()=>{
  const date='2026-01-02T00:00:00.000Z', direct='2026-01-03T00:00:00.000Z';
  const clock=tool({datetime:date});
  const app=browser({panels:[panel(id(91),[
    {...message(1,'A'),turn:1,before:[tool({datetime:'yesterday'}),clock]},
    {...message(2,'B','assistant'),turn:1},
    {...message(3,'C'),turn:1,before:[clock]},
    {...message(4,'D','assistant'),turn:1,times:[tool({datetime:direct})]},
    {...message(5,'E'),turn:2,before:[clock],attributes:{'data-message-timestamp':direct}},
    {...message(6,'F'),turn:3,before:[tool({datetime:date},true)]},
    {...message(7,'Hidden'),turn:4,before:[clock],hidden:true},
    {...message(8,'G'),turn:4},
    {...message(9,'H'),turn:5},
    {...message(10,'I','assistant'),turn:5,before:[clock]},
  ])]});
  app.tick();
  assert.deepEqual(app.requests[0].data.messages.map(m=>[m.id,m.provider_timestamp]),[
    [id(1),date],[id(2),undefined],[id(3),undefined],[id(4),direct],[id(5),direct],
    [id(6),undefined],[id(8),undefined],[id(9),undefined],[id(10),undefined],
  ]);
});

test('activity outside a transcript stays with its own visible reply and excludes private controls',()=>{
  const web=tool({'aria-label':'Searched the web','data-tool-call-id':'call_1','data-tool-arguments':'private'});
  const messageTranscript=element({querySelector:key=>key===bodiesSelector?element():null});
  const ignored=selector=>({...tool({'aria-label':'Ran code'}),closest:key=>key.includes(selector)?messageTranscript:null});
  const activity={...tool({'aria-label':'Searched files'}),closest:key=>key==='[data-transcript-key]'?element():null};
  const app=browser({panels:[
    panel(id(92),[{...message(50,'Other pane','assistant'),turn:1,before:[web]}]),
    panel(id(91),[
      {...message(1,'A'),turn:1},
      {...message(2,'B','assistant'),turn:1,before:[web,activity,ignored('[data-reasoning]'),ignored('.markdown'),
        ignored('[data-turn-key]'),ignored('[data-app-action-timeline-scroll]'),ignored('[data-transcript-key]'),
        tool({'aria-label':'Searched files'},true),tool({'aria-label':'Searched the web for private'})],
        tools:[web,tool({'aria-label':'Analyzed data'}),ignored('[data-tool-name]'),ignored('[data-transcript-key]')]},
      {...message(3,'C'),turn:1,before:[web]},
      {...message(4,'D','assistant'),turn:1,before:[tool({'aria-label':'Created image'})]},
      {...message(5,'Hidden','assistant'),turn:1,before:[web],hidden:true},
      {...message(6,'E','assistant'),turn:1},
      {...message(7,'F','assistant'),turn:2},
    ]),
  ]});
  app.tick();
  assert.deepEqual(app.requests[0].data.messages.map(m=>[m.id,m.tool_calls]),[
    [id(1),undefined],
    [id(2),[{name:'web.search',state:'complete',id:'call_1'},{name:'file_search',state:'complete'},
      {name:'code_interpreter',state:'complete'}]],
    [id(3),undefined],[id(4),[{name:'image_gen',state:'complete'}]],
    [id(6),undefined],[id(7),undefined],
  ]);
  assert.ok(!app.requests[0].details.data.includes('private'));
});

test('ambiguous, mismatched, hidden and streaming panes cannot fall back to unrelated messages',()=>{
  const turns=[message(1,'Question'),message(2,'Answer','assistant')];
  for (const panels of [
    [panel(id(42),turns)], [panel(id(91),turns,{hidden:true})],
    [panel(id(91),turns),panel(id(91),turns)], [panel(id(91),turns,{streaming:true})],
    [panel(id(91),[turns[0]])],
  ]) {
    const app=browser({panels});app.tick(6000);
    assert.equal(app.requests.length,0);
  }
});

test('an empty final response never claims an active branch or submits a blank assistant message',()=>{
  const app=browser({panels:[panel(id(91),[message(1,'Question'),message(2,'','assistant')])]});
  app.tick();
  assert.deepEqual(app.requests[0].data.messages,[{id:id(1),role:'user',content:'Question'}]);
  assert.equal(app.requests[0].data.active_leaf_id,undefined);
  app.respond();app.tick();
  assert.equal(app.requests.length,1);
  app.remountPanels([panel(id(91),[message(1,'Question'),message(2,'Final','assistant')])]);app.tick();
  assert.deepEqual(app.requests[1].data.messages,[{id:id(2),role:'assistant',content:'Final'}]);
  assert.equal(app.requests[1].data.active_leaf_id,id(2));
});

test('modern turns retained after a temporary or shared view stay excluded',()=>{
  const app=browser({path:'/share/'+id(91),panels:[panel(id(91),[message(1,'Hidden','assistant')])]});
  app.navigate(mainPath);app.tick();
  assert.equal(app.requests.length,0);
  app.remountPanels([panel(id(91),[message(1,'Hidden','assistant'),message(2,'New','assistant')])]);app.tick();
  assert.deepEqual(app.requests[0].data.messages,[{id:id(2),role:'assistant',content:'New'}]);
});

test('only a confirmed visible tail updates the active branch, including a return to a known branch',()=>{
  const turns=[message(1,'Question'),message(2,'Answer','assistant')];
  const app=browser({panels:[panel(id(91),turns,{atEnd:false})]});
  app.tick();
  assert.equal(app.requests[0].data.active_leaf_id,undefined);
  app.respond();
  for (const leaf of [2,3,2]) {
    app.remountPanels([panel(id(91),[turns[0],message(leaf,'Answer','assistant')])]);app.tick();
    assert.equal(app.requests.at(-1).data.active_leaf_id,id(leaf));
    assert.deepEqual(app.requests.at(-1).data.messages.map(m=>m.id),[id(leaf)]);
    app.respond();
  }
  app.tick();assert.equal(app.requests.length,4);
});
