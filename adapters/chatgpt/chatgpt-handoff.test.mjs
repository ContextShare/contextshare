import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertHistoryAdvance, assertNoQueuedNavigation, assertNoUploadOrNavigation, attributes, batchCommand, browser, confirmHistory,
  element, id, mainPath, message, origin, setup, testEach, token,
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
const projectArrival={...other,contextShareHistory:{...arriving.contextShareHistory,paths:[projectPath,next]}};
const otherProject='/g/g-p-'+id(41)+'-example'+mainPath;
const storageError=/Tampermonkey could not verify.*Reload/;
const navigationError='ContextShare · History sync stopped because the next chat did not open. Start history sync again to retry.';
const hiddenArrival='ContextShare · History sync stopped because the tab was hidden while opening a chat. Keep the tab visible and start history sync again.';

const startDeparture=(tabIO,tab=other,values)=>browser({path:'/',config,tab,tabIO,history:true,values});

function cancelAndLeave(values,elapsed=0) {
  const app=startDeparture({read:[{},{},{},{delay:2000,repeat:10}]},other,values);
  app.tick(elapsed);
  app.action('Cancel history sync');
  app.leave();app.tick(2500);
  assert.deepEqual(app.state.navigations,[origin+mainPath]);
  assert.deepEqual(app.requests,[]);
  assert.deepEqual(app.state.config,config);
  return app;
}

function checkOrdinaryArrival(tab,values) {
  const app=browser({config,tab,values});
  app.tickAndCheckUploads(1);
  app.respond();app.tick(6000);
  assertNoQueuedNavigation(app,other);
  return app;
}

function assertPendingTab(app,delay,expected=other) {
  assertNoUploadOrNavigation(app,delay);
  assert.deepEqual(app.state.tab,expected);
}

function changeTabDuringRead(app,replace) {
  const job=structuredClone(app.state.tab.contextShareHistory);
  const latest={unrelated:{updated:true}};
  if (replace) job.transfer=(job.transfer?.startsWith('0')?'1':'0').repeat(32);
  app.state.tab={...latest,contextShareHistory:job};
  return replace?structuredClone(app.state.tab):latest;
}

function assertRecoveredChat(app,chat,delay,tab=other) {
  assert.deepEqual(app.alerts,[navigationError]);
  assert.deepEqual(app.state.tab,tab);
  app.tickAndCheckUploads(1);
  assert.equal(app.requests[0].data.conversation_id,id(chat));
  app.respond();
  app.tick(delay);
  assert.deepEqual(app.state.navigations,[origin+mainPath]);
}

test('recovery confirms a fresh read and discards the interrupted queue before ordinary sync',()=>{
  const app=browser({config,tab:arriving,tabIO:{read:[{error:true}]}});
  assertPendingTab(app,5000,arriving);
  app.assertStatus(storageError);
  app.answers.push(false);
  app.action('Recover history queue');
  assertPendingTab(app,5000,arriving);
  app.answers.push(true);
  app.action('Recover history queue');
  app.tickAndCheckUploads(1);
  app.respond();app.tick(5000);
  assertNoQueuedNavigation(app,other);
  assert.equal(app.requests[0].data.conversation_id,id(91));
});

test('waits for the save callback and readback before navigating exactly once',()=>{
  const app=startDeparture({
    save:[{delay:1200,repeat:10}],read:[{},{},{delay:800,repeat:10}],
  });
  assertPendingTab(app,1199);
  assertNoUploadOrNavigation(app,800);
  const {transfer}=app.state.tab.contextShareHistory;
  assert.match(transfer,/^[a-f0-9]{32}$/);
  assert.deepEqual(app.state.tab,{...other,contextShareHistory:{...history,until:1801000,transfer}});
  app.tick(11000);
  assert.deepEqual(app.state.navigations,[origin+mainPath]);
  assert.deepEqual(app.requests,[]);
});

