import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  attributes, batchCommand, bodiesSelector, browser, codeSample, element, historyLink, id, mainPath,
  mathSample, message, origin, panel, setup, textNode, token,
} from './chatgpt-fixture.mjs';

test('a final transcript remounting during acknowledgement prevents premature history navigation',()=>{
  const user={...message(1,'Question'),turn:1};
  const reply={...message(2,'Finished','assistant'),turn:1,localFinal:true};
  const main=panel(id(91),[user,reply],{atEnd:false});
  main.scrollHeight=main.clientHeight;
  const app=browser({panels:[main]});
  app.state.history=[historyLink('/c/'+id(50)),historyLink(mainPath)];
  app.answers.push(true);app.action(batchCommand);
  app.tick();app.respond();app.tick(600);
  app.state.panels=[panel(id(91),[user,{...reply,text:'Loading',annotated:true}])];
  app.change();app.tick(5000);
  assert.deepEqual(app.state.navigations,[]);
  assert.equal(app.requests.length,1);
  app.state.panels=[main];app.change();app.tick(3500);
  assert.equal(app.requests.length,1);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
});

test('confirmed history pauses on an ambiguous prompt before scrolling and remains cancellable',()=>{
  for (const cancel of [false,true]) {
    const turns=[{...message(1,'Prompt'),turn:1},{...message(2,'Answer','assistant'),turn:1}];
    const main=panel(id(91),[{...turns[0],searchIds:id(1)+' '+id(3)},turns[1]]);
    const app=browser({panels:[main]});
    app.state.history=[historyLink('/c/'+id(50)),historyLink(mainPath)];
    app.answers.push(true);app.action(batchCommand);app.tick(4000);
    assert.equal(main.scrollTop,300);
    assert.deepEqual(app.requests,[]);
    app.action('Status');assert.match(app.alerts.at(-1),/unique message ID/);
    if (cancel) app.action('Cancel history sync');
    app.tick(32000);
    assert.deepEqual(app.requests,[]);
    assert.deepEqual(app.state.navigations,[]);
    assert.deepEqual(app.state.tab,{});
    if (!cancel) assert.match(app.alerts.at(-1),/History sync stopped.*unique message ID/);
  }
});

test('history waits for a legacy prompt with no message ID before sending the reply',()=>{
  const app=browser();
  app.render([{role:'user',text:'Waiting'},message(2,'Answer','assistant')]);
  app.state.history=[historyLink('/c/'+id(50)),historyLink(mainPath)];
  app.answers.push(true);app.action(batchCommand);app.tick(4000);
  assert.deepEqual(app.requests,[]);
  assert.deepEqual(app.state.navigations,[]);
  app.render([message(1,'Prompt'),message(2,'Answer','assistant')]);app.tick(3000);
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.id),[id(1),id(2)]);
  app.respond();app.tick(3000);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
});

for (const [shape,second] of [['distinct search IDs',id(3)],['a repeated response ID',id(2)]]) {
  test('history filters hidden replies, reasoning and secrets with '+shape,()=>{
    const reply={...message(2,'','assistant'),turn:1,selection:null,searchIds:[id(2),second,id(4)].join(' '),
      nodes:[textNode('Final '+token),element({matches:key=>key.includes('[data-reasoning]'),childNodes:[textNode('private')]})]};
    const main=panel(id(91),[{...message(1,'Question'),turn:1},reply,
      {...message(5,'Other branch','assistant'),turn:1,hidden:true}],{atEnd:false});
    main.scrollHeight=main.clientHeight;
    const app=browser({panels:[main]});
    app.state.history=[historyLink('/c/'+id(50)),historyLink(mainPath)];
    app.answers.push(true);app.action(batchCommand);app.tick(3000);
    assert.deepEqual(app.requests[0].data.messages,[
      {id:id(1),role:'user',content:'Question'},{id:id(2),role:'assistant',content:'Final [credential removed]'},
    ]);
    assert.deepEqual(app.state.navigations,[]);
    app.respond();app.tick(3000);
    assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
  });
}

