import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  assertHistoryAdvance, assertNoQueuedNavigation, messagePair, testEach,
  assertNoUploadOrNavigation, attributes, batchCommand, bodiesSelector, browser, codeSample, confirmHistory,
  element, historyLink, historyPage, id, mainPath, mathSample, message, origin, panel, setup, singleScreen, textNode, token,
} from './chatgpt-fixture.mjs';

const retry = 'Retry paused history sync';

function streamingPair(text) {
  const turns=messagePair();
  turns[1].nodes=[
    element({childNodes:[{nodeType:3,length:text.length,get nodeValue(){assert.fail('read streaming text');}}]}),
    element({getClientRects:()=>[],childNodes:[{nodeType:3,get length(){assert.fail('counted hidden content');}}]}),
    element({closest:key=>key.includes('[data-reasoning]')?element():null,
      childNodes:[{nodeType:3,get length(){assert.fail('counted reasoning');}}]}),
  ];
  return turns;
}

test('a stuck busy indicator pauses history without losing the current chat or the rest of the queue',()=>{
  const app=browser({history:true});
  app.state.streaming=true;
  for (const text of ['Partial','Part','Partial']) {
    app.render(streamingPair(text));
    assertNoUploadOrNavigation(app,9500);
    assert.deepEqual(app.alerts,[]);
  }
  assertNoUploadOrNavigation(app,2500);
  assert.equal(app.alerts.length,1);
  assert.match(app.alerts[0],/Chat 1 of 2.*History sync paused.*current reply.*Retry paused history sync/);
  assert.doesNotMatch(app.alerts[0],/Partial/);
  assertNoQueuedNavigation(app);
  app.state.streaming=false;
  app.render(messagePair(1,'Question','Finished'));
  assertNoUploadOrNavigation(app,4000);
  app.action(retry);app.tick();
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),['Question','Finished']);
  assertHistoryAdvance(app);
});

test('a growing assistant reply can stream for longer than the history stall timeout',()=>{
  const busy=text=>panel(id(91),streamingPair(text),{streaming:true});
  const app=historyPage(busy('A'));
  for (const text of ['A longer','A longer reply']) {
    assertNoUploadOrNavigation(app,20000);
    app.remountPanels([busy(text)]);
  }
  // The last growth is observed one poll after the remount. Finish just before the stall deadline.
  assertNoUploadOrNavigation(app,30000);
  assert.deepEqual(app.alerts,[]);
  app.remountPanels([singleScreen(messagePair(1,'Question','A longer reply.'))]);app.tick(3500);
  assert.equal(app.requests[0].data.messages.at(-1).content,'A longer reply.');
  assertHistoryAdvance(app);
});

test('ordinary sync keeps waiting through a long unchanged stream and resumes without a new mutation',()=>{
  const app=browser();
  app.state.streaming=true;
  app.render(messagePair());
  assertNoUploadOrNavigation(app,40000);
  assert.deepEqual(app.alerts,[]);
  app.state.streaming=false;app.tickAndCheckUploads(1,3000);
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),['Question','Answer']);
});

testEach('a rejected history chunk needs explicit retry on the same chat and preserves earlier receipts',[
  [409,'MESSAGE_CONFLICT',/conflicts with the original/],[409,'SESSION_LOCKED',/registered writer/],
  [403,'SESSION_UNAVAILABLE',/private, available/],[413,'BODY_TOO_LARGE',/500 KiB/],
],([status,code,reason])=>{
  const app=browser();
  app.render(Array.from({length:22},(_,i)=>message(i+1,'Message '+i)));
  confirmHistory(app);app.tick();app.respond();app.tick();
  app.respond(status,1,{code,error:'Private server detail'});
  assert.match(app.alerts.at(-1),/Chat 1 of 2.*Retry paused history sync/);
  assert.match(app.alerts.at(-1),reason);
  assert.doesNotMatch(app.alerts.at(-1),/Private server detail/);
  app.action('Sync this chat now');app.change();app.hide(true);app.action(retry);app.hide(false);
  app.tickAndCheckUploads(2,40000);
  assertNoQueuedNavigation(app);
  app.action(retry);app.tick();
  assert.deepEqual(app.requests[2].data,app.requests[1].data);
  assert.deepEqual(app.requests[2].data.messages.map(m=>m.id),[id(21),id(22)]);
  assertNoQueuedNavigation(app);
  assertHistoryAdvance(app,{duplicate:2});
  assert.equal(app.state.tab.contextShareHistory.total,2);
});

testEach('cancelling a rejected history upload keeps the chat stopped across visibility changes',
  ['manual','navigate'],resume=>{
    const app=browser({history:true});
    app.tick();app.respond(409,0,{code:'MESSAGE_CONFLICT'});
    app.action('Cancel history sync');
    app.hide(true);app.tick();app.hide(false);app.change();
    app.tickAndCheckUploads(1,40000);
    app.assertStatus(/History sync cancelled/);
    assertNoQueuedNavigation(app);
    if (resume==='manual') app.action('Sync this chat now');
    else {
      app.navigate('/c/'+id(99));
      app.render([message(8,'Another chat')]);
    }
    app.tickAndCheckUploads(2);
    assert.equal(app.requests[1].data.conversation_id,resume==='manual'?id(91):id(99));
    app.respond();app.tick(5000);
    assertNoQueuedNavigation(app);
  });