testEach('a thrown or blocked navigation releases ordinary sync without retrying the move',
  [false,true],throws=>{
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
    assertRecoveredChat(app,77,60000,throws?other:{unrelated:{updated:true}});
    assert.deepEqual(app.alerts,[navigationError]);
  });

test('an intercepted same-document route change cannot leave sync stuck in transit',()=>{
  const app=startDeparture();
  app.navigate(mainPath);
  app.render([message(8,'Current conversation')]);
  app.tick(30000);
  assertRecoveredChat(app,91,5000);
});

testEach('a hidden departure waits for visibility and never forces another navigation',
  [35000,31*60*1000],duration=>{
    const app=startDeparture();
    app.hide(true);app.tick(duration);
    assert.deepEqual(app.alerts,[]);
    assert.equal(app.state.tab.contextShareHistory.total,2);
    app.hide(false);app.tick(60000);
    assert.deepEqual(app.alerts,[navigationError]);
    assert.deepEqual(app.state.tab,other);
    assert.deepEqual(app.state.navigations,[origin+mainPath]);
  });

testEach('cancelling, pausing or changing configuration disarms a pending departure',[
  app=>app.action('Cancel history sync'),app=>app.action('Disable'),
  app=>app.remote({...config,revision:'new'}),
],interrupt=>{
  const app=startDeparture();
  app.tick(5000);interrupt(app);app.tick(60000);
  assert.deepEqual(app.alerts,[]);
  assert.deepEqual(app.state.tab,other);
  assert.deepEqual(app.state.navigations,[origin+mainPath]);
});

testEach('pagehide preserves a successful handoff and a restored document cannot remove a newer queue',
  [1000,30500],elapsed=>{
    const app=startDeparture({read:[{},{},{},{delay:2000}]});
    app.tick(elapsed);app.leave();
    assert.equal(app.state.tab.contextShareHistory.total,2);
    const newer=structuredClone(arriving);
    app.state.tab=newer;
    app.restore();app.tick(60000);
    assert.deepEqual(app.alerts,[]);
    assert.equal(app.state.tab,newer);
    assert.deepEqual(app.state.navigations,[origin+mainPath]);
  });

testEach('explicit cancellation survives pagehide before cleanup including a pending navigation timeout',
  [0,30000],elapsed=>{
    const values=new Map();
    const source=cancelAndLeave(values,elapsed);
    const {transfer,until}=source.state.tab.contextShareHistory;
    assert.deepEqual([...values.values()],[{transfer,until}]);
    assert.deepEqual(source.alerts,[]);
    const arrival=checkOrdinaryArrival(source.state.tab,values);
    assert.deepEqual(arrival.alerts,[]);
    assert.equal(values.size,0);
  });

test('independent cancellations do not stop a replacement or a slow but successful navigation',()=>{
  const values=new Map();
  const sources=[cancelAndLeave(values),cancelAndLeave(values)];
  assert.equal(values.size,2);
  const allowed=startDeparture({read:[{},{},{},{delay:2000}]},other,values);
  allowed.tick(30500);allowed.leave();allowed.tick(2000);
  const replacement=browser({config,tab:allowed.state.tab,values});
  replacement.tick();
  assertHistoryAdvance(replacement);
  assert.equal(values.size,2);
  for (const source of sources) checkOrdinaryArrival(source.state.tab,values);
  assert.equal(values.size,0);
});

testEach('cancellation during a delayed outgoing readback disarms a saved transfer',
  [0,3000],delay=>{
    const values=new Map();
    const source=startDeparture({read:[{},{},{delay:2000}]},other,values);
    source.action('Cancel history sync');source.leave();
    const arrival=browser({config,tab:source.state.tab,values,tabIO:{save:[{delay}]}});
    source.tick(12000);
    assertNoUploadOrNavigation(source);
    arrival.tick(delay+2500);
    assert.equal(arrival.requests.length,1);
    arrival.respond();arrival.tick(6000);
    assertNoQueuedNavigation(arrival,other);
    assert.equal(values.size,0);
  });