test('history requires a receipt for a middle turn seen during the probe or only while uploading',()=>{
  function layout(middle) {
    const turns=[1,...(middle?[2]:[]),3].flatMap(turn=>[
      {...message(turn*2-1,'Prompt '+turn),turn},{...message(turn*2,'Answer '+turn,'assistant'),turn},
    ]);
    const main=panel(id(91),turns,{atEnd:false});
    main.scrollHeight=main.clientHeight;
    return main;
  }
  for (const scenario of ['probe','upload','missing']) {
    const app=browser({panels:[layout(scenario!=='upload')]});
    app.state.history=[historyLink('/c/'+id(50)),historyLink(mainPath)];
    app.answers.push(true);app.action(batchCommand);app.tick(100);
    app.state.panels=[layout(false)];app.change();app.tick(3000);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.id),[id(1),id(2),id(5),id(6)]);
    if (scenario==='upload') {
      app.state.panels=[layout(true)];app.change();
      app.state.panels=[layout(false)];app.change();
    }
    if (scenario==='missing') app.respond();
    else acknowledgeOrder(app);
    app.tick(5200);
    assert.deepEqual(app.state.navigations,[]);
    assert.deepEqual(app.state.tab,{});
    if (scenario!=='missing') {
      app.state.panels=[layout(true)];app.change();app.tick(3500);
      assert.deepEqual(app.requests[1].data.messages.map(m=>m.id),[id(3),id(4)]);
      assert.deepEqual(app.requests[1].data.following_message_ids,[id(5)]);
      assert.deepEqual(app.state.navigations,[]);
      acknowledgeOrder(app);app.tick(4000);
      assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
    } else {
      app.tick(32000);
      assert.match(app.alerts.at(-1),/History sync stopped.*previously visible messages/);
      assert.deepEqual(app.state.navigations,[]);
      assert.equal(app.requests.length,1);
    }
  }
});

test('an unverified body that vanishes during upload must return in its own turn and role',()=>{
  function layout(extra) {
    const main=panel(id(91),[
      {...message(1,'First'),turn:1},
      {...message(2,'Reply','assistant'),turn:1},
      ...(extra?[{turn:1,...extra}]:[]),
      {...message(5,'Last'),turn:2},
      {...message(6,'Final','assistant'),turn:2},
    ],{atEnd:false});
    main.scrollHeight=main.clientHeight;
    return main;
  }
  const prompt=message(3,'Another prompt'), reply=message(4,'Another reply','assistant');
  for (const [preview,complete] of [
    [{...prompt,searchIds:id(3)+' '+id(7)},prompt],
    [{...reply,selection:id(7)},reply],
    [{...reply,annotated:true},reply],
    [{...prompt,searchIds:''},null],
  ]) {
    const app=browser({panels:[layout()]});
    app.state.history=[historyLink('/c/'+id(50)),historyLink(mainPath)];
    app.answers.push(true);app.action(batchCommand);app.tick(3000);
    assert.equal(app.requests.length,1);
    app.state.panels=[layout(preview)];app.change();
    app.state.panels=[layout()];app.change();
    acknowledgeOrder(app);app.tick(5200);
    assert.deepEqual(app.state.navigations,[]);
    assert.equal(app.requests.length,1);
    if (!complete) {
      app.tick(32000);
      assert.match(app.alerts.at(-1),/History sync stopped.*previously visible messages/);
      assert.deepEqual(app.state.navigations,[]);
      continue;
    }
    app.state.panels=[layout(complete)];app.change();app.tick(4000);
    assert.deepEqual(app.requests[1].data.messages.map(m=>m.id),[complete.id]);
    assert.deepEqual(app.requests[1].data.following_message_ids,[id(5)]);
    assert.deepEqual(app.state.navigations,[]);
    acknowledgeOrder(app);app.tick(4000);
    assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
  }
});

test('history needs separate confirmation, bounds links to chat routes and saves no secrets or transcript',()=>{
  const app=browser({path:'/'});
  const project='/g/g-p-'+id(23)+'-example/c/'+id(4);
  app.state.history=[historyLink(mainPath),historyLink(origin+project),historyLink(mainPath),
    historyLink('/share/'+id(9)),historyLink('/c/'+id(6)+'?temporary-chat=true'),
    historyLink('https://example.test/c/'+id(41)),historyLink('//example.test/c/'+id(42)),
    historyLink('/c/'+id(44)+'#fragment'),historyLink('/c/'+id(7),null,true)];
  app.tick();assert.equal(app.state.historyReads,0);
  app.answers.push(false);app.action(batchCommand);
  assert.equal(app.state.navigations.length,0);
  assert.deepEqual(app.state.tab,{});
  app.answers.push(true);app.action(batchCommand);
  assert.match(app.state.confirmations.at(-1),/2 visible history chats/);
  assert.deepEqual(app.state.navigations,[origin+mainPath]);
  assert.deepEqual(app.state.tab.contextShareHistory.paths,[mainPath,project]);
  assert.ok(!JSON.stringify(app.state.tab).includes(token));
  assert.ok(!JSON.stringify(app.state.tab).includes('Question'));
  app.action('Cancel history sync');assert.deepEqual(app.state.tab,{});
});

