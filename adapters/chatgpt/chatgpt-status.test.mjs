import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertHistoryAdvance, assertNoQueuedNavigation, assertNoUploadOrNavigation, browser, confirmHistory, historyLink,
  id, mainPath, message, messagePair, origin, setup, singleScreen, testEach, token,
} from './chatgpt-fixture.mjs';

const config={...setup,revision:'active'};
const turns=messagePair(1,'Private question '+token,'Private reply');
const one='1 message confirmed in this chat.';
const two='2 messages confirmed in this chat.';
const completed='History sync finished for 2 chats. 0 remaining. '+two;
const first='Chat 1 of 2. 0 chats confirmed, 2 remaining. ';

function status(app) {
  app.action('Status');
  return app.alerts.at(-1);
}

function assertSummary(app,summary) {
  assert.equal(status(app),'ContextShare v1.2.0 · '+summary);
}

function finalChat() {
  const app=browser({config,tab:{contextShareHistory:{
    paths:[mainPath],total:2,revision:config.revision,until:60000,scroll:true,
  }}});
  app.render(turns);
  app.tick();
  app.acknowledgeDuplicate(0);
  app.tick(3000);
  return app;
}

test('Status reports the installed version before configuration without reading sidebar history',()=>{
  const app=browser({config:null});
  assertSummary(app,'Not configured.');
  assert.equal(app.state.historyReads,0);
  assertNoUploadOrNavigation(app,5000);
});

test('a single confirmed queue carries only numeric progress across pages and counts repeated IDs once',()=>{
  const initial=browser({config});
  initial.render(turns);
  confirmHistory(initial);
  initial.tick();
  initial.respond(409,0,{code:'SESSION_LOCKED',error:'Private diagnostic'});
  assert.match(status(initial),/0 chats confirmed, 2 remaining\. 1 rejected upload attempt\. History sync paused/);
  initial.action('Retry paused history sync');
  initial.tick();
  initial.respond(200,1,{ok:true,session_id:'synthetic',accepted:1});
  initial.tick(3000);
  const next='/c/'+id(50);
  assert.deepEqual(initial.state.navigations,[origin+next]);
  const {tab}=initial.state, {until,transfer}=tab.contextShareHistory;
  assert.deepEqual(tab,{contextShareHistory:{
    paths:[next],total:2,revision:config.revision,until,transfer,scroll:true,showSource:true,showCodeSource:true,
    confirmedMessages:2,addedMessages:1,rejectedUploads:1,
  }});
  const final=browser({config,tab,path:next});
  final.render(messagePair(5,'Private second question','Private second reply'));
  final.tick();
  const progress='Chat 2 of 2. 1 chat confirmed, 1 remaining. 2 messages in completed chats (1 new, 1 already recorded). '+
    '1 rejected upload attempt. ';
  assertSummary(final,progress+'Syncing visible messages.');
  final.respond(503);
  assertSummary(final,progress+'ChatGPT sync could not confirm delivery. Retrying while this conversation is open.');
  final.tick(7000);
  final.acknowledgeDuplicate(1);
  final.tick(3000);
  assertSummary(final,'History sync finished for 2 chats. 0 remaining. '+
    '4 messages in completed chats (1 new, 3 already recorded). 1 rejected upload attempt. '+two);
  assertNoQueuedNavigation(final);
  assert.equal(final.state.confirmations.length,0);
  assert.doesNotMatch([...initial.alerts,...final.alerts].join(' '),/Private|pcp_cgpt_|https:|a654d321|synthetic|active/);
  final.action('Disable');
  assertSummary(final,'Sync is paused.');
});