test('unverifiable cancellation storage stops history without suppressing ordinary sync',()=>{
  for (const failure of ['get','delete']) {
    const values=new Map();
    const source=cancelAndLeave(values);
    values[failure]=()=>{throw Error('synthetic storage error');};
    const arrival=checkOrdinaryArrival(source.state.tab,values);
    assert.match(arrival.alerts[0],/could not verify cancellation/);
  }
  for (const write of [()=>{},()=>{throw Error('synthetic storage error');}]) {
    const values=new Map();
    values.set=write;
    const source=cancelAndLeave(values);
    assert.match(source.alerts[0],/could not save the cancellation/);
  }
});

test('abandoned cancellations stay bounded without evicting live markers and expired slots are reused',()=>{
  const values=new Map();
  const first=cancelAndLeave(values);
  for (let i=1;i<16;i++) cancelAndLeave(values);
  const full=cancelAndLeave(values);
  assert.match(full.alerts[0],/could not save the cancellation/);
  assert.equal(values.size,16);
  checkOrdinaryArrival(first.state.tab,values);
  assert.equal(values.size,15);
  cancelAndLeave(values);
  const renewed=browser({path:'/',config,tab:other,history:true,start:1801001,values,
    tabIO:{read:[{},{},{},{delay:2000}]}});
  renewed.action('Cancel history sync');
  assert.deepEqual(renewed.alerts,[]);
  assert.equal(values.size,16);
  assert.ok([...values.values()].some(marker=>marker.transfer===renewed.state.tab.contextShareHistory.transfer));
});

testEach('departure recovery never overwrites a replacement job even if storage fails',
  [false,true],silent=>{
    const app=startDeparture({read:[{},{},{},{silent}]});
    const newer=structuredClone(arriving);
    app.state.tab=newer;
    app.tick(45000);
    assert.equal(app.state.tab,newer);
    if (silent) assert.match(app.alerts.at(-1),storageError);
    else assert.deepEqual(app.alerts,[navigationError]);
    assert.deepEqual(app.state.navigations,[origin+mainPath]);
  });

test('blocked and cancelled departures recheck ownership after a delayed cleanup read',()=>{
  for (const cancelled of [false,true]) for (const replace of [false,true]) {
    const app=startDeparture({read:[{},{},{},{delay:500,repeat:10}]});
    if (cancelled) app.action('Cancel history sync');
    else app.tick(30000);
    const expected=changeTabDuringRead(app,replace);
    app.tick(15000);
    assert.deepEqual(app.state.tab,expected);
    assert.deepEqual(app.alerts,cancelled?[]:[navigationError]);
    assert.deepEqual(app.state.navigations,[origin+mainPath]);
    assert.deepEqual(app.requests,[]);
  }
});

testEach('hidden arrival consumes the queue once, reports on return and resumes only ordinary sync',
  [0,250,750],elapsed=>{
    const app=browser({config,tab:arriving,visible:elapsed!==0,tabIO:{read:[{delay:500}],save:[{delay:500}]}});
    if (elapsed) {app.tick(elapsed);app.hide(true);}
    assertPendingTab(app,5000);
    assert.deepEqual(app.alerts,[]);
    app.hide(false);
    assert.deepEqual(app.alerts,[hiddenArrival]);
    app.tickAndCheckUploads(1);
    app.respond();app.tick(5000);
    app.hide(true);app.hide(false);
    assert.deepEqual(app.alerts,[hiddenArrival]);
    assert.deepEqual(app.state.navigations,[]);
  });

testEach('hidden arrival does not report an obsolete or explicitly cancelled queue',
  [{config,tab:arriving},{config,tab:other},{config:{...config,revision:'new'},tab:arriving}],options=>{
    const app=browser({...options,visible:false});
    if (options.config===config && options.tab===arriving) app.action('Cancel history sync');
    app.hide(false);app.tick();
    assert.deepEqual(app.alerts,[]);
    assert.equal(app.requests.length,1);
    assert.deepEqual(app.state.navigations,[]);
  });