test('ordinary sync never moves a chat or sends a collapsed prompt as its permanent contents',()=>{
  const prompt=textNode('x'.repeat(10240));
  const more=element({tagName:'BUTTON',innerText:'Show more',click:()=>assert.fail('automatic click')});
  const main=panel(id(91),[{...message(1),turn:1,nodes:[prompt],buttons:[more]},
    {...message(2,'Answer','assistant'),turn:1}]);
  const app=browser({panels:[main]});
  app.tick(5000);
  assert.equal(app.requests.length,0);
  assert.equal(main.scrollTop,300);
  app.action('Status');assert.match(app.alerts.at(-1),/Show more/);
  prompt.nodeValue+=' complete';more.innerText='Show less';
  app.change();app.tick();
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),[prompt.nodeValue,'Answer']);
  assert.equal(main.scrollTop,300);
});

function mathPage(samples,confirm=true,options={}) {
  const nodes=[textNode('Before'),...samples.map(sample=>sample.block),textNode('After')];
  const main=panel(id(91),[{...message(2,'','assistant'),nodes,localFinal:true}],{atEnd:false});
  main.scrollHeight=main.clientHeight;
  for (const {block} of samples) block.parentElement=main.querySelectorAll(bodiesSelector)[0];
  const app=browser({panels:[main],...options});
  if (confirm) {
    app.state.history=[historyLink('/c/'+id(50)),historyLink(mainPath)];
    app.answers.push(true);app.action(batchCommand);
  }
  return app;
}

test('only confirmed history reveals each math source once and waits for the visible code',()=>{
  const a=mathSample('  x^2'), b=mathSample('y + z');
  const wrapped=codeSample('Wrapped',{hydrated:true,markdownCopy:true});
  const app=mathPage([a,b,{block:wrapped}]);
  assert.match(app.state.confirmations.at(-1),/Show source/);
  app.tick(4000);
  assert.deepEqual([a.clicks,b.clicks],[1,0]);
  assert.deepEqual(app.requests,[]);
  const [main]=app.state.panels;
  const body=main.querySelectorAll(bodiesSelector)[0];
  body.childNodes.splice(1,1);app.change();app.tick(2000);
  app.action('Status');assert.match(app.alerts.at(-1),/math block to return/);
  body.childNodes.splice(1,2);app.change();app.tick(3000);
  assert.deepEqual(app.requests,[]);
  assert.deepEqual([a.clicks,b.clicks],[1,0]);
  body.childNodes.splice(1,0,a.block,b.block,wrapped);app.change();app.tick(2000);
  assert.equal(a.clicks,1);
  a.reveal();app.tick(3000);
  assert.deepEqual([a.clicks,b.clicks],[1,1]);
  assert.deepEqual(app.requests,[]);
  assert.deepEqual(app.state.navigations,[]);
  b.reveal();app.tick(4000);
  assert.equal(app.requests[0].data.messages[0].content,'Before\n  x^2\ny + z\nWrapped\nAfter');
  app.respond();app.tick(4000);
  assert.deepEqual([a.clicks,b.clicks],[1,1]);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
});

test('ordinary sync and old queues require manual Show source',()=>{
  for (const options of [{},{config:{...setup,revision:'old'},tab:{contextShareHistory:{
    revision:'old',paths:[mainPath],total:1,until:60000,scroll:true,
  }}}]) {
    const sample=mathSample('x^3');
    const app=mathPage([sample],false,options);
    app.tick(3000);app.action('Status');
    assert.match(app.alerts.at(-1),/Choose Show source/);
    assert.equal(sample.clicks,0);
    assert.deepEqual(app.requests,[]);
    sample.reveal();app.change();app.tick(5000);
    assert.equal(app.requests[0].data.messages[0].content,'Before\nx^3\nAfter');
  }
});

