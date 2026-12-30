import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertNoUploadOrNavigation, attributes, batchCommand, browser, confirmHistory,
  element, id, mainPath, message, origin, setup, token,
} from './chatgpt-fixture.mjs';

const config={...setup,revision:'confirmed'};
const next='/c/'+id(50);
const other={unrelated:{keep:true}};
const history={
  paths:[mainPath,next],total:2,revision:config.revision,scroll:true,showSource:true,showCodeSource:true,
};
const arriving={...other,contextShareHistory:{...history,until:60000}};
const project='g-p-'+id(40);
const projectPath='/g/'+project+'-example'+mainPath;
const storageError=/Tampermonkey could not verify.*Reload/;
const navigationError='ContextShare · History sync stopped because the next chat did not open. Start history sync again to retry.';
const hiddenArrival='ContextShare · History sync stopped because the tab was hidden while opening a chat. Keep the tab visible and start history sync again.';

test('waits for the save callback and readback before navigating exactly once',()=>{
  const app=browser({path:'/',config,tab:other,tabIO:{
    save:[{delay:1200,repeat:10}],read:[{},{delay:800,repeat:10}],
  }});
  confirmHistory(app);
  app.tick(1199);
  assert.deepEqual(app.state.tab,other);
  assertNoUploadOrNavigation(app);
  app.tick(800);
  assert.deepEqual(app.state.tab,{...other,contextShareHistory:{...history,until:1801000}});
  assertNoUploadOrNavigation(app);
  app.tick(11000);
  assert.deepEqual(app.state.navigations,[origin+mainPath]);
  assert.deepEqual(app.requests,[]);
});

test('a thrown or blocked navigation releases ordinary sync without retrying the move',()=>{
  for (const throws of [false,true]) {
    const app=browser({path:'/c/'+id(77),config,tab:other});
    const assign=app.location.assign;
    if (throws) app.location.assign=url=>{assign(url);throw Error('navigation denied');};
    confirmHistory(app);
    if (!throws) {
      app.tick(29999);
      assert.equal(app.state.tab.contextShareHistory.total,2);
      assert.deepEqual(app.requests,[]);
      assert.deepEqual(app.alerts,[]);
      app.state.tab.unrelated={updated:true};
      app.tick(1);
    }
    assert.deepEqual(app.alerts,[navigationError]);
    assert.deepEqual(app.state.tab,throws?other:{unrelated:{updated:true}});
    app.tick();
    assert.equal(app.requests.length,1);
    assert.equal(app.requests[0].data.conversation_id,id(77));
    app.respond();app.tick(60000);
    assert.deepEqual(app.state.navigations,[origin+mainPath]);
    assert.deepEqual(app.alerts,[navigationError]);
  }
});

test('an intercepted same-document route change cannot leave sync stuck in transit',()=>{
  const app=browser({path:'/',config,tab:other});
  confirmHistory(app);
  app.navigate(mainPath);
  app.render([message(8,'Current conversation')]);
  app.tick(30000);
  assert.deepEqual(app.alerts,[navigationError]);
  assert.deepEqual(app.state.tab,other);
  app.tick();
  assert.equal(app.requests.length,1);
  assert.equal(app.requests[0].data.conversation_id,id(91));
  app.respond();app.tick(5000);
  assert.deepEqual(app.state.navigations,[origin+mainPath]);
});

test('a hidden departure waits for visibility and never forces another navigation',()=>{
  for (const duration of [35000,31*60*1000]) {
    const app=browser({path:'/',config,tab:other});
    confirmHistory(app);
    app.hide(true);app.tick(duration);
    assert.deepEqual(app.alerts,[]);
    assert.equal(app.state.tab.contextShareHistory.total,2);
    app.hide(false);app.tick(60000);
    assert.deepEqual(app.alerts,[navigationError]);
    assert.deepEqual(app.state.tab,other);
    assert.deepEqual(app.state.navigations,[origin+mainPath]);
  }
});

