import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertHistoryAdvance, assertNoUploadOrNavigation, batchCommand, browser, element, historyLink, id, mainPath, origin, setup,
} from './chatgpt-fixture.mjs';

const command = 'Sync all sidebar history (oldest first)';
const nav = 'nav[aria-label="Chat history"]';
const sidebar = 'nav div[class*="sidebar-footer-height"][class*="overflow-x-hidden"]';
const anchors = nav+' a[href*="/c/"],nav section a[href*="/c/"]';
const path = n=>'/c/'+id(n);
const links = (...numbers)=>numbers.map(n=>historyLink(path(n)));

function sidebarPage({rows=links(3,2,1),standard=false,active='/',height=700,top=300}={}) {
  const app = browser({path:active});
  const view = {rows,moves:[],reads:0};
  const panel = element({
    isConnected:true,clientHeight:400,scrollHeight:height,style:{overflowY:'auto'},
    getClientRects:()=>view.hidden?[]:[{}],
    querySelectorAll:selector=>{
      if (selector===anchors) {
        view.reads++;
        return typeof view.rows==='function'?view.rows(panel.scrollTop):view.rows;
      }
      if (selector.includes('aria-busy') && view.loading) return [element()];
      return [];
    },
  });
  Object.defineProperty(panel,'scrollTop',{
    get:()=>top,
    set:value=>{
      if (!view.stuck) top=Math.max(0,Math.min(value,panel.scrollHeight-panel.clientHeight));
      view.moves.push(top);
    },
  });
  const outer=element({clientHeight:400,querySelectorAll:selector=>
    selector==='a[href*="/c/"]'?[element({parentElement:panel})]:[]});
  panel.parentElement=outer;
  view.panels=[panel];
  const query=app.document.querySelectorAll;
  app.document.querySelectorAll=selector=>{
    if (selector===sidebar) return standard?[]:view.panels;
    if (selector===nav) return standard?[outer]:[];
    return query(selector);
  };
  return {app,view,panel};
}

function assertNoDiscoveryHandoff(app,after) {
  assertNoUploadOrNavigation(app,after);
  assert.deepEqual(app.state.confirmations,[]);
  assert.deepEqual(app.state.tab,{});
}

test('a late final page resets the quiet interval even when pinned duplicates leave the count unchanged',()=>{
  const ordered=Array.from({length:611},(_,i)=>path(i+1));
  const project='/g/g-p-'+id(23)+'-example'+path(2);
  const pinned=ordered.slice(0,13).map((route,i)=>historyLink(i===1?project:route));
  const regular=ordered.slice().reverse().map(route=>historyLink(route));
  const {app,view,panel}=sidebarPage({rows:[...pinned,...regular.slice(0,600)]});
  app.tick();
  assert.equal(view.reads,0);
  app.answers.push(true);
  app.action(command);
  assert.equal(view.moves[0],0);
  app.tick(17000);
  assert.equal(panel.scrollTop,300);
  app.assertStatus(/Scanning sidebar.*611 chats.*Checking for more/);
  assertNoDiscoveryHandoff(app);
  view.rows.push(...regular.slice(600,610));
  panel.scrollHeight+=500;
  app.tick(17000);
  assert.equal(panel.scrollTop,800);
  assertNoDiscoveryHandoff(app);
  view.rows.push(regular[610]);
  assert.equal(view.rows.length,624);
  assertNoDiscoveryHandoff(app,19000);
  app.tick(2500);
  assert.equal(panel.scrollTop,300);
  assert.equal(app.state.confirmations.length,1);
  assert.match(app.state.confirmations[0],/611 discovered sidebar chats.*bottom.*newest.*Show more.*Show source/);
  assert.deepEqual(app.state.tab.contextShareHistory.paths,[path(1),project,...ordered.slice(2)]);
  assert.deepEqual(app.state.navigations,[origin+path(1)]);
  assert.deepEqual(app.requests,[]);
});