test('retry retains the obligation to verify a turn which disappeared during a pause',()=>{
  const app=browser(), prompt=message(1,'Prompt');
  app.render([prompt,{role:'assistant',text:'Incomplete'}]);
  confirmHistory(app);app.tick(33000);
  assert.match(app.alerts.at(-1),/unique message ID.*Retry paused history sync/);
  app.render([prompt]);app.action(retry);app.tick();app.respond();app.tick(5000);
  assertNoQueuedNavigation(app);
  app.render([prompt,message(2,'Finished','assistant')]);app.tick();
  assert.deepEqual(app.requests[1].data.messages.map(m=>m.id),[id(2)]);
  assertHistoryAdvance(app);
});

test('retry cannot skip or truncate an oversized history message',()=>{
  const app=browser();
  app.render([message(1,'字'.repeat(171000)),message(2,'Next')]);
  confirmHistory(app);app.tick();
  assert.match(app.alerts.at(-1),/500 KiB.*Retry paused history sync/);
  app.action(retry);app.tick(30000);
  assert.equal(app.alerts.length,2);
  assertNoUploadOrNavigation(app);
});

testEach('a stale retry command cannot revive a cancelled, expired or ineligible history queue',
  ['cancel','changed','expired','sign-out','rotated','401','pagehide','temporary'],reason=>{
    const app=browser({history:true});
    app.tick();
    const restart=app.command(retry);
    app.respond(reason==='401'?401:409);
    if (reason==='cancel') app.action('Cancel history sync');
    if (reason==='changed') app.navigate('/c/'+id(99));
    if (reason==='expired') app.tick(30*60*1000);
    if (reason==='sign-out') app.state.account=false;
    if (reason==='rotated') app.remote({...setup,revision:randomUUID()});
    if (reason==='pagehide') {app.leave();app.restore();}
    if (reason==='temporary') app.location.search='?temporary-chat=true';
    restart();app.tick(5000);
    if (reason==='expired') assert.match(app.alerts.at(-1),/30-minute deadline.*Start a new history sync/);
    if (app.requests.length>1) app.respond();
    app.tick(3000);
    assertNoQueuedNavigation(app);
    if (reason==='401') assert.equal(app.state.config.enabled,false);
  });

test('a final transcript remounting during acknowledgement prevents premature history navigation',()=>{
  const user={...message(1,'Question'),turn:1};
  const reply={...message(2,'Finished','assistant'),turn:1,localFinal:true};
  const main=singleScreen([user,reply]);
  const app=historyPage(main);
  app.tick();app.respond();app.tick(600);
  app.remountPanels([panel(id(91),[user,{...reply,text:'Loading',annotated:true}])]);app.tick(5000);
  assert.deepEqual(app.state.navigations,[]);
  assert.equal(app.requests.length,1);
  app.remountPanels([main]);app.tickAndCheckUploads(1,3500);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
});

testEach('confirmed history pauses on an ambiguous prompt before scrolling and remains cancellable',
  [false,true],cancel=>{
    const turns=messagePair(1,'Prompt','Answer',{turn:1});
    const main=panel(id(91),[{...turns[0],searchIds:id(1)+' '+id(3)},turns[1]]);
    const app=historyPage(main);app.tick(4000);
    assert.equal(main.scrollTop,300);
    assert.deepEqual(app.requests,[]);
    app.assertStatus(/unique message ID/);
    if (cancel) app.action('Cancel history sync');
    app.tickWithoutUploads(32000);
    assertNoQueuedNavigation(app);
    if (!cancel) assert.match(app.alerts.at(-1),/History sync paused.*unique message ID/);
  });

test('history waits for a readable legacy prompt and reply with verified IDs',()=>{
  const [prompt,reply]=messagePair(1,'Prompt');
  for (const partial of [
    [{role:'user',text:'Waiting'},reply],
    [prompt,{role:'assistant',text:'Waiting'}],
    [prompt,{...reply,id:'invalid'}],
    [prompt,{...reply,unknown:true}],
    [prompt,{...reply,text:'  '}],
  ]) {
    const app=browser();
    app.render(partial);
    confirmHistory(app);
    assertNoUploadOrNavigation(app,4000);
    app.render([prompt,reply,{role:'assistant',hidden:true,text:'Hidden'}]);app.tick(3000);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.id),[id(1),id(2)]);
    assertHistoryAdvance(app);
  }
});

test('a legacy reply seen without its ID during upload must return before history advances',()=>{
  const app=browser(), prompt=message(1,'Prompt');
  app.render([prompt]);
  confirmHistory(app);app.tickAndCheckUploads(1,3000);
  app.render([prompt,{role:'assistant',text:'Waiting'}]);
  app.render([prompt]);
  app.respond();app.tick(4000);
  assertNoQueuedNavigation(app);
  app.render([prompt,message(2,'Answer','assistant')]);app.tick(3000);
  assert.deepEqual(app.requests[1].data.messages,[{id:id(2),role:'assistant',content:'Answer'}]);
  assertHistoryAdvance(app);
});