test('cancelling, pausing or changing configuration disarms a pending departure',()=>{
  for (const interrupt of [
    app=>app.action('Cancel history sync'),app=>app.action('Pause sync'),
    app=>app.remote({...config,revision:'new'}),
  ]) {
    const app=browser({path:'/',config,tab:other});
    confirmHistory(app);
    app.tick(5000);interrupt(app);app.tick(60000);
    assert.deepEqual(app.alerts,[]);
    assert.deepEqual(app.state.tab,other);
    assert.deepEqual(app.state.navigations,[origin+mainPath]);
  }
});

test('pagehide preserves a successful handoff and a restored document cannot remove a newer queue',()=>{
  for (const elapsed of [1000,30500]) {
    const app=browser({path:'/',config,tab:other,tabIO:{read:[{},{},{delay:2000}]}});
    confirmHistory(app);
    app.tick(elapsed);app.leave();
    assert.equal(app.state.tab.contextShareHistory.total,2);
    const newer=structuredClone(arriving);
    app.state.tab=newer;
    app.restore();app.tick(60000);
    assert.deepEqual(app.alerts,[]);
    assert.equal(app.state.tab,newer);
    assert.deepEqual(app.state.navigations,[origin+mainPath]);
  }
});

test('departure recovery never overwrites a replacement job even if storage fails',()=>{
  for (const silent of [false,true]) {
    const app=browser({path:'/',config,tab:other,tabIO:{read:[{},{},{silent}]}});
    confirmHistory(app);
    const newer=structuredClone(arriving);
    app.state.tab=newer;
    app.tick(45000);
    assert.equal(app.state.tab,newer);
    if (silent) assert.match(app.alerts.at(-1),storageError);
    else assert.deepEqual(app.alerts,[navigationError]);
    assert.deepEqual(app.state.navigations,[origin+mainPath]);
  }
});

test('hidden arrival consumes the queue once, reports on return and resumes only ordinary sync',()=>{
  for (const elapsed of [0,250,750]) {
    const app=browser({config,tab:arriving,visible:elapsed!==0,tabIO:{read:[{delay:500}],save:[{delay:500}]}});
    if (elapsed) {app.tick(elapsed);app.hide(true);}
    app.tick(5000);
    assert.deepEqual(app.state.tab,other);
    assert.deepEqual(app.alerts,[]);
    assertNoUploadOrNavigation(app);
    app.hide(false);
    assert.deepEqual(app.alerts,[hiddenArrival]);
    app.tick();
    assert.equal(app.requests.length,1);
    app.respond();app.tick(5000);
    app.hide(true);app.hide(false);
    assert.deepEqual(app.alerts,[hiddenArrival]);
    assert.deepEqual(app.state.navigations,[]);
  }
});

test('hidden arrival does not report an obsolete or explicitly cancelled queue',()=>{
  for (const options of [{config,tab:arriving},{config,tab:other},{config:{...config,revision:'new'},tab:arriving}]) {
    const app=browser({...options,visible:false});
    if (options.config===config && options.tab===arriving) app.action('Cancel history sync');
    app.hide(false);app.tick();
    assert.deepEqual(app.alerts,[]);
    assert.equal(app.requests.length,1);
    assert.deepEqual(app.state.navigations,[]);
  }
});

test('initial tab read and verified removal precede ordinary and manual uploads',()=>{
  const app=browser({config,tab:arriving,tabIO:{
    read:[{delay:3000,repeat:50},{delay:2000,repeat:50}],save:[{delay:3000,repeat:50}],
  }});
  app.action('Sync this chat now');
  app.action(batchCommand);
  app.assertStatus(/Checking this tab/);
  assert.deepEqual(app.state.confirmations,[]);
  app.change();
  app.tick(5999);
  assert.deepEqual(app.state.tab,arriving);
  assertNoUploadOrNavigation(app);
  app.tick(2000);
  assert.deepEqual(app.state.tab,other);
  assertNoUploadOrNavigation(app);
  app.tick(2301);
  assert.equal(app.requests.length,1);
  app.assertStatus(/Chat 1 of 2/);
  app.tick(5000);
  assert.deepEqual(app.state.navigations,[]);
  app.respond();
  app.tick(3000);
  assert.deepEqual(app.state.navigations,[origin+next]);
  assert.deepEqual(app.state.tab.contextShareHistory.paths,[next]);
  assert.deepEqual(app.state.tab.unrelated,other.unrelated);
});