test('an unsafe, hidden or unrecognized source toolbar blocks history without clicking',()=>{
  for (const change of [
    ({show})=>{show.innerText='Show source link';},
    ({show})=>{show.disabled=true;},
    ({show})=>{show.getClientRects=()=>[];},
    ({show})=>{show.querySelector=key=>key.includes('[role="link"]')?element():null;},
    ...['a,','form','[contenteditable]'].map(selector=>({show,block})=>{
      show.closest=key=>key==='[data-code-block]'?block:key.includes(selector)?element():null;
    }),
    ({copy})=>{copy.getAttribute=attributes({'aria-label':'Copy code link'});},
    ({wrap})=>{wrap.getClientRects=()=>[];},
    ({preview})=>{preview.querySelector=()=>null;},
  ]) {
    const sample=mathSample('hidden');
    change(sample);
    const app=mathPage([sample]);
    app.tick(35000);
    assert.equal(sample.clicks,0);
    assert.deepEqual(app.requests,[]);
    assert.deepEqual(app.state.navigations,[]);
    assert.match(app.alerts.at(-1),/History sync stopped.*Show source/);
  }
});

function promptPage(node,buttons,history) {
  const main=panel(id(91),[
    {...message(1),turn:1,nodes:[node],buttons},
    {...message(2,'Answer','assistant'),turn:1},
  ],{atEnd:false});
  main.scrollHeight=main.clientHeight;
  const app=browser({panels:[main]});
  if (history) {
    app.state.history=[historyLink('/c/'+id(50)),historyLink(mainPath)];
    app.answers.push(true);app.action(batchCommand);
  }
  return app;
}

test('removing Show more before the expanded text arrives cannot commit the preview',()=>{
  for (const history of [false,true]) {
    const prompt=textNode('p'.repeat(10240));
    let clicks=0;
    const more=element({tagName:'BUTTON',innerText:'Show more',click:()=>{
      clicks++;more.innerText='Show less';
    }});
    const app=promptPage(prompt,[more],history);
    app.tick(3000);
    assert.equal(clicks,history?1:0);
    if (!history) { more.innerText='Show less';app.change(); }
    app.tick(4500);
    assert.deepEqual(app.requests,[]);
    assert.deepEqual(app.state.navigations,[]);
    prompt.nodeValue+=' complete';
    app.change();app.tick(4000);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),[prompt.nodeValue,'Answer']);
    assert.equal(app.requests[0].data.active_leaf_id,id(2));
    assert.equal(clicks,history?1:0);
  }
});

test('a fully mounted prompt becomes readable when its CSS height limit is lifted',()=>{
  const prompt=textNode('p'.repeat(10240));
  const box=element({style:{overflowY:'hidden'},clientHeight:80,scrollHeight:900,childNodes:[prompt]});
  const more=element({tagName:'BUTTON',innerText:'Show more',click:()=>{more.innerText='Show less';}});
  const app=promptPage(box,[more],true);
  app.tick(4500);
  assert.deepEqual(app.requests,[]);
  box.clientHeight=box.scrollHeight;
  app.tick(4000);
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),[prompt.nodeValue,'Answer']);
  app.respond();app.tick(4000);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
});

test('an empty visible prompt blocks its answer until the text arrives',()=>{
  for (const history of [false,true]) {
    const prompt=textNode('  ');
    const app=promptPage(prompt,[],history);
    app.tick(4500);
    assert.deepEqual(app.requests,[]);
    assert.deepEqual(app.state.navigations,[]);
    prompt.nodeValue='Loaded';
    app.change();app.tick(4000);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),['Loaded','Answer']);
  }
});

