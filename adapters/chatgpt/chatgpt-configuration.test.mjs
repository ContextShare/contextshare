import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertNoQueuedNavigation, batchCommand, browser, confirmHistory, id, mainPath, message, origin, setup, testEach, token,
} from './chatgpt-fixture.mjs';

const active = {...setup,revision:'original'};
const replacement = 'pcp_cgpt_'+'b'.repeat(64);
const warning = /Sync stopped in this tab.*Tampermonkey.*Other tabs.*Revoke.*Connections.*Bind/;
const paired = {token:replacement,bindingId:id(72),expiresAt:'2032-05-10T00:00:00Z'};
const unbound = {config:null,pairMock:async()=>paired,unpairMock:async()=>true};

function bind(app) {
  app.answers.push(true);
  return app.action('Bind');
}

function assertStopped(app,uploads=0) {
  assert.equal(app.alerts.length,1);
  assert.match(app.alerts[0],warning);
  assert.doesNotMatch(app.alerts[0],/pcp_cgpt_|private diagnostic/i);
  assert.deepEqual(app.menuLabels(),['ContextShare · Enable','ContextShare · Bind']);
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

for (const action of ['Disable','Unbind','Bind','Enable','Token rejection']) {
  for (const failure of ['throws','discards the change','fails on readback']) {
    test(action+' stops this tab when the settings write '+failure,async()=>{
      const original=action==='Enable'?{...active,enabled:false}:action==='Bind'?null:active;
      const app=browser({...unbound,config:original});
      const stale=app.command(original?.enabled?'Sync this chat now':'Enable');
      const uploads=original?.enabled?1:0;
      app.tickAndCheckUploads(uploads);
      app.state.writeConfig=value=>{
        if (failure==='throws') throw Error('private diagnostic '+token);
        if (failure==='discards the change') return original;
        app.state.storageUnavailable=true;
        return value;
      };
      if (action==='Token rejection') app.respond(401);
      else {
        if (action==='Unbind'||action==='Bind') app.answers.push(true);
        await app.action(action);
      }
      if (uploads && action!=='Token rejection') {
        assert.equal(app.requests[0].aborted,true);
        app.respond(401);
      }
      stale();
      assertStopped(app,uploads);
    });
  }
}

testEach('binding checks the exact credential, enabled flag, binding identity, expiry and fresh revision',[
  value=>({...value,token}),value=>({...value,enabled:false}),value=>({...value,revision:'original'}),
  value=>({...value,bindingId:id(74)}),value=>({...value,expiresAt:undefined}),
],async change=>{
  const app=browser(unbound);
  app.state.writeConfig=change;
  await bind(app);
  assertStopped(app);
  app.state.writeConfig=undefined;
  await bind(app);
  app.tickAndCheckUploads(1);
  assert.equal(app.requests[0].details.headers.Authorization,'Bearer '+replacement);
  assert.match(app.state.confirmations.at(-1),/already open.*other tabs.*separate.*Sync all sidebar history \(oldest first\)/);
  assert.equal(app.state.historyReads,0);
  assertNoQueuedNavigation(app);
});

testEach('binding preserves a change made in another tab during consent or polling',[
  'consent','polling','listener',
],async phase=>{
  const revoked=[];
  const app=browser({...unbound,pairMock:async()=>{
    if (phase==='listener') app.remote(active);
    else app.state.config=active;
    return paired;
  },unpairMock:async value=>{revoked.push(value.bindingId);return true;}});
  if (phase==='consent') app.answers.shift=()=>{app.state.config=active;return true;};
  await bind(app);
  assert.equal(app.state.config,active);
  assert.deepEqual(revoked,phase==='consent'?[]:[paired.bindingId]);
  assert.match(app.alerts[0],/Binding canceled.*another tab.*Bind again/);
  assert.doesNotMatch(app.alerts[0],/pcp_cgpt_/);
  app.tickWithoutUploads(60000);
  assertNoQueuedNavigation(app);
});

test('declining a binding request or unbind preserves the prior state',async()=>{
  const app=browser(unbound);
  app.answers.push(false);
  await app.action('Bind');
  assert.equal(app.state.config,null);
  app.tickWithoutUploads();
  const paused={...active,enabled:false};
  const other=browser({config:paused});
  other.answers.push(false);
  await other.action('Unbind');
  assert.equal(other.state.config,paused);
  other.tickWithoutUploads();
});

testEach('binding stops on a failed settings read until an explicit retry',['entry','confirmation'],async stage=>{
  const app=browser(unbound);
  if (stage==='entry') app.state.storageUnavailable=true;
  else app.answers.shift=()=>{app.state.storageUnavailable=true;return true;};
  await app.action('Bind');
  assert.equal(app.state.config,null);
  assert.equal(app.state.confirmations.length,stage==='entry'?0:1);
  assertStopped(app);
  delete app.answers.shift;
  await bind(app);
  app.tickAndCheckUploads(1);
  assert.equal(app.requests[0].details.headers.Authorization,'Bearer '+replacement);
});

testEach('a missed connection change cannot make a stop command adopt or overwrite a replacement',
  ['Disable','Unbind'],async action=>{
    const app=browser({config:active});
    const newer={...active,token:replacement,revision:'newer'};
    app.state.config=newer;
    if (action==='Unbind') app.answers.push(true);
    await app.action(action);
    assert.equal(app.state.config,newer);
    assertStopped(app);
  });

test('two menu toggles follow state and a failed revoke leaves no local access',async()=>{
  const app=browser({...unbound,unpairMock:async()=>false});
  await bind(app);
  assert.deepEqual(app.menuLabels(),['ContextShare · Disable','ContextShare · Unbind']);
  app.action('Disable');
  assert.deepEqual(app.menuLabels(),['ContextShare · Enable','ContextShare · Unbind']);
  app.action('Enable');
  app.answers.push(true);
  await app.action('Unbind');
  assert.deepEqual(app.menuLabels(),['ContextShare · Enable','ContextShare · Bind']);
  assert.equal(app.state.config,undefined);
  assert.match(app.status(),/Disconnected here.*Connections/);
  app.tickWithoutUploads();
});

test('a failed Status read warns once and rejects stale history commands after storage recovers',()=>{
  const app=browser({config:active});
  const stale=app.command(batchCommand);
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
  app.action('Disable');
  app.leave();
  assert.deepEqual([...values.values()],[{transfer,until}]);
  assert.match(app.alerts[0],warning);
  app.restore();app.tickWithoutUploads(60000);
  assert.deepEqual(app.state.navigations,[origin+mainPath]);
});
