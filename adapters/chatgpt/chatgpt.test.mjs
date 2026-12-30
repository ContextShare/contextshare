import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script, createContext } from 'node:vm';

const source = readFileSync(new URL('./contextshare-chatgpt.user.js',import.meta.url),'utf8');
const adapter = new Script(source);
const token = 'pcp_cgpt_'+'e'.repeat(64);
const origin = 'https://chatgpt.com';
const id = n=>'a654d321-8765-4567-9876-'+String(n).padStart(12,'0');
const mainPath = '/c/'+id(91);
const setup = {token,enabled:true};
const message = (number,text,role='user')=>({id:id(number),text,role});

function element(options={}) {
  return {
    nodeType:1, tagName:'DIV', childNodes:[], getClientRects:()=>[{}],
    closest:()=>null, matches:()=>false, parentElement:{closest:()=>null}, ...options,
  };
}
const textNode = text=>({nodeType:3,nodeValue:text});
function turn(data) {
  const root=element({
    getAttribute:key=>key==='data-message-id'?data.id:data.role,
    getClientRects:()=>data.hidden?[]:[{}],
  });
  const part=element({closest:selector=>selector.startsWith('[data-message-author-role]')?root:null,
    childNodes:data.nodes ?? [textNode(data.text)]});
  root.querySelectorAll=selector=>data.unknown || (selector==='.markdown')!==(data.role==='assistant') ? []:[part];
  return root;
}

function browser({config=setup,path=mainPath,host=origin,frame=false,visible=true}={}) {
  const prompts=[], answers=[], alerts=[], tabs=[], menus=new Map(), timers=new Map(), requests=[], events={};
  let counter=0, listener, records, watch, now=1000;
  const state={account:true,streaming:false,turns:[turn(message(1,'Question'))],label:null,config};
  const main=element({querySelectorAll:selector=>selector==='[data-message-author-role][data-message-id]' ?
    state.turns : state.streaming?[element()]:[]});
  const titleElement={firstChild:textNode('Checkout – ChatGPT')};
  const document={
    hidden:!visible,body:element(),
    get title(){return titleElement.firstChild.nodeValue;},
    set title(value){titleElement.firstChild=textNode(value);},
    querySelector:selector=>selector==='main'?main:selector==='title'?titleElement:
      state.label && selector.startsWith('header a[href=')?element({childNodes:[textNode(state.label)],getClientRects:()=>state.labelHidden?[]:[{}]}):null,
    querySelectorAll:()=>state.account?[element()]:[],
    addEventListener:(type,fn)=>{events[type]=fn;},
  };
  const window={addEventListener:document.addEventListener,
    alert:text=>alerts.push(text),confirm:()=>answers.shift(),prompt:()=>prompts.shift() ?? null};
  window.top=frame?{}:window;
  const location={origin:host,pathname:path,search:''};
  const context = createContext({
    window,location,document,TextEncoder,URLSearchParams,Date:{now:()=>now},
    getComputedStyle:node=>({display:'block',visibility:'visible',opacity:'1',...node.style}),
    MutationObserver:class {
      constructor(fn){this.fn=fn;}
      observe(){records=this.fn;}
      disconnect(){records=undefined;}
    },
    GM_getValue:()=>{if (state.storageUnavailable) throw Error('storage unavailable');return state.config;},
    GM_setValue:(_key,v)=>{state.config=v;}, GM_deleteValue:()=>{state.config=undefined;},
    GM_addValueChangeListener:(_key,fn)=>{listener=fn;},
    GM_openInTab:url=>tabs.push(url),
    GM_registerMenuCommand:(name,fn)=>{const key=++counter;menus.set(key,{name,fn});return key;},
    GM_unregisterMenuCommand:key=>menus.delete(key),
    GM_xmlhttpRequest:details=>{
      const sent={details,data:JSON.parse(details.data)};
      requests.push(sent);
      return {abort:()=>{sent.aborted=true;details.onabort();}};
    },
    setTimeout:(fn,delay)=>{const key=++counter;timers.set(key,{fn,at:now+delay});return key;},
    clearTimeout:key=>timers.delete(key),
    setInterval:fn=>{watch=fn;}, clearInterval:()=>{watch=undefined;},
  });
  adapter.runInContext(context);
  function tick(duration=2500) {
    const until=now+duration;
    for (let i=0;i<100;i++) {
      const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
      if (!next || next[1].at>until) { now=until; return; }
      now=next[1].at;timers.delete(next[0]);next[1].fn();
    }
    assert.fail('runaway timer');
  }
  function respond(status=200,index=requests.length-1,result) {
    const {details,data}=requests[index];
    details.onload({status,finalUrl:details.url,
      response:result ?? {ok:true,session_id:'synthetic',accepted:data.messages.length}});
  }
  return {state,document,location,tick,respond,prompts,answers,alerts,tabs,requests,menus,
    action:label=>[...menus.values()].find(m=>m.name==='ContextShare · '+label).fn(),
    render:turns=>{state.turns=turns.map(turn);records?.([{type:'childList'}]);},
    change:()=>records?.([{type:'characterData'}]),navigate:path=>{location.pathname=path;watch?.();},
    hide:hidden=>{document.hidden=hidden;events.visibilitychange();},
    leave:()=>events.pagehide({persisted:true}),restore:()=>events.pageshow({persisted:true}),
    remote:value=>{const old=state.config;state.config=value;listener('test',old,value,true);}};
}

test('runs only in the top-level ChatGPT origin and asks before enabling',()=>{
  for (const options of [{host:'https://chatgpt.com.example.test'},{frame:true}]) {
    const app=browser(options);app.tick();
    assert.equal(app.menus.size,0);
    assert.deepEqual(app.requests,[]);
  }
  const app=browser({config:null});
  app.tick();assert.equal(app.requests.length,0);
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
  assert.deepEqual(data,{conversation_id:id(2),title:'Checkout',project_label:'Billing',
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
    assert.deepEqual(app.requests[0].data,{conversation_id:id(2),title:'Checkout',project_label_unavailable:true,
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
  app.respond(200,3,{ok:true,session_id:'synthetic',accepted:0});
  app.tick(30000);assert.equal(app.requests.length,4);
});

test('sends ordered bounded batches, skips local duplicates and never truncates oversized messages',()=>{
  const app=browser();
  app.render(Array.from({length:23},(_,i)=>message(i,'Hello '+i)));
  app.tick();assert.equal(app.requests[0].data.messages.length,20);
  app.respond();app.tick();assert.equal(app.requests[1].data.messages.length,3);
  app.respond();app.tick();assert.equal(app.requests.length,2);
  assert.deepEqual(app.requests.flatMap(r=>r.data.messages.map(m=>m.id)),Array.from({length:23},(_,i)=>id(i)));
  app.render([message(40,'字'.repeat(99000)),message(41,'字'.repeat(99000))]);
  app.tick();assert.equal(app.requests[2].data.messages.length,1);
  assert.ok(Buffer.byteLength(app.requests[2].details.data)<500*1024);
  app.respond();app.tick();assert.equal(app.requests[3].data.messages[0].id,id(41));
  app.respond();app.render([message(42,'x'.repeat(100001))]);app.tick();
  assert.equal(app.requests.length,4);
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
    app.action('Status');assert.match(app.alerts.at(-1),/paused|Not configured/);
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
  app.respond(409);app.tick(6000);app.action('Status');
  assert.match(app.alerts.at(-1),/409/);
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