testEach('invalid saved totals cannot restore a history queue',[
  {confirmedMessages:2},{confirmedMessages:1,addedMessages:2,rejectedUploads:0},
  {confirmedMessages:'Private diagnostic',addedMessages:0,rejectedUploads:1},
  {confirmedMessages:1,addedMessages:1,rejectedUploads:-1},
  {confirmedMessages:1,addedMessages:1,rejectedUploads:1.5},
  {confirmedMessages:Number.MAX_SAFE_INTEGER+1,addedMessages:1,rejectedUploads:0},
],counts=>{
  const app=browser({config,tab:{contextShareHistory:{
    paths:[mainPath,'/c/'+id(50)],total:3,revision:config.revision,until:60000,scroll:true,...counts,
  }}});
  app.tick();
  app.respond();
  app.tick(4000);
  assertSummary(app,one);
  assertNoQueuedNavigation(app);
});

testEach('a busy transcript root holds automatic and queued uploads until the final reply is visible',
  [false,true],history=>{
    const root=singleScreen(messagePair(1,'Question','Still writing'));
    root.matches=selector=>selector.includes('[aria-busy="true"]');
    const app=browser({panels:[root],history});
    assertNoUploadOrNavigation(app,5500);
    assert.match(status(app),/Waiting for the current reply to finish/);
    app.remountPanels([singleScreen(messagePair())]);
    app.tickAndCheckUploads(1,4000);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),['Question','Answer']);
    if (history) assertHistoryAdvance(app);
    else assertNoQueuedNavigation(app);
  });

testEach('a mismatched delivery receipt never marks the chat or advances history',
  ['missing','conversation','leaf','order'],variant=>{
    const values=new Map();
    const app=browser({config:{...config,bindingId:id(65)},values});
    app.render(turns);
    confirmHistory(app);
    app.tickAndCheckUploads(1);
    const {data,details}=app.requests[0];
    assert.equal(details.headers['X-ContextShare-ChatGPT-Receipt'],'1');
    const receipt={conversation_id:data.conversation_id,active_leaf_id:data.active_leaf_id ?? null,
      message_ids:data.messages.map(m=>m.id)};
    if (variant==='conversation') receipt.conversation_id=id(72);
    if (variant==='leaf') receipt.active_leaf_id=id(73);
    if (variant==='order') receipt.message_ids.reverse();
    app.respond(200,0,{ok:true,session_id:'synthetic',accepted:0,receipt:variant==='missing'?null:receipt});
    assert.match(status(app),/receipt did not match/);
    assert.equal(values.size,0);
    app.tick(5000);
    assertNoQueuedNavigation(app);
  });

testEach('permanent marks require the same binding, a signed-in account and a successful active leaf',
  ['accepted','duplicate','rejected','stale','sign-out','partial','legacy'],variant=>{
    const values = new Map();
    const bindingId = id(65);
    const app = browser({config:variant==='legacy'?config:{...config,bindingId},values});
    if (variant==='partial') app.render(Array.from({length:21},(_,i)=>message(i+1,'Synthetic turn')));
    app.tickAndCheckUploads(1);
    if (variant==='stale') app.remote({...config,token:'pcp_cgpt_'+'b'.repeat(64),bindingId:id(66)});
    if (variant==='sign-out') {app.state.account=false;app.change();}
    if (variant==='duplicate') app.acknowledgeDuplicate(0);
    else app.respond(variant==='rejected'?409:200);
    if (variant!=='accepted' && variant!=='duplicate') return assert.equal(values.size,0);
    assert.deepEqual([...values.keys()],['contextshare-chatgpt-1-receipt-'+bindingId+'-'+id(91)]);
    assert.ok(Number.isSafeInteger([...values.values()][0]));
    app.tickAndCheckUploads(1,5000);
    const repeat=browser({config:{...config,bindingId},values});
    repeat.tickAndCheckUploads(1);
    assert.deepEqual(repeat.requests[0].data,app.requests[0].data);
  });

test('a failed mark write does not lose or repeat the acknowledged transcript',()=>{
  const values=new Map();
  values.set=()=>{throw Error('private diagnostic');};
  const app=browser({config:{...config,bindingId:id(65)},values});
  app.tick();app.respond();app.tickAndCheckUploads(1,5000);
  assertSummary(app,one);
  assert.equal(values.size,0);
});