test('a delayed empty tab releases ordinary sync and absent tab APIs still allow it',()=>{
  const app=browser({tabIO:{read:[{delay:3500}]}});
  app.tick(3499);
  assertNoUploadOrNavigation(app);
  app.tick();
  assert.equal(app.requests.length,1);
  const unsupported=browser({tabIO:null});
  unsupported.action(batchCommand);
  assert.match(unsupported.alerts.at(-1),/needs Tampermonkey tab access/);
  unsupported.tick();
  assert.equal(unsupported.requests.length,1);
});

test('refuses any change in the approved job, including later paths and permissions',()=>{
  for (const edit of [
    job=>job.paths.pop(),job=>job.paths.reverse(),job=>{job.paths[1]='/c/'+id(67);},
    job=>{delete job.paths[0];job.paths.extra=mainPath;},
    job=>{job.paths[1]='https://example.invalid'+next;},job=>{job.total++;},
    job=>{job.until++;},job=>{job.revision='other';},job=>{job.scroll=false;},
    job=>{job.showSource=false;},job=>{delete job.showCodeSource;},job=>{job.extra=true;},
  ]) {
    const app=browser({path:'/',config,tabIO:{save:[{delay:50,edit:value=>edit(value.contextShareHistory)}]}});
    confirmHistory(app);
    app.tick(15000);
    assertNoUploadOrNavigation(app);
    assert.deepEqual(app.state.tab,{});
    app.assertStatus(storageError);
  }
});

test('save errors and readback failures stop a handoff even if a callback arrives later',()=>{
  for (const tabIO of [
    {save:[{error:true}]},{save:[{discard:true}]},{save:[{silent:true}]},{save:[{delay:12000}]},
    {read:[{},{error:true}]},{read:[{},{silent:true}]},{read:[{},{delay:5500}],save:[{delay:5000}]},
  ]) {
    const app=browser({config,path:'/',tab:other,tabIO});
    confirmHistory(app);
    app.tick(10000);
    assert.match(app.alerts.at(-1),storageError);
    app.action(batchCommand);
    app.tick(5000);
    assert.equal(app.state.confirmations.length,1);
    assert.deepEqual(app.state.tab,other);
    assertNoUploadOrNavigation(app);
  }
});

test('unverified restoration stays stopped across mutations, retries and delayed callbacks',()=>{
  for (const tabIO of [
    {read:[{error:true}]},{read:[{silent:true}]},{read:[{delay:12000}]},
    {save:[{error:true}]},{save:[{discard:true}]},{save:[{silent:true}]},
    {read:[{},{error:true}]},{read:[{delay:4000},{delay:4000}],save:[{delay:3000}]},
  ]) {
    const app=browser({config,tab:arriving,tabIO});
    app.tick(10000);
    assert.match(app.alerts.at(-1),storageError);
    app.change();
    app.action('Sync this chat now');
    app.tick(10000);
    assertNoUploadOrNavigation(app);
    app.assertStatus(storageError);
  }
});

test('cancelling a pending write cannot leave an approved queue or navigate after it settles',()=>{
  for (const interrupt of [
    app=>app.action('Cancel history sync'),app=>app.action('Pause sync'),
    app=>app.remote({...config,revision:'changed'}),app=>{app.state.account=false;},
    app=>{app.hide(true);app.hide(false);},app=>{app.leave();app.restore();},
    app=>{app.navigate('/g/g-different');app.navigate('/');},app=>{app.location.search='?temporary-chat=true';},
  ]) {
    const app=browser({config,path:'/',tab:other,tabIO:{save:[{delay:500,repeat:3000},{delay:500}]}});
    confirmHistory(app);
    app.tick(100);
    interrupt(app);
    app.tick(15000);
    assert.deepEqual(app.state.tab,other);
    assertNoUploadOrNavigation(app);
  }
});