for (const [shape,second] of [['distinct search IDs',id(3)],['a repeated response ID',id(2)]]) {
  test('history filters hidden replies, reasoning and secrets with '+shape,()=>{
    const reply={...message(2,'','assistant'),turn:1,selection:null,searchIds:[id(2),second,id(4)].join(' '),
      nodes:[textNode('Final '+token),element({matches:key=>key.includes('[data-reasoning]'),childNodes:[textNode('private')]})]};
    const main=singleScreen([{...message(1,'Question'),turn:1},reply,
      {...message(5,'Other branch','assistant'),turn:1,hidden:true}]);
    const app=historyPage(main);app.tick(3000);
    assert.deepEqual(app.requests[0].data.messages,[
      {id:id(1),role:'user',content:'Question'},{id:id(2),role:'assistant',content:'Final [credential removed]'},
    ]);
    assert.deepEqual(app.state.navigations,[]);
    assertHistoryAdvance(app);
  });
}

function verifyRecoveredTurn(app,expectedIds) {
  assert.deepEqual(app.requests[1].data.messages.map(m=>m.id),expectedIds);
  assert.deepEqual(app.requests[1].data.following_message_ids,[id(5)]);
  assert.deepEqual(app.state.navigations,[]);
  acknowledgeOrder(app);
  app.tick(4000);
  assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
}

function assertMissingTurnTimeout(app) {
  app.tick(32000);
  assert.match(app.alerts.at(-1),/History sync paused.*previously visible messages/);
  assert.deepEqual(app.state.navigations,[]);
}

test('history requires a receipt for a middle turn seen during the probe or only while uploading',()=>{
  function layout(middle) {
    const turns=[1,...(middle?[2]:[]),3].flatMap(turn=>
      messagePair(turn*2-1,'Prompt '+turn,'Answer '+turn,{turn}));
    return singleScreen(turns);
  }
  for (const scenario of ['probe','upload','missing']) {
    const app=historyPage(layout(scenario!=='upload'));app.tick(100);
    app.remountPanels([layout(false)]);app.tick(3000);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.id),[id(1),id(2),id(5),id(6)]);
    if (scenario==='upload') {
      app.remountPanels([layout(true)]);
      app.remountPanels([layout(false)]);
    }
    if (scenario==='missing') app.respond();
    else acknowledgeOrder(app);
    app.tick(5200);
    assertNoQueuedNavigation(app);
    if (scenario!=='missing') {
      app.remountPanels([layout(true)]);app.tick(3500);
      verifyRecoveredTurn(app,[id(3),id(4)]);
    } else {
      assertMissingTurnTimeout(app);
      assert.equal(app.requests.length,1);
    }
  }
});

test('an unverified body that vanishes during upload must return in its own turn and role',()=>{
  function layout(extra) {
    return singleScreen([
      ...messagePair(1,'First','Reply',{turn:1}),
      ...(extra?[{turn:1,...extra}]:[]),
      ...messagePair(5,'Last','Final',{turn:2}),
    ]);
  }
  const prompt=message(3,'Another prompt'), reply=message(4,'Another reply','assistant');
  for (const [preview,complete] of [
    [{...prompt,searchIds:id(3)+' '+id(7)},prompt],
    [{...reply,selection:id(7)},reply],
    [{...reply,annotated:true},reply],
    [{...prompt,searchIds:''},null],
  ]) {
    const app=historyPage(layout());app.tickAndCheckUploads(1,3000);
    app.remountPanels([layout(preview)]);
    app.remountPanels([layout()]);
    acknowledgeOrder(app);app.tick(5200);
    assert.deepEqual(app.state.navigations,[]);
    assert.equal(app.requests.length,1);
    if (!complete) {
      assertMissingTurnTimeout(app);
      continue;
    }
    app.remountPanels([layout(complete)]);app.tick(4000);
    verifyRecoveredTurn(app,[complete.id]);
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
  app.tickAndCheckUploads(0,5000);
  assert.equal(main.scrollTop,300);
  app.assertStatus(/Show more/);
  prompt.nodeValue+=' complete';more.innerText='Show less';
  app.change();app.tick();
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),[prompt.nodeValue,'Answer']);
  assert.equal(main.scrollTop,300);
});

function mathPage(samples,history=true,options={}) {
  const nodes=[textNode('Before'),...samples.map(sample=>sample.block),textNode('After')];
  const main=singleScreen([{...message(2,'','assistant'),nodes,localFinal:true}]);
  for (const {block} of samples) block.parentElement=main.querySelectorAll(bodiesSelector)[0];
  return browser({panels:[main],history,...options});
}

function assertBlockedSource(sample,{pause=false}={}) {
  const app=mathPage([sample]);
  app.tick(pause?35000:4000);
  assert.equal(sample.clicks,0);
  assertNoUploadOrNavigation(app);
  if (pause) assert.match(app.alerts.at(-1),/History sync paused.*Show source/);
  else app.assertStatus(/Choose Show source/);
}