test('initial tab read and verified removal precede ordinary and manual uploads',()=>{
  const app=browser({config,tab:arriving,tabIO:{
    read:[{delay:3000,repeat:50},{},{delay:2000,repeat:50}],save:[{delay:3000,repeat:50}],
  }});
  app.action('Sync this chat now');
  app.action(batchCommand);
  app.assertStatus(/Checking this tab/);
  assert.deepEqual(app.state.confirmations,[]);
  app.change();
  assertPendingTab(app,5999,arriving);
  assertPendingTab(app,2000);
  app.tickAndCheckUploads(1,2301);
  app.assertStatus(/Chat 1 of 2/);
  app.tick(5000);
  assert.deepEqual(app.state.navigations,[]);
  assertHistoryAdvance(app);
  assert.deepEqual(app.state.tab.contextShareHistory.paths,[next]);
  assert.deepEqual(app.state.tab.unrelated,other.unrelated);
});

test('a delayed empty tab releases ordinary sync and absent tab APIs still allow it',()=>{
  const app=browser({tabIO:{read:[{delay:3500}]}});
  assertNoUploadOrNavigation(app,3499);
  app.tickAndCheckUploads(1);
  const unsupported=browser({tabIO:null});
  unsupported.action(batchCommand);
  assert.match(unsupported.alerts.at(-1),/needs Tampermonkey tab access/);
  unsupported.tickAndCheckUploads(1);
});

testEach('refuses any change in the approved job, including later paths and permissions',[
  job=>job.paths.pop(),job=>job.paths.reverse(),job=>{job.paths[1]='/c/'+id(67);},
  job=>{delete job.paths[0];job.paths.extra=mainPath;},
  job=>{job.paths[1]='https://example.invalid'+next;},job=>{job.total++;},
  job=>{job.until++;},job=>{job.revision='other';},job=>{job.scroll=false;},
  job=>{job.showSource=false;},job=>{delete job.showCodeSource;},job=>{job.extra=true;},
],edit=>{
  const app=startDeparture({save:[{delay:50,edit:value=>edit(value.contextShareHistory)}]},{});
  assertPendingTab(app,15000,{});
  app.assertStatus(storageError);
});

testEach('save errors and readback failures stop a handoff even if a callback arrives later',[
  {save:[{error:true}]},{save:[{discard:true}]},{save:[{silent:true}]},{save:[{delay:12000}]},
  {read:[{},{error:true}]},{read:[{},{silent:true}]},
  {read:[{},{},{error:true}]},{read:[{},{},{silent:true}]},{read:[{},{},{delay:5500}],save:[{delay:5000}]},
],tabIO=>{
  const app=startDeparture(tabIO);
  app.tick(10000);
  assert.match(app.alerts.at(-1),storageError);
  app.action(batchCommand);
  assertPendingTab(app,5000);
  assert.equal(app.state.confirmations.length,1);
});

testEach('history saves preserve fields added since arrival and refuse to replace another queue',
  [false,true],replaced=>{
    const app=browser({path:'/',config});
    const latest={...(replaced?arriving:{}),unrelated:{updated:true}};
    app.state.tab=latest;
    confirmHistory(app);
    if (replaced) {
      assertPendingTab(app,15000,latest);
      app.assertStatus(storageError);
    } else {
      assert.deepEqual(app.state.tab.unrelated,latest.unrelated);
      assert.deepEqual(app.state.navigations,[origin+mainPath]);
    }
  });

testEach('a stale arrival snapshot cannot consume a newer job or roll back unrelated data',
  [false,true],replaced=>{
    const app=browser({config,tab:arriving,tabIO:{read:[{delay:500}]}});
    const latest={unrelated:{updated:true}};
    const job={...history,until:replaced?65000:60000};
    app.state.tab={...latest,contextShareHistory:job};
    app.action('Cancel history sync');
    if (replaced) {
      assertPendingTab(app,15000,{...latest,contextShareHistory:job});
      app.assertStatus(storageError);
    } else {
      app.tick(5000);
      assertNoQueuedNavigation(app,latest);
      assert.equal(app.requests.length,1);
    }
  });