test('a timed-out save cannot revive a cancelled job after a route change',()=>{
  const app=browser({config,path:'/',tab:other,tabIO:{save:[{delay:12000}]}});
  confirmHistory(app);
  app.tick(100);
  app.navigate('/g/g-different');
  app.tick(15000);
  assert.deepEqual(app.state.tab,other);
  app.assertStatus(storageError);
  assertNoUploadOrNavigation(app);
});

test('cancelling during initial restoration consumes the job without reviving it',()=>{
  for (const elapsed of [100,900]) {
    const app=browser({config,tab:arriving,tabIO:{read:[{delay:500}],save:[{delay:1000}]}});
    app.tick(elapsed);
    app.action('Cancel history sync');
    app.tick(5000);
    assert.equal(app.requests.length,1);
    app.respond();
    app.tick(5000);
    assert.deepEqual(app.state.tab,other);
    assert.deepEqual(app.state.navigations,[]);
  }
});

test('an arriving job that expires during removal cannot resume history',()=>{
  const app=browser({config,tab:arriving,start:59000,tabIO:{save:[{delay:2000}]}});
  app.tick(5000);
  app.respond();
  app.tick(5000);
  assert.deepEqual(app.state.tab,other);
  assert.deepEqual(app.state.navigations,[]);
});

test('a late verified breadcrumb is included in the first ordinary or history upload',()=>{
  for (const history of [false,true]) {
    const app=browser({path:projectPath,config,tab:history?arriving:{}});
    app.tick(2800);
    app.assertStatus(/Waiting for the project name/);
    assertNoUploadOrNavigation(app);
    app.state.breadcrumb=element({getAttribute:attributes({'aria-label':'Project actions for Billing'})});
    app.change();
    app.tick(500);
    assertNoUploadOrNavigation(app);
    app.tick(1800);
    assert.equal(app.requests.length,1);
    const {data}=app.requests[0];
    assert.equal(data.project_id,project);
    assert.equal(data.project_label,'Billing');
    assert.equal(data.project_label_unavailable,undefined);
    assert.equal(app.state.historyReads,0);
    app.respond();
    app.tick(3000);
    assert.deepEqual(app.state.navigations,history?[origin+next]:[]);
  }
});

test('missing or unsafe labels wait at most five seconds from readiness, once per imported chat',()=>{
  for (const label of [undefined,token,'x'.repeat(257)]) {
    const app=browser({path:projectPath});
    app.state.label=label;
    app.render(Array.from({length:21},(_,i)=>message(i+1,'Question '+i)));
    app.tick(5499);
    assertNoUploadOrNavigation(app);
    app.tick(1);
    const {data}=app.requests[0];
    assert.equal(data.project_id,project);
    assert.equal(data.project_label,undefined);
    assert.equal(data.project_label_unavailable,true);
    assert.equal(data.messages.length,20);
    app.respond();
    app.tick();
    assert.equal(app.requests[1].data.messages.length,1);
    assert.equal(app.state.historyReads,0);
  }
});

test('project grace starts with a ready snapshot and is reset on navigation',()=>{
  const app=browser({path:projectPath});
  app.state.streaming=true;
  app.tick(6000);
  app.state.streaming=false;
  app.change();
  app.tick(4000);
  assertNoUploadOrNavigation(app);
  app.navigate('/g/g-p-'+id(41)+'/c/'+id(92));
  app.render([message(2,'New chat')]);
  app.tick(4000);
  assertNoUploadOrNavigation(app);
  app.navigate('/c/'+id(93));
  app.render([message(3,'No project')]);
  app.tick();
  assert.equal(app.requests.length,1);
  assert.equal(app.requests[0].data.conversation_id,id(93));
  assert.equal(app.requests[0].data.project_id,undefined);
});