test('confirmed history reveals each native math or code preview once and waits for the visible source',()=>{
  const a=mathSample('  x^2'), b=mathSample('y + z',{codePreview:true});
  const wrapped=codeSample('Wrapped',{hydrated:true,markdownCopy:true});
  const app=mathPage([a,b,{block:wrapped}]);
  assert.match(app.state.confirmations.at(-1),/Show source/);
  assert.match(app.state.confirmations.at(-1),/code and math previews/);
  app.tick(4000);
  assert.deepEqual([a.clicks,b.clicks],[1,0]);
  assert.deepEqual(app.requests,[]);
  const [main]=app.state.panels;
  const body=main.querySelectorAll(bodiesSelector)[0];
  body.childNodes.splice(1,1);app.change();app.tick(2000);
  app.assertStatus(/math block to return/);
  body.childNodes.splice(1,2);app.change();app.tickWithoutUploads(3000);
  assert.deepEqual([a.clicks,b.clicks],[1,0]);
  body.childNodes.splice(1,0,a.block,b.block,wrapped);app.change();app.tick(2000);
  assert.equal(a.clicks,1);
  a.reveal();app.tick(3000);
  assert.deepEqual([a.clicks,b.clicks],[1,1]);
  assertNoUploadOrNavigation(app);
  b.reveal();app.tick(4000);
  assert.equal(app.requests[0].data.messages[0].content,'Before\n  x^2\ny + z\nWrapped\nAfter');
  assertHistoryAdvance(app,{delay:4000});
  assert.deepEqual([a.clicks,b.clicks],[1,1]);
});

testEach('the native Show source icon can use a single text-only screen reader label',
  [false,true],codePreview=>{
    const sample=mathSample('visible source',{accessible:true,editable:null,codePreview});
    if (codePreview) sample.flagged[0].attributes.push({name:'data-tooltip-enablement-target',value:'true'});
    const app=mathPage([sample]);
    app.tick(4000);
    assert.equal(sample.clicks,1);
    assertNoUploadOrNavigation(app);
    sample.reveal();app.change();app.tick(4000);
    assert.equal(sample.clicks,1);
    assert.equal(app.requests[0].data.messages[0].content,'Before\nvisible source\nAfter');
  });

testEach('an accessible source label cannot hide extra or interactive toolbar contents',[
  label=>{label.innerText='Show preview';},
  label=>{label.textContent='Show source link';},
  label=>{label.getClientRects=()=>[];},
  label=>{label.childElementCount=1;},
  label=>{label.matches=()=>false;},
  label=>{label.attributes.push({name:'role',value:'link'});},
  label=>{label.attributes.push({name:'data-tooltip-enablement-target',value:'false'});},
  label=>{label.closest=()=>element();},
  (label,{copy})=>{label.parentElement=copy;},
  (label,{flagged})=>{flagged.push({...label});},
  (_label,{flagged})=>{flagged.push(element({tagName:'A'}));},
  (_label,{show})=>{show.getAttribute=attributes({});},
],change=>{
  const sample=mathSample('unread',{accessible:true,editable:null});
  change(sample.flagged[0],sample);
  assertBlockedSource(sample);
});

test('a visible code preview never substitutes for a hidden source during a view change',()=>{
  const sample=mathSample('    complete source  ',{codePreview:true,type:null,editable:null});
  const app=mathPage([sample]);
  app.tick(3000);
  assert.equal(sample.clicks,1);
  sample.source.matches=()=>false;
  app.change();app.tick(3000);
  assertNoUploadOrNavigation(app);
  sample.reveal();app.change();app.tick(4000);
  assert.equal(sample.clicks,1);
  assert.equal(app.requests[0].data.messages[0].content,'Before\n    complete source  \nAfter');
});

test('a hidden source or unfinished math panel cannot leave only the surrounding prose on retry',()=>{
  for (const history of [false,true]) for (const marked of [false,true]) {
    const sample=mathSample('x^2');
    // The source is invisible without an inert attribute. The panel may
    // also appear before its language and Markdown copy markers.
    sample.block.children[1].matches=()=>false;
    const matches=sample.block.matches;
    if (!marked) sample.block.matches=key=>key==='[data-code-block]';
    const app=mathPage([sample],history);
    assertNoUploadOrNavigation(app,3500);
    const body=app.state.panels[0].querySelectorAll(bodiesSelector)[0];
    body.childNodes.splice(1,1);
    app.change();app.tick(4500);
    app.assertStatus(/math block to return/);
    assertNoUploadOrNavigation(app);
    body.childNodes.splice(1,0,sample.block);
    sample.block.matches=matches;
    app.change();app.tick(3500);
    assertNoUploadOrNavigation(app);
    sample.reveal();app.change();app.tick(4000);
    assert.equal(sample.clicks,0);
    assert.equal(app.requests[0].data.messages[0].content,'Before\nx^2\nAfter');
    app.respond(503);app.tick(7000);
    assert.equal(app.requests[1].details.data,app.requests[0].details.data);
    assert.deepEqual(app.state.navigations,[]);
    app.respond();app.tick(4000);
    assert.equal(sample.clicks,0);
    assert.deepEqual(app.state.navigations,history?[origin+'/c/'+id(50)]:[]);
  }
});

test('ordinary sync and old queues require manual Show source',()=>{
  for (const codePreview of [false,true]) for (const options of [{},{config:{...setup,revision:'old'},tab:{contextShareHistory:{
    revision:'old',paths:[mainPath],total:1,until:60000,scroll:true,
  }}}]) {
    const sample=mathSample('x^3',{codePreview});
    const app=mathPage([sample],false,options);
    app.tick(3000);app.assertStatus(/Choose Show source/);
    assert.equal(sample.clicks,0);
    assert.deepEqual(app.requests,[]);
    sample.reveal();app.change();app.tick(5000);
    assert.equal(app.requests[0].data.messages[0].content,'Before\nx^3\nAfter');
  }
});