test('confirmed history follows overlapping turns from the top and expands only the matched user prompt',()=>{
  const prompt=textNode('x'.repeat(10240));
  const unsafe=element({tagName:'BUTTON',innerText:'Show more',click:()=>assert.fail('unexpected click')});
  let clicks=0, position=19988, resets=0;
  const more=element({tagName:'BUTTON',innerText:'Show more',click:()=>{
    clicks++;more.innerText='Show less';prompt.nodeValue+=' complete';
  }});
  const first={turn:1,offset:84,height:20000};
  const middle={turn:2,offset:20096,height:220,mounted:top=>top>19000};
  const pinned={turn:3,offset:20328,height:130};
  const main=panel(id(91),[
    {...message(1),...first,nodes:[prompt],buttons:[
      {...unsafe,closest:key=>key.includes('code')?element():null},
      {...unsafe,getClientRects:()=>[]},{...unsafe,innerText:'Show more results'},more]},
    {...message(2,'A','assistant'),...first,buttons:[unsafe]},
    {...message(3,'B'),...middle},{...message(4,'C','assistant'),...middle},
    {...message(5,'D'),...pinned},{...message(6,'E','assistant'),...pinned},
  ]);
  main.scrollHeight=20488;
  Object.defineProperty(main,'scrollTop',{get:()=>position,set:value=>{
    // Loading older turns after Home can keep the page anchored far from zero.
    position=value===0?[4200,0.5,0][Math.min(resets++,2)]:value;
  }});
  const other=panel(id(91),[{...message(20,'Other'),buttons:[unsafe]},message(21,'Hidden','assistant')],{hidden:true});
  const app=browser({panels:[main,other]});
  app.state.history=[historyLink('/c/'+id(50)),historyLink(mainPath)];
  app.answers.push(true);app.action(batchCommand);
  assert.match(app.state.confirmations.at(-1),/scrolls.*Show more/);
  app.tick(2400);
  assert.equal(position,19988);
  assert.equal(clicks,0);
  assert.deepEqual(app.requests,[]);
  app.tick(3600);
  assert.equal(resets,4);
  assert.equal(clicks,1);
  assert.equal(position,0);
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),[prompt.nodeValue,'A']);
  assert.equal(app.requests[0].data.active_leaf_id,undefined);
  assert.deepEqual(app.state.navigations,[]);
  app.respond();app.tick(3200);
  assert.equal(position,19988);
  assert.equal(other.scrollTop,300);
  assert.deepEqual(app.requests[1].data.messages.map(m=>m.content),['B','C','D','E']);
  assert.equal(app.requests[1].data.active_leaf_id,id(6));
  assert.deepEqual(app.state.navigations,[]);
  app.respond();app.tick(3600);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
  assert.equal(resets,5);
  assert.equal(clicks,1);
});

test('confirmed history rechecks the beginning when older turns mount while still at zero',()=>{
  let loaded=false;
  const older={turn:1,offset:40,mounted:()=>loaded};
  const later={turn:2,offset:148};
  const main=panel(id(91),[
    {...message(1,'Earlier prompt'),...older},{...message(2,'Earlier reply','assistant'),...older},
    {...message(3,'Later prompt'),...later},{...message(4,'Later reply','assistant'),...later},
  ],{atEnd:false});
  main.scrollHeight=main.clientHeight;
  const app=browser({panels:[main]});
  app.state.history=[historyLink(mainPath)];
  app.answers.push(true);app.action(batchCommand);app.tick(400);
  loaded=true;
  main.scrollHeight+=108;
  app.tick(2000);
  assert.deepEqual(app.requests,[]);
  assert.equal(main.scrollTop,0);
  app.tick(2100);
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.id),[id(1),id(2),id(3),id(4)]);
});

// Home can look complete at y=84 even while earlier pages have not mounted.
// Each prepend preserves the current viewport, as browser scroll anchoring does.
function delayedHistory({first,home=(_,start)=>start,forward=(_,start)=>start,mounted=()=>true}) {
  let visits=0, moves=0, position=84, jitter=0;
  const turns=Array.from({length:11},(_,index)=>{
    const row={turn:id(100+index),mounted:()=>index>=first && mounted(index,visits,moves)};
    return [{...row,...message(2*index+1,'Question '+index)},
      {...row,...message(2*index+2,'Answer '+index,'assistant')}];
  });
  const main=panel(id(91),turns.flat());
  Object.defineProperties(main,{
    scrollHeight:{get:()=>84+100*(turns.length-first)},
    scrollTop:{get:()=>position,set:value=>{
      const next=value===0 ? home(++visits,first) : forward(++moves,first);
      position=value===0 ? 0 : value+100*(first-next);
      first=next;
    }},
  });
  for (const [index,row] of main.querySelectorAll('[data-turn-key]').entries()) {
    const key=turns[index][0].turn;
    row.getAttribute=name=>name!=='data-turn-key'?null:visits%2?key:key.toUpperCase();
    row.getBoundingClientRect=()=>{
      const top=84+100*(index-first)-position+(jitter++%2)*0.25;
      return {top,bottom:top+88,height:88};
    };
  }
  const app=browser({panels:[main]});
  app.state.history=[historyLink('/c/'+id(50)),historyLink(mainPath)];
  app.answers.push(true);app.action(batchCommand);
  return {...app,main,visits:()=>visits};
}