test('automatic sync reports unique receipts on demand after unrelated renders without another upload',()=>{
  const app=browser({config});
  app.document.title='Private title';
  app.render(turns);
  app.tick();
  assertSummary(app,'Syncing visible messages.');
  app.respond();
  assertSummary(app,two);
  app.change();
  app.tick(5000);
  assertSummary(app,two);
  app.render(turns);
  app.tick(5000);
  assertSummary(app,two);
  assert.equal(app.alerts.length,4);
  assert.equal(app.requests.length,1);
  assert.deepEqual(app.state.tab,{});
  assert.deepEqual(app.state.config,config);
  assert.equal(app.state.historyReads,0);
});

test('duplicate receipts count once and a repeated leaf waits for a fresh acknowledgement',()=>{
  const app=browser();
  app.render(turns);
  app.tick();
  app.acknowledgeDuplicate(0);
  assertSummary(app,two);
  app.render([turns[0]]);
  app.tick();
  assert.deepEqual(app.requests[1].data.messages.map(item=>item.id),[id(1)]);
  assertSummary(app,'Syncing visible messages. '+one);
  app.respond(503);
  assert.match(status(app),/could not confirm delivery.*1 message confirmed in this chat\.$/);
  app.tick(7000);
  app.acknowledgeDuplicate(2);
  assertSummary(app,two);
  app.tickAndCheckUploads(3,5000);
  assertSummary(app,two);
});

test('receipt counts include only acknowledged chunks and omit a rejected update through cancellation',()=>{
  const app=browser({config});
  app.render(Array.from({length:22},(_,i)=>message(i+1,'Private turn '+i)));
  confirmHistory(app);
  app.tick();
  app.respond();
  app.tick();
  assertSummary(app,first+'Syncing visible messages. 20 messages confirmed in this chat.');
  app.acknowledgeDuplicate(1);
  assertSummary(app,first+'22 messages confirmed in this chat.');
  app.render([message(1,'Private turn 0')]);
  app.tick();
  assert.deepEqual(app.requests[2].data.messages.map(item=>item.id),[id(1)]);
  app.respond(409,2,{code:'MESSAGE_CONFLICT',error:'Private diagnostic'});
  const paused=status(app);
  assert.match(paused,/Chat 1 of 2\..*1 rejected upload attempt\. History sync paused.*Retry paused history sync.*21 messages confirmed in this chat\.$/);
  assert.doesNotMatch(paused,/Private|22 messages|finished for/);
  app.action('Cancel history sync');
  assertSummary(app,'History sync cancelled. Normal sync remains enabled. 21 messages confirmed in this chat.');
  app.change();
  app.tickAndCheckUploads(3,5000);
  assert.deepEqual(app.state.navigations,[]);
});

test('manual sync forgets the old receipts until the server confirms the recheck',()=>{
  const app=browser();
  app.tick();
  app.respond();
  assertSummary(app,one);
  app.action('Sync this chat now');
  assert.doesNotMatch(status(app),/confirmed in this chat/);
  app.tick();
  assert.deepEqual(app.requests[1].data,app.requests[0].data);
  app.respond(409);
  assert.match(status(app),/sync stopped.*409/);
  assert.doesNotMatch(status(app),/confirmed in this chat/);
  app.action('Sync this chat now');
  app.tick();
  app.acknowledgeDuplicate(2);
  assertSummary(app,one);
});