test('a cancelled or timed-out readback never erases a replacement or newer tab fields',()=>{
  for (const delay of [500,12000]) for (const replace of [false,true]) {
    const app=startDeparture({read:[{},{},{delay}]});
    const expected=changeTabDuringRead(app,replace);
    app.action('Cancel history sync');
    assertPendingTab(app,15000,expected);
    if (delay>10000) app.assertStatus(storageError);
  }
});

test('failed saves and removals recheck ownership without releasing ordinary sync',()=>{
  for (const outgoing of [false,true]) for (const replace of [false,true]) {
    const delayed={delay:500,repeat:10};
    const app=outgoing?startDeparture({read:[{},{},delayed],save:[{silent:true}]}):
      browser({config,tab:arriving,tabIO:{read:[{},{},{},delayed],save:[{discard:true}]}});
    if (outgoing) app.tick(10000);
    const expected=changeTabDuringRead(app,replace);
    assertPendingTab(app,15000,expected);
    app.assertStatus(storageError);
  }
});

testEach('both cleanup reads share one deadline and ignore repeated callbacks',
  [false,true],failedSave=>{
    const cleanup=[{delay:5000,repeat:10},{delay:5500}];
    const app=failedSave?startDeparture({read:[{},{},...cleanup],save:[{silent:true}]}):
      startDeparture({read:[{},{},{},...cleanup]});
    app.tick(failedSave?10000:30000);
    const expected=structuredClone(app.state.tab);
    app.tick(15000);
    assert.deepEqual(app.state.tab,expected);
    assert.deepEqual(app.state.navigations,failedSave?[]:[origin+mainPath]);
    assert.deepEqual(app.requests,[]);
    app.assertStatus(storageError);
  });

testEach('unverified restoration stays stopped across mutations, retries and delayed callbacks',[
  {read:[{error:true}]},{read:[{silent:true}]},{read:[{delay:12000}]},
  {save:[{error:true}]},{save:[{discard:true}]},{save:[{silent:true}]},
  {read:[{},{error:true}]},{read:[{},{},{error:true}]},{read:[{delay:4000},{},{delay:4000}],save:[{delay:3000}]},
],tabIO=>{
  const app=browser({config,tab:arriving,tabIO});
  app.tick(10000);
  assert.match(app.alerts.at(-1),storageError);
  app.change();
  app.action('Sync this chat now');
  assertNoUploadOrNavigation(app,10000);
  app.assertStatus(storageError);
});

testEach('cancelling a pending write cannot leave an approved queue or navigate after it settles',[
  app=>app.action('Cancel history sync'),app=>app.action('Disable'),
  app=>app.remote({...config,revision:'changed'}),app=>{app.state.account=false;},
  app=>{app.hide(true);app.hide(false);},app=>{app.leave();app.restore();},
  app=>{app.navigate('/g/g-different');app.navigate('/');},app=>{app.location.search='?temporary-chat=true';},
],interrupt=>{
  const app=startDeparture({save:[{delay:500,repeat:3000},{delay:500}]});
  app.tick(100);
  interrupt(app);
  assertPendingTab(app,15000);
});

test('a timed-out save cannot revive a cancelled job after a route change',()=>{
  const app=startDeparture({save:[{delay:12000}]});
  app.tick(100);
  app.navigate('/g/g-different');
  app.tick(15000);
  assert.deepEqual(app.state.tab,other);
  app.assertStatus(storageError);
  assertNoUploadOrNavigation(app);
});

testEach('cancelling during initial restoration consumes the job without reviving it',
  [100,900],elapsed=>{
    const app=browser({config,tab:arriving,tabIO:{read:[{delay:500}],save:[{delay:1000}]}});
    app.tick(elapsed);
    app.action('Cancel history sync');
    app.tickAndCheckUploads(1,5000);
    app.respond();
    app.tick(5000);
    assertNoQueuedNavigation(app,other);
  });