test('history exposes five, then ten, then eleven turns before the first upload and respects acknowledgements',()=>{
  const app=delayedHistory({
    first:6,forward:(move,start)=>move===1?1:start,home:(visit,start)=>visit===3?0:start,
  });
  app.tick(6500);
  assert.equal(app.visits(),4);
  assert.equal(app.main.scrollTop,0);
  assert.deepEqual(app.requests,[]);
  app.tick(1500);
  assert.deepEqual(app.requests[0].data.messages,Array.from({length:20},(_,i)=>({
    id:id(i+1),role:i%2?'assistant':'user',content:(i%2?'Answer ':'Question ')+Math.floor(i/2),
  })));
  assert.equal(app.requests[0].data.active_leaf_id,undefined);
  app.tick(10000);
  assert.equal(app.requests.length,1);
  assert.equal(app.main.scrollTop,0);
  app.respond();app.tick(3000);
  assert.deepEqual(app.requests[1].data.messages.map(m=>m.id),[id(21),id(22)]);
  assert.equal(app.requests[1].data.active_leaf_id,undefined);
  assert.equal(app.main.scrollTop,0);
  app.respond();app.tick(3200);
  assert.deepEqual(app.requests[2].data.messages.map(m=>m.id),[id(22)]);
  assert.equal(app.requests[2].data.active_leaf_id,id(22));
  assert.deepEqual(app.state.navigations,[]);
  app.respond();app.tick(4000);
  assert.equal(app.visits(),5);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
});

function acknowledgeOrder(app) {
  const {details,data}=app.requests.at(-1);
  details.onload({status:200,finalUrl:details.url,
    responseHeaders:'Content-Type: application/json\r\nx-contextshare-chatgpt-order: following_message_ids\r\n',
    response:{ok:true,session_id:'synthetic',accepted:data.messages.length}});
}

test('a prepend found after delivery is anchored to the acknowledged beginning before leaving the chat',()=>{
  const app=delayedHistory({first:1,home:visit=>visit<3?1:0});
  app.tick(5000);
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.id),Array.from({length:20},(_,i)=>id(i+3)));
  acknowledgeOrder(app);app.tick(3200);
  assert.equal(app.requests[1].data.active_leaf_id,id(22));
  acknowledgeOrder(app);app.tick(7500);
  assert.deepEqual(app.state.navigations,[]);
  assert.equal(app.visits(),4);
  assert.deepEqual(app.requests[2].data.messages.map(m=>m.id),[id(1),id(2)]);
  assert.deepEqual(app.requests[2].data.following_message_ids,[id(3)]);
  app.respond();app.tick(5500);
  assert.equal(app.requests.length,3);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
});

test('late turns split at the byte cap and acknowledged boundary only for servers advertising support',()=>{
  for (const supported of [true,false]) {
    const app=browser(), known=message(3,'Saved');
    app.render([known]);app.tick();
    assert.equal(app.requests[0].data.following_message_ids,undefined);
    if (supported) acknowledgeOrder(app); else app.respond();
    app.render([message(1,'字'.repeat(99000)),message(2,'文'.repeat(99000)),known,message(4,'New tail')]);
    app.tick(8000);
    assert.equal(app.requests.length,2);
    assert.deepEqual(app.requests[1].data.messages.map(m=>m.id),[id(1)]);
    app.respond();app.tick();
    assert.deepEqual(app.requests[2].data.messages.map(m=>m.id),supported?[id(2)]:[id(2),id(4)]);
    for (const request of app.requests.slice(1)) {
      assert.ok(Buffer.byteLength(request.details.data)<=500*1024);
      assert.deepEqual(request.data.following_message_ids,supported?[id(3)]:undefined);
    }
    app.respond();app.tick();
    assert.equal(app.requests.length,supported?4:3);
    if (supported) {
      assert.deepEqual(app.requests[3].data.messages.map(m=>m.id),[id(4)]);
      assert.equal(app.requests[3].data.following_message_ids,undefined);
    }
  }
});