test('a history queue confirmed for math alone cannot switch a code preview',()=>{
  const sample=mathSample('complete',{codePreview:true});
  const app=mathPage([sample],false,{config:{...setup,revision:'old'},tab:{contextShareHistory:{
    revision:'old',paths:[mainPath],total:1,until:60000,scroll:true,showSource:true,
  }}});
  app.tick(4000);
  app.assertStatus(/Choose Show source/);
  assert.equal(sample.clicks,0);
  assertNoUploadOrNavigation(app);
});

test('an unsafe, hidden or unrecognized source toolbar blocks history without clicking',()=>{
  const foreign=(node,selector)=>{
    const closest=node.closest;
    node.closest=key=>key.includes(selector)?element():closest(key);
  };
  for (const change of [
    ({show})=>{show.innerText='Show source link';},
    ({show})=>{show.getAttribute=attributes({type:'submit'});},
    ({show})=>{show.disabled=true;},
    ({show})=>{show.form=element();},
    ({show})=>{show.isContentEditable=true;},
    ({show})=>{show.getClientRects=()=>[];},
    ({show})=>{show.querySelector=key=>key.includes('[role="link"]')?element():null;},
    ...['a,','form','[contenteditable]','[role="dialog"]','[data-user-message-bubble]','[data-code-block]',
      '[data-response-body]','[data-turn-key]','[data-transcript-key]','[data-app-action-timeline-scroll]']
      .map(selector=>({show})=>foreign(show,selector)),
    ({marker})=>foreign(marker,'[data-code-block]'),
    ({toolbar,show,wrap,copy})=>{toolbar.querySelectorAll=()=>[show,wrap,copy,element()];},
    ({block,copy})=>{block.querySelectorAll=()=>[copy,element()];},
    ({copy})=>{copy.getAttribute=attributes({'aria-label':'Copy code link'});},
    ({wrap})=>{wrap.getClientRects=()=>[];},
    ({preview})=>{preview.querySelector=()=>null;},
  ]) {
    const sample=mathSample('hidden');
    change(sample);
    assertBlockedSource(sample,{pause:true});
  }
});

test('hidden or ambiguous code previews and editable controls wait for manual intervention',()=>{
  for (const sample of [
    ...['','true','plaintext-only'].map(editable=>mathSample('unread',{editable})),
    ...['submit','reset'].map(type=>mathSample('unread',{type})),
    ...['hidden','duplicate'].map(state=>{
      const sample=mathSample('unread',{codePreview:true});
      if (state==='hidden') sample.marker.getClientRects=()=>[];
      else sample.preview.querySelectorAll=()=>[sample.marker,element()];
      return sample;
    }),
  ]) assertBlockedSource(sample);
});

function promptPage(node,buttons,history) {
  const main=singleScreen([
    {...message(1),turn:1,nodes:[node],buttons},
    {...message(2,'Answer','assistant'),turn:1},
  ]);
  return browser({panels:[main],history});
}

testEach('removing Show more before the expanded text arrives cannot commit the preview',
  [false,true],history=>{
    const prompt=textNode('p'.repeat(10240));
    let clicks=0;
    const more=element({tagName:'BUTTON',innerText:'Show more',click:()=>{
      clicks++;more.innerText='Show less';
    }});
    const app=promptPage(prompt,[more],history);
    app.tick(3000);
    assert.equal(clicks,history?1:0);
    if (!history) { more.innerText='Show less';app.change(); }
    assertNoUploadOrNavigation(app,4500);
    prompt.nodeValue+=' complete';
    app.change();app.tick(4000);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),[prompt.nodeValue,'Answer']);
    assert.equal(app.requests[0].data.active_leaf_id,id(2));
    assert.equal(clicks,history?1:0);
  });

test('a fully mounted prompt becomes readable when its CSS height limit is lifted',()=>{
  const prompt=textNode('p'.repeat(10240));
  const box=element({style:{overflowY:'hidden'},clientHeight:80,scrollHeight:900,childNodes:[prompt]});
  const more=element({tagName:'BUTTON',innerText:'Show more',click:()=>{more.innerText='Show less';}});
  const app=promptPage(box,[more],true);
  app.tickWithoutUploads(4500);
  box.clientHeight=box.scrollHeight;
  app.tick(4000);
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),[prompt.nodeValue,'Answer']);
  assertHistoryAdvance(app,{delay:4000});
});

test('a clipped first render waits even before a Show more control exists',()=>{
  for (const history of [false,true]) for (const style of [
    {overflowY:'hidden'},{overflowY:'clip'},{webkitLineClamp:'3'},
  ]) {
    const box=element({style,clientHeight:80,scrollHeight:900,childNodes:[textNode('Preview')]});
    const app=promptPage(box,[],history);
    assertNoUploadOrNavigation(app,4500);
    app.assertStatus(/complete prompt text/);
    box.childNodes.push(textNode(' and remaining text'));
    box.clientHeight=box.scrollHeight;
    app.change();app.tick(4000);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),['Preview and remaining text','Answer']);
    assert.equal(app.requests[0].data.active_leaf_id,id(2));
  }
});