test('the visible command stays immediate and the automatic command reads only eligible link metadata',()=>{
  const older=historyLink(origin+path(7),'2026-01-01T00:00:00Z');
  const newer=historyLink(path(6),'2026-01-02T00:00:00Z');
  const rows=[older,newer,historyLink('/share/'+id(4)),historyLink('/c/'+id(8)+'?temporary-chat=true'),
    historyLink('https://other.test'+path(5)),historyLink(path(2)+'#fragment'),historyLink(path(1),null,true)];
  for (const row of rows) {
    const attr=row.getAttribute;
    row.getAttribute=key=>{
      assert.ok(['href','data-updated-at'].includes(key));
      return attr(key);
    };
    for (const field of ['textContent','innerText','title']) {
      Object.defineProperty(row,field,{get(){assert.fail('read a sidebar label');}});
    }
  }
  for (const standard of [false,true]) {
    const {app,view,panel}=sidebarPage({rows,standard});
    app.answers.push(false,true);
    app.action(batchCommand);
    assert.match(app.state.confirmations[0],/2 visible history chats.*oldest update/);
    assert.deepEqual(view.moves,[]);
    assertNoUploadOrNavigation(app);
    app.action(command);
    app.tick(24000);
    assert.match(app.state.confirmations[1],/2 discovered sidebar chats.*oldest update/);
    assert.deepEqual(app.state.navigations,[origin+path(7)]);
    assert.deepEqual(app.state.tab.contextShareHistory.paths,[path(7),path(6)]);
    assert.equal(panel.scrollTop,300);
  }
});

test('a virtual sidebar joins overlapping windows after returning from a stale bottom view',()=>{
  const {app,view}=sidebarPage({top:600,height:1000,rows:links(20,19)});
  app.answers.push(true);
  app.action(command);
  app.tick(500);
  view.rows=top=>top===0?links(1,6,5,4):top===300?links(1,4,3,2):links(1,2,1);
  app.tick(24000);
  assert.deepEqual(view.moves,[0,300,600,600]);
  assert.deepEqual(app.state.tab.contextShareHistory.paths,[1,2,3,4,5,6].map(path));
});

// The scroll position changes immediately. The same four DOM nodes keep
// their previous contents and document offsets until the next render.
function recyclingSidebar() {
  const rows=links(4,3,2,1);
  const {app,view,panel}=sidebarPage({rows,top:900,height:1300});
  panel.getClientRects=()=>[{top:120,bottom:520}];
  let offset=panel.scrollTop;
  rows.forEach((link,index)=>{
    link.getAttribute=key=>key==='href'?path(13-offset/100-index):null;
    link.getClientRects=()=>{
      const top=120+offset+100*index-panel.scrollTop;
      return [{top,bottom:top+100}];
    };
  });
  return {app,view,panel,render:()=>{offset=panel.scrollTop;}};
}

test('delayed recycling at the top, between windows and at the bottom preserves every link',()=>{
  const {app,view,panel,render}=recyclingSidebar();
  app.answers.push(true);
  app.action(command);
  assertNoDiscoveryHandoff(app,3000);
  assert.equal(panel.scrollTop,0);
  for (const position of [300,600,900]) {
    render();
    assertNoDiscoveryHandoff(app,position===900?23000:4000);
    assert.equal(panel.scrollTop,position);
  }
  render();
  assertNoDiscoveryHandoff(app,19500);
  app.tick(1500);
  assert.deepEqual(view.moves,[0,300,600,900,900]);
  assert.deepEqual(app.state.tab.contextShareHistory.paths,Array.from({length:13},(_,i)=>path(i+1)));
  assert.deepEqual(app.state.navigations,[origin+path(1)]);
});

test('a recycler stuck before the oldest window cannot offer a partial queue',()=>{
  const {app,render}=recyclingSidebar();
  app.action(command);
  render();
  app.tick(1500);
  render();
  app.tick(500);
  render();
  assertNoDiscoveryHandoff(app,47000);
  assert.match(app.alerts.at(-1),/45 seconds without progress.*oldest sidebar links/);
});

test('a fully mounted sidebar advances every poll without waiting for row changes',()=>{
  const rows=links(...Array.from({length:64},(_,i)=>64-i));
  const {app,view,panel}=sidebarPage({rows,top:6000,height:6400});
  panel.getClientRects=()=>[{top:120,bottom:520}];
  rows.forEach((link,index)=>{
    link.getClientRects=()=>{
      const top=120+100*index-panel.scrollTop;
      return [{top,bottom:top+100}];
    };
  });
  app.answers.push(true);
  app.action(command);
  assertNoDiscoveryHandoff(app,10500);
  assert.deepEqual(view.moves,Array.from({length:21},(_,i)=>i*300));
  app.tick(21000);
  assert.deepEqual(app.state.tab.contextShareHistory.paths,Array.from({length:64},(_,i)=>path(i+1)));
});

test('the scan pauses ordinary sync and uses the existing receipt gate after confirmation',()=>{
  const {app}=sidebarPage({rows:links(50,91),active:mainPath});
  app.answers.push(true);
  app.action(command);
  app.action('Sync this chat now');
  app.action(batchCommand);
  app.change();
  assertNoDiscoveryHandoff(app,19000);
  app.tick(5500);
  assert.equal(app.requests.length,1);
  assert.equal(app.state.confirmations.length,1);
  assert.deepEqual(app.state.navigations,[]);
  assertHistoryAdvance(app,{duplicate:0});
  assert.equal(app.state.tab.contextShareHistory.total,2);
});