test('a growing transcript can displace both the original beginning and the overlapping turn',()=>{
  const app=delayedHistory({
    first:6,forward:()=>1,mounted:(index,visits,moves)=>!moves || visits>1 || index<6,
  });
  app.tick(4500);
  assert.equal(app.visits(),3);
  assert.deepEqual(app.requests,[]);
  app.tick(2000);
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.id),Array.from({length:20},(_,i)=>id(i+3)));
  assert.deepEqual(app.state.navigations,[]);
});

test('remounting the same verified Home does not restart collection on every render',()=>{
  function mount() {
    const main=panel(id(91),[message(1,'Question'),message(2,'Answer','assistant')],{atEnd:false});
    main.scrollHeight=main.clientHeight;
    return main;
  }
  const app=browser({panels:[mount()]});
  app.state.history=[historyLink(mainPath)];
  app.answers.push(true);app.action(batchCommand);
  for (let render=0;render<7;render++) {
    app.tick(400);
    app.state.panels=[mount()];
    app.change();
  }
  assert.equal(app.requests.length,1);
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.id),[id(1),id(2)]);
  app.respond();app.tick();
  app.action('Status');assert.match(app.alerts.at(-1),/finished for 1 chats/);
});

test('cycling Home identities stop without sending, advancing or resuming from an unrelated render',()=>{
  const app=delayedHistory({first:6,home:visit=>visit%2?6:1});
  app.tick(36000);
  assert.equal(app.visits(),3);
  assert.match(app.alerts.at(-1),/History sync stopped.*oldest.*retry/);
  app.change();app.tick(5000);
  assert.deepEqual(app.requests,[]);
  assert.deepEqual(app.state.navigations,[]);
});

test('lost overlap or failed expansion stops the queue with guidance instead of skipping a gap',()=>{
  for (const blocked of ['overlap','expansion','cancel']) {
    let clicks=0;
    const more=element({tagName:'BUTTON',innerText:'Show more',click:()=>{clicks++;}});
    const first={turn:1,offset:84,height:blocked==='expansion'?200:20000,mounted:top=>top<19000};
    const main=panel(id(91),[
      {...message(1,'Prompt'),...first,buttons:blocked==='overlap'?[]:[more]},
      {...message(2,'First','assistant'),...first},
      {...message(3,'Pinned','assistant'),turn:3,offset:blocked==='expansion'?296:20328,height:130},
    ]);
    main.scrollHeight=blocked==='expansion'?main.clientHeight:20488;
    const app=browser({panels:[main]});
    app.state.history=[historyLink('/c/'+id(50)),historyLink(mainPath)];
    app.answers.push(true);app.action(batchCommand);
    if (blocked==='cancel') app.action('Cancel history sync');
    app.tick(3500);
    app.tick(33000);
    assert.equal(clicks,blocked==='expansion'?1:0);
    assert.deepEqual(app.state.navigations,[]);
    assert.deepEqual(app.state.tab,{});
    assert.deepEqual(app.requests,[]);
    if (blocked==='cancel') assert.equal(main.scrollTop,300);
    else assert.match(app.alerts.at(-1),/History sync stopped.*retry/);
  }
});