test('a prompt containing a math or code preview waits for visible source even when the panel unmounts',()=>{
  for (const history of [false,true]) for (const codePreview of [false,true]) {
    const sample=mathSample('  x^2',{codePreview});
    const box=element({childNodes:[textNode('Before'),sample.block,textNode('After')]});
    const nested=element({tagName:'BUTTON',innerText:'Show more',click:()=>assert.fail('nested panel control'),
      closest:key=>key.includes('[data-code-block]')?sample.block:null});
    const app=promptPage(box,[nested],history);
    assertNoUploadOrNavigation(app,4000);
    app.assertStatus(/code or math source/);
    box.childNodes.splice(1,1);app.change();app.tick(3000);
    assertNoUploadOrNavigation(app);
    box.childNodes.splice(1,0,sample.block);
    sample.reveal();app.change();app.tick(4000);
    assert.equal(sample.clicks,0);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),['Before\n  x^2\nAfter','Answer']);
  }
});

test('a prompt cannot use an editor viewport or an unverified copy attribute as code',()=>{
  for (const history of [false,true]) for (const partial of [
    codeSample('Private copy value',{hydrated:true,untrusted:true}),
    element({matches:selector=>selector.includes('.cm-editor'),childNodes:[textNode('Viewport only')]}),
  ]) {
    const box=element({childNodes:[textNode('Before'),partial,textNode('After')]});
    const app=promptPage(box,[],history);
    assertNoUploadOrNavigation(app,4000);
    box.childNodes[1]=codeSample('  line 1\nline 2');
    app.change();app.tick(4000);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),['Before\n  line 1\nline 2\nAfter','Answer']);
  }
});

test('confirmed history omits a page title echoing the opening prompt for a New chat link',()=>{
  const app=browser({panels:[singleScreen(messagePair(1,'Private question','Reply'))]});
  app.document.title='Private question — ChatGPT';
  confirmHistory(app,[{...historyLink(mainPath),innerText:'New chat'}]);
  app.tick(4000);
  assert.equal(app.requests[0].data.title,undefined);
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),['Private question','Reply']);
  app.respond();app.tick(4000);
  app.assertStatus(/History sync finished/);
});

testEach('an empty visible prompt blocks its answer until the text arrives',
  [false,true],history=>{
    const prompt=textNode('  ');
    const app=promptPage(prompt,[],history);
    assertNoUploadOrNavigation(app,4500);
    prompt.nodeValue='Loaded';
    app.change();app.tick(4000);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),['Loaded','Answer']);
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
    ...messagePair(3,'B','C',middle),
    ...messagePair(5,'D','E',pinned),
  ]);
  main.scrollHeight=20488;
  Object.defineProperty(main,'scrollTop',{get:()=>position,set:value=>{
    // Loading older turns after Home can keep the page anchored far from zero.
    position=value===0?[4200,0.5,0][Math.min(resets++,2)]:value;
  }});
  const other=panel(id(91),[{...message(20,'Other'),buttons:[unsafe]},message(21,'Hidden','assistant')],{hidden:true});
  const app=historyPage(main,other);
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
  assertHistoryAdvance(app,{delay:3600});
  assert.equal(resets,5);
  assert.equal(clicks,1);
});

test('confirmed history rechecks the beginning when older turns mount while still at zero',()=>{
  let loaded=false;
  const older={turn:1,offset:40,mounted:()=>loaded};
  const later={turn:2,offset:148};
  const main=singleScreen([
    ...messagePair(1,'Earlier prompt','Earlier reply',older),
    ...messagePair(3,'Later prompt','Later reply',later),
  ]);
  const app=browser({panels:[main]});
  confirmHistory(app,[historyLink(mainPath)]);app.tick(400);
  loaded=true;
  main.scrollHeight+=108;
  app.tickWithoutUploads(2000);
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
    return messagePair(2*index+1,'Question '+index,'Answer '+index,row);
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
  const app=historyPage(main);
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
  app.tickAndCheckUploads(1,10000);
  assert.equal(app.main.scrollTop,0);
  app.respond();app.tick(3000);
  assert.deepEqual(app.requests[1].data.messages.map(m=>m.id),[id(21),id(22)]);
  assert.equal(app.requests[1].data.active_leaf_id,undefined);
  assert.equal(app.main.scrollTop,0);
  app.respond();app.tick(3200);
  assert.deepEqual(app.requests[2].data.messages.map(m=>m.id),[id(22)]);
  assert.equal(app.requests[2].data.active_leaf_id,id(22));
  assert.deepEqual(app.state.navigations,[]);
  assertHistoryAdvance(app,{delay:4000});
  assert.equal(app.visits(),5);
});

function acknowledgeOrder(app) {
  const {details,data}=app.requests.at(-1);
  details.onload({status:200,finalUrl:details.url,
    responseHeaders:'Content-Type: application/json\r\nx-contextshare-chatgpt-order: following_message_ids\r\n',
    response:{ok:true,session_id:'synthetic',accepted:data.messages.length,receipt:{conversation_id:data.conversation_id,
      active_leaf_id:data.active_leaf_id ?? null,message_ids:data.messages.map(m=>m.id)}}});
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
  assertHistoryAdvance(app,{delay:5500});
  assert.equal(app.requests.length,3);
});