testEach('a branch change cannot replace the receipt for an interrupted or rejected active leaf',
  ['503','409','hidden','timeout'],reason=>{
    const app=browser({config});
    app.render(turns);
    confirmHistory(app);
    app.tick();app.respond();
    app.render([turns[0]]);
    app.tick();
    assert.equal(app.requests[1].data.active_leaf_id,id(1));
    if (reason==='hidden') app.hide(true);
    else if (reason==='timeout') app.tick(30000);
    else app.respond(Number(reason));
    // The original ID is still present as a non-leaf on this other branch.
    app.render([turns[0],message(3,'Other branch','assistant')]);
    if (reason==='hidden') app.hide(false);
    if (reason==='409') app.action('Retry paused history sync');
    app.tick(7000);
    assert.deepEqual(app.requests[2].data.messages.map(item=>item.id),[id(3)]);
    assert.equal(app.requests[2].data.active_leaf_id,id(3));
    app.respond();
    app.acknowledgeDuplicate(1);
    app.tickAndCheckUploads(3,40000);
    assertNoQueuedNavigation(app);
    app.assertStatus(/History sync paused.*unconfirmed message update.*2 messages confirmed in this chat/);
    app.render([turns[0]]);
    app.action('Retry paused history sync');
    app.tick();
    assert.equal(app.requests[3].details.data,app.requests[1].details.data);
    app.acknowledgeDuplicate(3);
    assertSummary(app,first+(reason==='409'?'1 rejected upload attempt. ':'')+'3 messages confirmed in this chat.');
    app.tick(3000);
    assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
  });

test('a completed history count survives harmless renders on the same chat and appears only once',()=>{
  const app=finalChat();
  assertSummary(app,completed);
  app.change();
  app.tick(5000);
  assertSummary(app,completed);
  app.hide(true);
  assert.doesNotMatch(status(app),/confirmed in this chat|finished for/);
  app.hide(false);
  app.tick();
  assertSummary(app,completed);
  assert.equal(app.requests.length,1);
  assertNoQueuedNavigation(app);
  confirmHistory(app,[historyLink(mainPath)]);
  app.tick();
  assertSummary(app,'Chat 1 of 1. 0 chats confirmed, 1 remaining. Syncing visible messages.');
  app.acknowledgeDuplicate(1);
  app.tick(3000);
  assertSummary(app,'History sync finished for 1 chat. 0 remaining. 2 messages in completed chats (0 new, 2 already recorded). '+two);
});

testEach('an old completion and its counts never follow another chat, account, page or connection',[
  app=>app.navigate('/c/'+id(90)),app=>app.navigate('/share/'+id(91)),
  app=>{app.location.search='?temporary-chat=true';app.change();},
  app=>{app.state.account=false;app.change();},
  app=>app.remote({...config,revision:'rotated'}),
  app=>app.remote({...config,token:'pcp_cgpt_'+'a'.repeat(64)}),
  app=>{app.leave();app.restore();},app=>app.action('Disable'),
  app=>{app.answers.push(true);app.action('Unbind');},
],change=>{
  const app=finalChat();
  assertSummary(app,completed);
  change(app);
  app.tick(600);
  assert.doesNotMatch(status(app),/confirmed in this chat|finished for/);
  app.state.account=true;
  app.location.search='';
  app.navigate(mainPath);
  app.change();
  app.tick(600);
  assert.doesNotMatch(status(app),/confirmed in this chat|finished for/);
});

test('only the newly opened chat contributes after a single-page navigation',()=>{
  const app=finalChat();
  app.navigate('/c/'+id(90));
  app.render([message(3,'Another private chat')]);
  app.tick();
  app.respond();
  assertSummary(app,one);
  app.navigate(mainPath);
  app.render(turns);
  app.tickAndCheckUploads(2);
  assert.doesNotMatch(status(app),/confirmed in this chat|finished for/);
});

testEach('the status panel checks for a missed pause, disconnect or rotation before reporting receipts',
  [undefined,{...config,enabled:false},{...config,revision:'rotated'}],value=>{
    const app=finalChat();
    const stale=app.command('Status');
    assertSummary(app,completed);
    app.state.config=value;
    stale();
    assert.doesNotMatch(app.alerts.at(-1),/confirmed in this chat|finished for/);
    if (!value) assertSummary(app,'Not configured.');
    else if (!value.enabled) assertSummary(app,'Sync is paused.');
    else assertSummary(app,'Checking the open conversation.');
    assert.equal(app.requests.length,1);
  });