test('large histories keep the regular row for pinned duplicates and recheck an already open first chat',()=>{
  const paths=Array.from({length:611},(_,i)=>'/c/'+id(i+1));
  const project='/g/g-p-'+id(23)+'-example'+paths[1];
  const app=browser({path:paths[0]});
  app.tick();app.respond();app.tick();
  app.state.history=[historyLink(project),historyLink(paths[0]),...paths.slice().reverse().map(path=>historyLink(path))];
  app.answers.push(true);app.action(batchCommand);
  assert.match(app.state.confirmations.at(-1),/611 visible history chats/);
  assert.deepEqual(app.state.navigations,[]);
  app.tick();
  assert.equal(app.requests.length,2);
  assert.deepEqual(app.requests[0].data,app.requests[1].data);
  app.respond(200,1,{ok:true,session_id:'synthetic',accepted:0});app.tick();
  assert.deepEqual(app.state.navigations,[origin+project]);
  const {config,tab}=app.state;
  assert.equal(tab.contextShareHistory.total,611);
  assert.deepEqual(tab.contextShareHistory.paths,[project,...paths.slice(2)]);
  const deadline=tab.contextShareHistory.until;
  const next=browser({config,tab,path:project,start:deadline-10000});
  next.tick();next.respond();next.tick();
  assert.deepEqual(next.state.navigations,[origin+paths[2]]);
  assert.ok(next.state.tab.contextShareHistory.until>deadline);
  const later=browser({config,tab:next.state.tab,path:paths[2],start:deadline+1000});
  later.tick();later.respond();later.tick();
  assert.deepEqual(later.state.navigations,[origin+paths[3]]);
  const expired=browser({config,tab,path:project,start:deadline+1000});
  expired.tick();expired.respond();expired.tick();
  assert.deepEqual(expired.state.navigations,[]);
  assert.deepEqual(expired.state.tab,{});
  const older=structuredClone(tab);
  delete older.contextShareHistory.scroll;
  const previousVersion=browser({config,tab:older,path:project});
  previousVersion.tick();previousVersion.respond();previousVersion.tick();
  assert.deepEqual(previousVersion.state.navigations,[]);
  assert.deepEqual(previousVersion.state.tab,{});
});

test('one-tab history sorts dated chats and advances only after every stable chunk is acknowledged',()=>{
  const first='/c/'+id(55);
  const app=browser({path:'/'});
  app.state.history=[historyLink(first,'2026-01-01T00:00:00Z'),historyLink(mainPath,'2026-01-02T00:00:00Z')];
  app.answers.push(true);app.action(batchCommand);
  assert.deepEqual(app.state.navigations,[origin+first]);
  const config=app.state.config;
  const initial=browser({config,path:first,tab:app.state.tab});
  const messages=Array.from({length:22},(_,i)=>message(10+i,'Example '+i));
  const single=browser({config,path:first});
  for (const tab of [initial,single]) {
    tab.render(messages);tab.tick();tab.respond();tab.tick();
    assert.deepEqual(tab.state.navigations,[]);
    assert.equal(tab.requests.length,2);
    tab.respond(200,1,{ok:true,session_id:'synthetic',accepted:0});
    tab.tick(1000);
    assert.deepEqual(tab.state.navigations,[]);
    tab.tick();
  }
  assert.deepEqual(initial.requests.map(r=>r.data),single.requests.map(r=>r.data));
  assert.deepEqual(initial.state.navigations,[origin+mainPath]);
  assert.deepEqual(single.state.navigations,[]);
  const final=browser({config,tab:initial.state.tab});
  final.tick();final.respond();final.tick();
  assert.deepEqual(final.state.navigations,[]);
  assert.deepEqual(final.state.tab,{});
  final.action('Status');assert.match(final.alerts.at(-1),/finished for 2 chats/);
});

test('cancel, pause, account rotation, a different chat or an import conflict stops history traversal',()=>{
  const first='/c/'+id(52);
  const app=browser({path:'/'});
  app.state.history=[historyLink(mainPath),historyLink(first)];
  app.answers.push(true);app.action(batchCommand);
  const {config,tab}=app.state;
  for (const action of ['cancel','pause','rotate','navigate','conflict','hidden','empty']) {
    const current=browser({config,tab,path:first});
    if (action==='empty') current.render([]);
    current.tick();
    if (action==='cancel') current.action('Cancel history sync');
    if (action==='pause') current.action('Pause sync');
    if (action==='rotate') current.remote({...setup,token:'pcp_cgpt_'+'a'.repeat(64)});
    if (action==='navigate') current.navigate(mainPath);
    if (action==='hidden') current.hide(true);
    if (action!=='empty') current.respond(action==='conflict'?409:200,0);
    current.tick(5000);
    assert.deepEqual(current.state.navigations,[]);
    assert.deepEqual(current.state.tab,{});
  }
  for (const options of [{config:{...config,revision:randomUUID()},path:first},{config,path:mainPath}]) {
    const current=browser({tab,...options});
    current.tick();current.respond();current.tick();
    assert.deepEqual(current.state.navigations,[]);
  }
});