test('history retries the complete long reply and waits for its receipt before navigating',()=>{
  const prompt='字'.repeat(103562), reply='文'.repeat(103562);
  const app=historyPage(singleScreen(messagePair(1,prompt,reply,{turn:1})));
  app.tick(3000);
  assert.deepEqual(app.requests[0].data.messages,[{id:id(1),role:'user',content:prompt}]);
  assert.equal(app.requests[0].data.active_leaf_id,undefined);
  app.respond();app.tick();
  assert.deepEqual(app.requests[1].data.messages,[{id:id(2),role:'assistant',content:reply}]);
  assert.equal(app.requests[1].data.active_leaf_id,id(2));
  // A retry waits five seconds and requires a second stable snapshot.
  app.respond(503);app.tick(5000+1800-1);
  assert.equal(app.requests.length,2);
  app.tick(1);
  assert.equal(app.requests[2].details.data,app.requests[1].details.data);
  assert.deepEqual(app.state.navigations,[]);
  assertHistoryAdvance(app,{duplicate:2});
  assert.equal(app.requests.length,3);
});

test('a near-limit prepend can omit the URL but must keep its acknowledged successor',()=>{
  const limit=500*1024;
  const body={conversation_id:id(91),title:'Checkout',messages:[{id:id(1),role:'user',content:''}]};
  const capacity=fields=>limit-Buffer.byteLength(JSON.stringify({...body,...fields}));
  const ordered=capacity({following_message_ids:[id(2)]});
  for (const length of [capacity({source_url:origin+mainPath}),ordered,ordered+1]) {
    const app=browser(), known=message(2,'Saved'), content='x'.repeat(length);
    app.render([known]);app.tick();acknowledgeOrder(app);
    app.render([message(1,content),known,message(3,'New tail')]);app.tick();
    if (length>ordered) {
      app.assertStatus(/ordering information exceed the 500 KiB import limit/);
      app.change();app.tickAndCheckUploads(1,10000);
      continue;
    }
    const prepend=app.requests[1];
    assert.deepEqual(prepend.data.messages,[{id:id(1),role:'user',content}]);
    assert.deepEqual(prepend.data.following_message_ids,[id(2)]);
    assert.equal(prepend.data.source_url,undefined);
    assert.equal(prepend.data.active_leaf_id,undefined);
    assert.equal(Buffer.byteLength(prepend.details.data),limit-ordered+length);
    app.respond(503);app.tick(7000);
    assert.equal(app.requests[2].details.data,prepend.details.data);
    app.respond();app.tick();
    assert.deepEqual(app.requests[3].data.messages.map(m=>m.id),[id(3)]);
    assert.equal(app.requests[3].data.source_url,origin+mainPath);
    assert.equal(app.requests[3].data.active_leaf_id,id(3));
  }
});

