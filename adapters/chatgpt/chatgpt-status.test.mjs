import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertHistoryAdvance, assertNoQueuedNavigation, assertNoUploadOrNavigation, browser, confirmHistory, historyLink,
  id, mainPath, message, messagePair, origin, setup, singleScreen, token,
} from './chatgpt-fixture.mjs';

const config={...setup,revision:'active'};
const turns=messagePair(1,'Private question '+token,'Private reply');
const one='1 message confirmed in this chat.';
const two='2 messages confirmed in this chat.';
const completed='History sync finished for 2 chats. '+two;

function status(app) {
  app.action('Status');
  return app.alerts.at(-1);
}

function assertSummary(app,summary) {
  assert.equal(status(app),'ContextShare · '+summary);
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

test('a busy transcript root holds automatic and queued uploads until the final reply is visible',()=>{
  for (const history of [false,true]) {
    const root=singleScreen(messagePair(1,'Question','Still writing'));
    root.matches=selector=>selector.includes('[aria-busy="true"]');
    const app=browser({panels:[root],history});
    assertNoUploadOrNavigation(app,5500);
    assert.match(status(app),/Waiting for the current reply to finish/);
    app.remountPanels([singleScreen(messagePair())]);
    app.tick(4000);
    assert.equal(app.requests.length,1);
    assert.deepEqual(app.requests[0].data.messages.map(m=>m.content),['Question','Answer']);
    if (history) assertHistoryAdvance(app);
    else assertNoQueuedNavigation(app);
  }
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
  app.tick(5000);
  assert.equal(app.requests.length,3);
  assertSummary(app,two);
});

test('receipt counts include only acknowledged chunks and omit a rejected update through cancellation',()=>{
  const app=browser({config});
  app.render(Array.from({length:22},(_,i)=>message(i+1,'Private turn '+i)));
  confirmHistory(app);
  app.tick();
  app.respond();
  app.tick();
  assertSummary(app,'Chat 1 of 2. Syncing visible messages. 20 messages confirmed in this chat.');
  app.acknowledgeDuplicate(1);
  assertSummary(app,'Chat 1 of 2. 22 messages confirmed in this chat.');
  app.render([message(1,'Private turn 0')]);
  app.tick();
  assert.deepEqual(app.requests[2].data.messages.map(item=>item.id),[id(1)]);
  app.respond(409,2,{code:'MESSAGE_CONFLICT',error:'Private diagnostic'});
  const paused=status(app);
  assert.match(paused,/Chat 1 of 2\. History sync paused.*Retry paused history sync.*21 messages confirmed in this chat\.$/);
  assert.doesNotMatch(paused,/Private|22 messages|finished for/);
  app.action('Cancel history sync');
  assertSummary(app,'History sync cancelled. Normal sync remains enabled. 21 messages confirmed in this chat.');
  app.change();
  app.tick(5000);
  assert.equal(app.requests.length,3);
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

test('a branch change cannot replace the receipt for an interrupted or rejected active leaf',()=>{
  for (const reason of ['503','409','hidden','timeout']) {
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
    app.tick(40000);
    assert.equal(app.requests.length,3);
    assertNoQueuedNavigation(app);
    app.assertStatus(/History sync paused.*unconfirmed message update.*2 messages confirmed in this chat/);
    app.render([turns[0]]);
    app.action('Retry paused history sync');
    app.tick();
    assert.equal(app.requests[3].details.data,app.requests[1].details.data);
    app.acknowledgeDuplicate(3);
    assertSummary(app,'Chat 1 of 2. 3 messages confirmed in this chat.');
    app.tick(3000);
    assert.deepEqual(app.state.navigations,[origin+'/c/'+id(50)]);
  }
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
  assertSummary(app,'Chat 1 of 1. Syncing visible messages.');
  app.acknowledgeDuplicate(1);
  app.tick(3000);
  assertSummary(app,'History sync finished for 1 chat. '+two);
});

test('an old completion and its counts never follow another chat, account, page or connection',()=>{
  for (const change of [
    app=>app.navigate('/c/'+id(90)),app=>app.navigate('/share/'+id(91)),
    app=>{app.location.search='?temporary-chat=true';app.change();},
    app=>{app.state.account=false;app.change();},
    app=>app.remote({...config,revision:'rotated'}),
    app=>app.remote({...config,token:'pcp_cgpt_'+'a'.repeat(64)}),
    app=>{app.leave();app.restore();},app=>app.action('Pause sync'),
    app=>{app.answers.push(true);app.action('Disconnect');},
  ]) {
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
  }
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
  app.tick();
  assert.equal(app.requests.length,2);
  assert.doesNotMatch(status(app),/confirmed in this chat|finished for/);
});

test('the Status menu checks for a missed pause, disconnect or rotation before reporting receipts',()=>{
  for (const value of [undefined,{...config,enabled:false},{...config,revision:'rotated'}]) {
    const app=finalChat();
    const stale=[...app.menus.values()].find(item=>item.name==='ContextShare · Status').fn;
    assertSummary(app,completed);
    app.state.config=value;
    stale();
    assert.doesNotMatch(app.alerts.at(-1),/confirmed in this chat|finished for/);
    if (!value) assertSummary(app,'Not configured.');
    else if (!value.enabled) assertSummary(app,'Sync is paused.');
    else assertSummary(app,'Checking the open conversation.');
    assert.equal(app.requests.length,1);
  }
});
