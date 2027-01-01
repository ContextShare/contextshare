import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertNoQueuedNavigation, batchCommand, browser, confirmHistory, id, mainPath, message, origin, setup, testEach, token,
} from './chatgpt-fixture.mjs';

const active = {...setup,revision:'original'};
const replacement = 'pcp_cgpt_'+'b'.repeat(64);
const warning = /Sync stopped in this tab.*Tampermonkey.*Other tabs.*Revoke.*Settings.*Configure/;
const command = (app,label)=>[...app.menus.values()].find(item=>item.name==='ContextShare · '+label).fn;

function configure(app) {
  app.prompts.push(replacement);
  app.answers.push(true);
  app.action('Configure');
}

function assertStopped(app,uploads=0) {
  assert.equal(app.alerts.length,1);
  assert.match(app.alerts[0],warning);
  assert.doesNotMatch(app.alerts[0],/pcp_cgpt_|private diagnostic/i);
  assert.deepEqual([...app.menus.values()].map(item=>item.name),[
    'ContextShare · Open import settings','ContextShare · Configure','ContextShare · Status',
  ]);
  app.state.storageUnavailable=false;
  app.remote(active);
  app.hide(true);app.hide(false);
  app.leave();app.restore();
  app.navigate('/c/'+id(42));
  app.render([message(42,'New conversation')]);
  app.tickAndCheckUploads(uploads,60000);
  assertNoQueuedNavigation(app);
  app.assertStatus(warning);
  assert.deepEqual(app.alerts,[app.alerts[0],app.alerts[0]]);
}

for (const action of ['Pause sync','Disconnect','Configure','Resume sync','Token rejection']) {
  for (const failure of ['throws','discards the change','fails on readback']) {
    test(action+' stops this tab when the settings write '+failure,()=>{
      const resume=action==='Resume sync';
      const original=resume?{...active,enabled:false}:active;
      const app=browser({config:original});
      const stale=resume?command(app,action):command(app,'Sync this chat now');
      app.tickAndCheckUploads(resume?0:1);
      app.state.writeConfig=value=>{
        if (failure==='throws') throw Error('private diagnostic '+token);
        if (failure==='discards the change') return original;
        app.state.storageUnavailable=true;
        return value;
      };
      if (action==='Token rejection') app.respond(401);
      else if (action==='Configure') configure(app);
      else {
        if (action==='Disconnect') app.answers.push(true);
        app.action(action);
      }
      if (!resume && action!=='Token rejection') {
        assert.equal(app.requests[0].aborted,true);
        app.respond(401);
      }
      stale();
      assertStopped(app,resume?0:1);
    });
  }
}

testEach('Configure checks the exact token, enabled flag and fresh revision',[
  value=>({...value,token}),value=>({...value,enabled:false}),value=>({...value,revision:'original'}),
],change=>{
  const app=browser({config:active});
  app.state.writeConfig=change;
  configure(app);
  assertStopped(app);
  app.state.writeConfig=undefined;
  configure(app);
  app.tickAndCheckUploads(1);
  assert.equal(app.requests[0].details.headers.Authorization,'Bearer '+replacement);
  assert.match(app.state.confirmations.at(-1),/already open.*other tabs.*separate.*Sync all sidebar history \(oldest first\)/);
  assert.equal(app.state.historyReads,0);
  assertNoQueuedNavigation(app);
});

testEach('Configure preserves a change made in another tab while a dialog is open',[
  [active,undefined], [active,{...active,enabled:false}], [active,{...active,token:replacement}],
  [active,{...active,revision:'newer'}], [null,active],
],([config,newer])=>{
  const app=browser({config});
  // Simulate a missed storage event during confirmation and a delivered one during entry.
  if (config) app.answers.shift=()=>{app.state.config=newer;return true;};
  else app.prompts.shift=()=>{app.remote(newer);return replacement;};
  configure(app);
  assert.equal(app.state.config,newer);
  assert.match(app.alerts[0],/Configure canceled.*another tab.*Configure again/);
  assert.doesNotMatch(app.alerts[0],/pcp_cgpt_/);
  app.tickWithoutUploads(60000);
  assertNoQueuedNavigation(app);
});

test('declining Configure leaves the paused connection unchanged',()=>{
  const paused={...active,enabled:false};
  const app=browser({config:paused});
  app.prompts.push(replacement);
  app.answers.push(false);
  app.action('Configure');
  assert.equal(app.state.config,paused);
  app.tickWithoutUploads();
});

testEach('Configure stops on a failed settings read until an explicit retry',['entry','confirmation'],stage=>{
  const app=browser({config:null});
  if (stage==='entry') app.state.storageUnavailable=true;
  else {
    app.prompts.push(replacement);
    app.answers.shift=()=>{app.state.storageUnavailable=true;return true;};
  }
  app.action('Configure');
  assert.equal(app.state.config,null);
  assert.equal(app.state.confirmations.length,stage==='entry'?0:1);
  assertStopped(app);
  delete app.answers.shift;
  configure(app);
  app.tickAndCheckUploads(1);
  assert.equal(app.requests[0].details.headers.Authorization,'Bearer '+replacement);
});

testEach('a missed connection change cannot make a stop command adopt or overwrite the replacement',
  ['Pause sync','Disconnect'],action=>{
    const app=browser({config:active});
    const newer={...active,token:replacement,revision:'newer'};
    app.state.config=newer;
    if (action==='Disconnect') app.answers.push(true);
    app.action(action);
    assert.equal(app.state.config,newer);
    assertStopped(app);
  });

test('a failed Status read warns once and rejects stale history commands after storage recovers',()=>{
  const app=browser({config:active});
  const stale=command(app,batchCommand);
  app.state.storageUnavailable=true;
  app.action('Status');
  app.state.storageUnavailable=false;
  stale();
  assert.equal(app.state.historyReads,0);
  assertStopped(app);
});

test('a storage failure in a hidden tab warns on return after a frozen page is restored',()=>{
  const app=browser({config:active});
  app.hide(true);
  app.state.storageUnavailable=true;
  app.remote(active);
  assert.deepEqual(app.alerts,[]);
  app.leave();app.restore();
  app.hide(false);
  assertStopped(app);
});

test('a failed configuration upgrade cannot start a confirmed history queue',()=>{
  const app=browser({path:'/'});
  app.state.writeConfig=()=>setup;
  confirmHistory(app);
  assert.equal(app.state.confirmations.length,1);
  assertStopped(app);
});

test('a rejection in a history run reports a failed pause once and clears the queue',()=>{
  const app=browser({config:active,history:true});
  app.tickAndCheckUploads(1);
  app.state.writeConfig=()=>active;
  app.respond(401);
  assertStopped(app,1);
});

test('a failed pause during departure marks the approved transfer cancelled before pagehide',()=>{
  const values=new Map();
  const app=browser({path:'/',config:active,history:true,values,tabIO:{read:[{},{},{},{delay:2000}]}});
  const {transfer,until}=app.state.tab.contextShareHistory;
  app.state.writeConfig=()=>active;
  app.action('Pause sync');
  app.leave();
  assert.deepEqual([...values.values()],[{transfer,until}]);
  assert.match(app.alerts[0],warning);
  app.restore();app.tickWithoutUploads(60000);
  assert.deepEqual(app.state.navigations,[origin+mainPath]);
});