test('an arriving job that expires during removal cannot resume history',()=>{
  const app=browser({config,tab:arriving,start:59000,tabIO:{save:[{delay:2000}]}});
  app.tick(5000);
  app.respond();
  app.tick(5000);
  assertNoQueuedNavigation(app,other);
});

testEach('a queued project chat cannot fall back to ordinary sync after losing or changing projects',
  [{path:mainPath},{path:otherProject},{path:otherProject,visible:false},{path:projectPath,redirect:otherProject}],
  ({path,visible=true,redirect})=>{
    const app=browser({path,visible,config,tab:projectArrival,tabIO:{save:[{delay:500}]}});
    app.state.label='Unapproved project';
    if (redirect) app.navigate(redirect);
    app.tick(500);
    if (!visible) assert.deepEqual(app.alerts,[]);
    app.hide(true);app.hide(false);app.change();
    assertNoUploadOrNavigation(app,40000);
    assertNoQueuedNavigation(app,other);
    assert.equal(app.alerts.length,1);
    assert.match(app.alerts[0],/approved project link/);
    assert.doesNotMatch(app.alerts[0],/Unapproved project|g-p-/);
  });

test('a renamed project slug keeps the approved ID and uses the current visible label',()=>{
  const app=browser({path:'/g/'+project+'-renamed'+mainPath,config,tab:projectArrival});
  app.state.label='Billing';
  app.tickAndCheckUploads(1);
  assert.equal(app.requests[0].data.project_id,project);
  assert.equal(app.requests[0].data.project_label,'Billing');
  assertHistoryAdvance(app);
});

test('switching projects during an upload stops history even when the conversation ID is unchanged',()=>{
  const app=browser({path:projectPath,config,tab:projectArrival});
  app.state.label='Billing';
  app.tickAndCheckUploads(1);
  app.navigate(otherProject);
  assert.equal(app.requests[0].aborted,true);
  app.respond();app.change();
  app.tickAndCheckUploads(1,40000);
  assertNoQueuedNavigation(app,other);
  assert.match(app.alerts.at(-1),/approved project link/);
});

testEach('a late verified breadcrumb is included in the first ordinary or history upload',
  [false,true],history=>{
    const app=browser({path:projectPath,config,tab:history?arriving:{}});
    app.tick(2800);
    app.assertStatus(/Waiting for the project name/);
    assertNoUploadOrNavigation(app);
    app.state.breadcrumb=element({getAttribute:attributes({'aria-label':'Project actions for Billing'})});
    app.change();
    assertNoUploadOrNavigation(app,500);
    app.tickAndCheckUploads(1,1800);
    const {data}=app.requests[0];
    assert.equal(data.project_id,project);
    assert.equal(data.project_label,'Billing');
    assert.equal(data.project_label_unavailable,undefined);
    assert.equal(app.state.historyReads,0);
    app.respond();
    app.tick(3000);
    assert.deepEqual(app.state.navigations,history?[origin+next]:[]);
  });

testEach('missing or unsafe labels wait at most five seconds from readiness, once per imported chat',
  [undefined,token,'x'.repeat(257)],label=>{
    const app=browser({path:projectPath});
    app.state.label=label;
    app.render(Array.from({length:21},(_,i)=>message(i+1,'Question '+i)));
    assertNoUploadOrNavigation(app,5499);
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
  });

test('project grace starts with a ready snapshot and is reset on navigation',()=>{
  const app=browser({path:projectPath});
  app.state.streaming=true;
  app.tick(6000);
  app.state.streaming=false;
  app.change();
  assertNoUploadOrNavigation(app,4000);
  app.navigate('/g/g-p-'+id(41)+'/c/'+id(92));
  app.render([message(2,'New chat')]);
  assertNoUploadOrNavigation(app,4000);
  app.navigate('/c/'+id(93));
  app.render([message(3,'No project')]);
  app.tickAndCheckUploads(1);
  assert.equal(app.requests[0].data.conversation_id,id(93));
  assert.equal(app.requests[0].data.project_id,undefined);
});