test('declining the final count or cancelling discovery discards all routes and restores the sidebar',()=>{
  for (const cancel of [false,true]) {
    const {app,panel}=sidebarPage({top:125});
    app.answers.push(false);
    app.action(command);
    app.tick(3000);
    assert.equal(panel.scrollTop,300);
    if (cancel) app.action('Cancel history sync');
    app.tick(25000);
    assert.equal(panel.scrollTop,125);
    assert.equal(app.state.confirmations.length,cancel?0:1);
    assert.deepEqual(app.state.tab,{});
    assert.equal(app.state.config.revision,undefined);
    assertNoUploadOrNavigation(app);
    app.assertStatus(/cancelled/);
  }
  const {app}=sidebarPage({active:mainPath});
  app.action(command);
  app.tick(3000);
  app.action('Cancel history sync');
  app.tick();
  assert.equal(app.requests.length,1);
  assert.equal(app.requests[0].data.conversation_id,id(91));
});

test('eligibility, visibility, configuration and sidebar changes invalidate an outstanding scan',()=>{
  for (const change of ['pause','rotated','revoked','signed-out','hidden','left','shared','temporary',
    'closed','replaced','scrolled','ambiguous']) {
    const {app,view,panel}=sidebarPage({top:125});
    app.answers.push(true);
    app.action(command);
    app.tick(5000);
    if (change==='pause') app.action('Disable');
    if (change==='rotated') app.remote({...setup,revision:'another'});
    if (change==='revoked') app.state.config=undefined;
    if (change==='signed-out') app.state.account=false;
    if (change==='hidden') {app.hide(true);app.hide(false);}
    if (change==='left') {app.leave();app.restore();}
    if (change==='shared') app.navigate('/share/'+id(1));
    if (change==='temporary') app.location.search='?temporary-chat=true';
    if (change==='closed') view.hidden=true;
    if (change==='replaced') {panel.isConnected=false;view.panels=[element({clientHeight:400})];}
    if (change==='scrolled') panel.scrollTop=55;
    if (change==='ambiguous') view.panels.push(element({clientHeight:400}));
    assertNoDiscoveryHandoff(app,30000);
    if (change==='scrolled') assert.equal(panel.scrollTop,55);
    if (['replaced','ambiguous','closed'].includes(change)) assert.equal(panel.scrollTop,300);
  }
});

test('history discovery requires a signed-in eligible page and one visible sidebar',()=>{
  for (const change of ['hidden','ambiguous','signed-out','shared','temporary']) {
    const {app,view}=sidebarPage();
    if (change==='hidden') view.hidden=true;
    if (change==='ambiguous') view.panels.push(element({clientHeight:400}));
    if (change==='signed-out') app.state.account=false;
    if (change==='shared') app.navigate('/share/'+id(1));
    if (change==='temporary') app.location.search='?temporary-chat=true';
    app.action(command);
    assertNoDiscoveryHandoff(app,24000);
    assert.match(app.alerts.at(-1),/sidebar|signed-in/);
    assert.equal(view.reads,0);
    assert.deepEqual(view.moves,[]);
  }
});

test('the entire bottom wait restarts after slow loading and tolerates a removed loading row',()=>{
  for (const clamp of [true,false]) {
    const {app,view,panel}=sidebarPage();
    app.action(command);
    app.tick(15000);
    view.loading=true;
    app.tick(24000);
    view.loading=false;
    if (clamp) {
      panel.scrollHeight-=50;
      panel.scrollTop=250;
    }
    assertNoDiscoveryHandoff(app,19000);
    app.tick(2000);
    assert.equal(app.state.confirmations.length,1);
  }
});

test('discovery times out without offering a partial queue on missing rows, lost overlap or stalled scrolling',()=>{
  for (const scenario of ['loading','gap','empty','stalled','endless']) {
    const {app,view}=sidebarPage({top:0,height:scenario==='endless'?2000000:700});
    if (scenario==='loading') view.loading=true;
    if (scenario==='gap') view.rows=top=>top?links(2,1):links(5,4);
    if (scenario==='empty') view.rows=[];
    if (scenario==='stalled') view.stuck=true;
    app.action(command);
    if (scenario==='endless') {
      for (let i=0;i<15;i++) app.tick(40000);
    } else app.tick(48000);
    assertNoDiscoveryHandoff(app);
    assert.match(app.alerts.at(-1),scenario==='endless'?/10 minutes/:/45 seconds without progress/);
  }
});