testEach('late turns split at the byte cap and acknowledged boundary only for servers advertising support',
  [true,false],supported=>{
    const app=browser(), known=message(3,'Saved');
    app.render([known]);app.tick();
    assert.equal(app.requests[0].data.following_message_ids,undefined);
    if (supported) acknowledgeOrder(app); else app.respond();
    app.render([message(1,'字'.repeat(103562)),message(2,'文'.repeat(103562)),known,message(4,'New tail')]);
    app.tickAndCheckUploads(2,8000);
    assert.deepEqual(app.requests[1].data.messages.map(m=>m.id),[id(1)]);
    app.respond();app.tick();
    assert.deepEqual(app.requests[2].data.messages.map(m=>m.id),supported?[id(2)]:[id(2),id(4)]);
    for (const request of app.requests.slice(1)) {
      assert.ok(Buffer.byteLength(request.details.data)<=500*1024);
      assert.deepEqual(request.data.following_message_ids,supported?[id(3)]:undefined);
    }
    app.respond();app.tickAndCheckUploads(supported?4:3);
    if (supported) {
      assert.deepEqual(app.requests[3].data.messages.map(m=>m.id),[id(4)]);
      assert.equal(app.requests[3].data.following_message_ids,undefined);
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
  const mount=()=>singleScreen(messagePair());
  const app=browser({panels:[mount()]});
  confirmHistory(app,[historyLink(mainPath)]);
  for (let render=0;render<7;render++) {
    app.tick(400);
    app.remountPanels([mount()]);
  }
  assert.equal(app.requests.length,1);
  assert.deepEqual(app.requests[0].data.messages.map(m=>m.id),[id(1),id(2)]);
  app.respond();app.tick();
  app.assertStatus(/finished for 1 chat\./);
});

test('cycling Home identities stop without sending, advancing or resuming from an unrelated render',()=>{
  const app=delayedHistory({first:6,home:visit=>visit%2?6:1});
  app.tick(36000);
  assert.equal(app.visits(),3);
  assert.match(app.alerts.at(-1),/History sync paused.*oldest.*retry/);
  app.change();app.tick(5000);
  assertNoUploadOrNavigation(app);
});

testEach('lost overlap or failed expansion stops the queue with guidance instead of skipping a gap',
  ['overlap','expansion','cancel'],blocked=>{
    let clicks=0;
    const more=element({tagName:'BUTTON',innerText:'Show more',click:()=>{clicks++;}});
    const first={turn:1,offset:84,height:blocked==='expansion'?200:20000,mounted:top=>top<19000};
    const main=panel(id(91),[
      {...message(1,'Prompt'),...first,buttons:blocked==='overlap'?[]:[more]},
      {...message(2,'First','assistant'),...first},
      {...message(3,'Pinned','assistant'),turn:3,offset:blocked==='expansion'?296:20328,height:130},
    ]);
    main.scrollHeight=blocked==='expansion'?main.clientHeight:20488;
    const app=historyPage(main);
    if (blocked==='cancel') app.action('Cancel history sync');
    app.tick(3500);
    app.tick(33000);
    assert.equal(clicks,blocked==='expansion'?1:0);
    assertNoQueuedNavigation(app);
    assert.deepEqual(app.requests,[]);
    if (blocked==='cancel') assert.equal(main.scrollTop,300);
    else assert.match(app.alerts.at(-1),/History sync paused.*retry/);
  });

function syncedChat(options) {
  const app=browser(options);
  app.tick(options.path?.startsWith('/g/g-p-')?6000:2500);
  app.respond();
  app.tick();
  return app;
}

test('large histories keep the regular row for pinned duplicates and recheck an already open first chat',()=>{
  const paths=Array.from({length:611},(_,i)=>'/c/'+id(i+1));
  const project='/g/g-p-'+id(23)+'-example'+paths[1];
  const app=syncedChat({path:paths[0]});
  confirmHistory(app,[historyLink(project),historyLink(paths[0]),
    ...paths.slice().reverse().map(path=>historyLink(path))]);
  assert.match(app.state.confirmations.at(-1),/611 visible history chats/);
  assert.deepEqual(app.state.navigations,[]);
  app.tickAndCheckUploads(2);
  assert.deepEqual(app.requests[0].data,app.requests[1].data);
  app.acknowledgeDuplicate(1);app.tick();
  assert.deepEqual(app.state.navigations,[origin+project]);
  const {config,tab}=app.state;
  assert.equal(tab.contextShareHistory.total,611);
  assert.deepEqual(tab.contextShareHistory.paths,[project,...paths.slice(2)]);
  const deadline=tab.contextShareHistory.until;
  const next=syncedChat({config,tab,path:project,start:deadline-10000});
  assert.deepEqual(next.state.navigations,[origin+paths[2]]);
  assert.ok(next.state.tab.contextShareHistory.until>deadline);
  const later=syncedChat({config,tab:next.state.tab,path:paths[2],start:deadline+1000});
  assert.deepEqual(later.state.navigations,[origin+paths[3]]);
  const expired=syncedChat({config,tab,path:project,start:deadline+1000});
  assertNoQueuedNavigation(expired);
  const older=structuredClone(tab);
  delete older.contextShareHistory.scroll;
  const previousVersion=syncedChat({config,tab:older,path:project});
  assertNoQueuedNavigation(previousVersion);
});

test('one-tab history sorts dated chats and advances only after every stable chunk is acknowledged',()=>{
  const first='/c/'+id(55);
  const app=browser({path:'/'});
  confirmHistory(app,[historyLink(first,'2026-01-01T00:00:00Z'),historyLink(mainPath,'2026-01-02T00:00:00Z')]);
  assert.deepEqual(app.state.navigations,[origin+first]);
  const config=app.state.config;
  const initial=browser({config,path:first,tab:app.state.tab});
  const messages=Array.from({length:22},(_,i)=>message(10+i,'Example '+i));
  const single=browser({config,path:first});
  for (const tab of [initial,single]) {
    tab.render(messages);tab.tick();tab.respond();tab.tick();
    assert.deepEqual(tab.state.navigations,[]);
    assert.equal(tab.requests.length,2);
    tab.acknowledgeDuplicate(1);
    tab.tick(1000);
    assert.deepEqual(tab.state.navigations,[]);
    tab.tick();
  }
  assert.deepEqual(initial.requests.map(r=>r.data),single.requests.map(r=>r.data));
  assert.deepEqual(initial.state.navigations,[origin+mainPath]);
  assert.deepEqual(single.state.navigations,[]);
  const final=syncedChat({config,tab:initial.state.tab});
  assertNoQueuedNavigation(final);
  final.assertStatus(/finished for 2 chats/);
});

test('cancel, pause, account rotation, a different chat or an import conflict stops history traversal',()=>{
  const first='/c/'+id(52);
  const app=browser({path:'/'});
  confirmHistory(app,[historyLink(mainPath),historyLink(first)]);
  const {config,tab}=app.state;
  for (const action of ['cancel','pause','rotate','navigate','conflict','hidden','empty']) {
    const current=browser({config,tab,path:first});
    if (action==='empty') current.render([]);
    current.tick();
    if (action==='cancel') current.action('Cancel history sync');
    if (action==='pause') current.action('Disable');
    if (action==='rotate') current.remote({...setup,token:'pcp_cgpt_'+'a'.repeat(64)});
    if (action==='navigate') current.navigate(mainPath);
    if (action==='hidden') current.hide(true);
    if (action!=='empty') current.respond(action==='conflict'?409:200,0);
    current.tick(5000);
    assertNoQueuedNavigation(current);
  }
  for (const options of [{config:{...config,revision:randomUUID()},path:first},{config,path:mainPath}]) {
    const current=syncedChat({tab,...options});
    assert.deepEqual(current.state.navigations,[]);
  }
});
