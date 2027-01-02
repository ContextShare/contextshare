import assert from 'node:assert/strict';

const id = n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const path = n=>'/c/'+id(n);
const origin = 'https://chatgpt.com';
const revision = id(7);
const receipts = '2 messages confirmed in this chat.';
const statusPrefix = 'ContextShare v1.2.0 · ';

const trigger = page=>page.getByRole('button',{name:'ContextShare sync',exact:true});
const region = page=>page.getByRole('region',{name:'ContextShare sync',exact:true});
const control = (page,name)=>region(page).getByRole('button',{name,exact:true});
async function openPanel(page) {
  const button=trigger(page);
  if (await button.getAttribute('aria-expanded')!=='true') await button.press('Enter');
  await region(page).waitFor();
}

async function runAction(page,name) {
  await openPanel(page);
  await control(page,name).press('Enter');
}

// Match the entire status so private titles, IDs and tokens cannot slip through.
async function readStatus(page) {
  if (await region(page).isVisible()) await trigger(page).press('Escape');
  await openPanel(page);
  return region(page).getByRole('status').textContent();
}

// The first sidebar row is deliberately oldest, so reversing the DOM would
// visit the wrong chat. Both the sidebar and the older transcript overflow.
function documentFor(n,alternate) {
  const prompt = id(n+2), reply = id(n+4);
  const image = '<img width="32" height="32" alt="Private thumbnail" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">';
  const body = n===1
    ? `<div><button aria-haspopup="dialog" aria-label="Private thumbnail">${image}</button></div>`
    : '<div data-user-message-bubble>Describe the fictional lake.</div>';
  const links = `<a href="${path(1)}" data-updated-at="2026-01-01T00:00:00Z">First</a>
    <a href="${path(2)}" data-updated-at="2026-02-01T00:00:00Z">Last</a>`;
  const sidebar = alternate
    ? `<nav><div class="pb-[var(--sidebar-footer-height)] overflow-x-hidden"><section>${links}</section></div></nav>`
    : `<nav aria-label="Chat history">${links}</nav>`;
  return `<!doctype html><title>Lake ${n} – ChatGPT</title>
    <style>
      h4{margin:0} nav[aria-label],.overflow-x-hidden{height:40px;overflow-y:auto;overflow-x:hidden}
      nav a{display:block;height:40px}
      .sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
    </style>
    <button data-testid="accounts-profile-button">Fixture account</button>
    ${sidebar}
    <main data-app-action-timeline-scroll style="height:160px;overflow:auto">
      <section data-turn-key="${prompt}" style="min-height:${n===1?320:0}px">
        <div data-transcript-key="prompt">
          <h4 class="sr-only" data-conversation-role="user">You</h4>
          <div data-chatgpt-search-message-ids="${prompt}" data-accepted-prompt-id="${prompt}">${body}</div>
        </div>
        <div data-transcript-key="reply" data-final-response>
          <h4 data-conversation-role="assistant">Assistant</h4>
          <div data-response-body="${reply}" data-parent-message-id="${prompt}" data-model-slug="example"
               data-input-tokens="3" data-output-tokens="2"><span data-chatgpt-selection-conversation-id="${id(n)}"
               data-chatgpt-selection-message-id="${reply}">Lake ${n} is blue.<span hidden>Private note</span></span></div>
        </div>
      </section>
    </main>`;
}

async function openChat(page,source,n,{tab={},accepted=[],alternate=false,values={},bindingId}={}) {
  await page.goto('about:blank');
  await page.setContent(documentFor(n,alternate));
  await page.evaluate(({origin,pathname,revision,tab,accepted,values,bindingId})=>{
    // Open only the fixture's shadow roots for accessibility inspection.
    // Keep the unmodified installer and require real keyboard or pointer events.
    const attach=Element.prototype.attachShadow;
    Element.prototype.attachShadow=function(init){return attach.call(this,{...init,mode:'open'});};
    const token = 'pcp_cgpt_'+'0'.repeat(64);
    const menus = new Map(), seen = new Set(accepted);
    let config={token,revision,enabled:true,bindingId};
    const main = document.querySelector('main');
    main.scrollTop = main.scrollHeight;
    const log = window.fixture = {initialTop:main.scrollTop,posts:[],saved:[],routes:[],confirmations:[],alerts:[],tabEvents:[],values};
    Object.assign(window,{
      syntheticLocation:{origin,pathname,search:'',assign:url=>{ log.tabEvents.push('navigate'); log.routes.push(url); }},
      menuLabels:()=>Array.from(menus.keys()),
      alert:text=>log.alerts.push(text),
      confirm:text=>{ log.confirmations.push(text); return window.approveHistory===true; },
      GM_getValue:(key,fallback)=>key==='contextshare-chatgpt-1' ? config ?? fallback : structuredClone(values[key]),
      GM_setValue:(key,value)=>{ if(key==='contextshare-chatgpt-1') config=value; else values[key] = structuredClone(value); },
      GM_deleteValue:key=>{ if(key==='contextshare-chatgpt-1') config=undefined; else delete values[key]; },
      GM_unregisterMenuCommand:label=>menus.delete(label),
      GM_addValueChangeListener:()=>{},
      GM_registerMenuCommand:(label,action)=>{ menus.set(label,action); return label; },
      // A read started before the save callback must see the previous value.
      GM_getTab:callback=>{
        const snapshot = structuredClone(tab);
        setTimeout(()=>{ log.tabEvents.push('read'); callback(snapshot); },20);
      },
      GM_saveTab:(value,callback)=>{
        const snapshot = structuredClone(value);
        log.saved.push(snapshot);
        setTimeout(()=>{ tab=snapshot; log.tabEvents.push('saved'); callback?.(); },80);
      },
      GM_xmlhttpRequest:request=>{
        const valid = request.url==='https://pcp.trance-0.com/api/v1/agent/chatgpt' &&
          request.method==='POST' && request.anonymous && request.headers.Authorization==='Bearer '+token &&
          request.headers['X-ContextShare-ChatGPT-Receipt']==='1';
        const body = JSON.parse(request.data);
        const post = {valid,body,top:main.scrollTop};
        log.posts.push(post);
        const finish = (status=200)=>{
          if (status!==200) return request.onload({status,response:{code:status===409?'SESSION_LOCKED':'UNAVAILABLE',error:'Private diagnostic'}});
          const before = seen.size;
          for (const message of body.messages) seen.add(message.id);
          post.accepted = seen.size-before;
          const receipt = {conversation_id:body.conversation_id,active_leaf_id:body.active_leaf_id ?? null,
            message_ids:body.messages.map(m=>m.id)};
          request.onload({status,finalUrl:request.url,response:{ok:true,session_id:'fictional',accepted:post.accepted,receipt}});
        };
        if (window.holdLeaf && body.active_leaf_id) window.finishLeaf = finish;
        else queueMicrotask(finish);
        return {abort:()=>{}};
      },
    });
  },{origin,pathname:path(n),revision,tab,accepted,values,bindingId});
  // Run the reviewed installer verbatim inside a lexical location binding.
  // No provider URL ever becomes a browser navigation or network request.
  await page.addScriptTag({content:'((location)=>{\n'+source+'\n})(window.syntheticLocation);'});
}

function handoff(log,paths,total=2,{messages=2,rejectedUploads=0}={}) {
  assert.deepEqual(log.routes,[origin+paths[0]]);
  const initial = paths.length===total;
  assert.deepEqual(log.tabEvents,initial ? ['read','read','saved','read','navigate'] :
    ['read','read','saved','read','read','saved','read','navigate']);
  const saved = log.saved.at(-1);
  const {until,transfer} = saved.contextShareHistory;
  assert.ok(Number.isSafeInteger(until));
  assert.match(transfer,/^[a-f0-9]{32}$/);
  // Check every write, including consumption on arrival. A token, transcript
  // or other additional field in any intermediate queue must fail the check.
  const totals = initial ? {} : {confirmedMessages:messages,addedMessages:messages,rejectedUploads};
  const expected = {contextShareHistory:{paths,total,revision,scroll:true,showSource:true,showCodeSource:true,until,transfer,...totals}};
  assert.deepEqual(log.saved,initial?[expected]:[{},expected]);
  return saved;
}

async function startScan(page) {
  await page.evaluate(()=>{ window.approveHistory = true; });
  await runAction(page,'Sync all sidebar history (oldest first)');
}

async function verifyLateLayout(page,source,expected) {
  // Changing a stylesheet rule leaves the DOM untouched. A mutation alone
  // cannot wake a chat that first rendered with a collapsed transcript.
  for (const rule of ['main {height:0!important}', '[data-testid="accounts-profile-button"] {visibility:hidden}']) {
    await openChat(page,source,2);
    await page.evaluate(rule=>document.styleSheets[0].insertRule(rule,0),rule);
    await page.clock.runFor(6000);
    assert.deepEqual(await page.evaluate(()=>window.fixture.posts),[]);
    await page.evaluate(()=>document.styleSheets[0].deleteRule(0));
    await page.clock.runFor(12000);
    const ready = await page.evaluate(()=>window.fixture);
    assert.deepEqual(ready.posts,expected);
    assert.deepEqual(ready.routes,[]);
    assert.deepEqual(ready.saved,[]);
    assert.equal(await readStatus(page),statusPrefix+receipts);
  }
}

async function verifyDelayedSidebar(page,source) {
  await openChat(page,source,2,{alternate:true});
  await page.clock.runFor(100);
  await startScan(page);
  await page.clock.runFor(10000);
  const panel = page.locator('nav > div');
  const atBottom = ()=>panel.evaluate(el=>el.scrollTop>0 && el.scrollTop+el.clientHeight===el.scrollHeight);
  assert.ok(await atBottom());
  await panel.locator('section').evaluate((section,path)=>{
    const late = document.createElement('a');
    late.setAttribute('href',path);
    late.dataset.updatedAt = '2025-12-01T00:00:00Z';
    late.textContent = 'Earlier chat';
    section.append(late);
  },path(8));
  // The row has been visible for 20 seconds, but the new bottom has not.
  await page.clock.runFor(20500);
  assert.ok(await atBottom());
  const waiting = await page.evaluate(()=>window.fixture);
  assert.deepEqual(waiting.confirmations,[]);
  assert.deepEqual(waiting.saved,[]);
  assert.deepEqual(waiting.routes,[]);
  await page.clock.runFor(4000);
  const done = await page.evaluate(()=>window.fixture);
  assert.equal(done.confirmations.length,1);
  assert.match(done.confirmations[0],/3 discovered sidebar chats in this tab, by oldest update first/);
  assert.equal(await panel.evaluate(el=>el.scrollTop),0);
  assert.deepEqual(done.alerts,[]);
  assert.deepEqual(done.posts,[]);
  handoff(done,[path(8),path(1),path(2)],3);

  // The fixture records assign without leaving the document, just like a
  // cancelled navigation. A stale queue must not survive an ordinary retry.
  await page.clock.runFor(40000);
  const blocked = await page.evaluate(()=>window.fixture);
  assert.deepEqual(blocked.alerts,[
    'ContextShare · History sync stopped because the next chat did not open. Start history sync again to retry.',
  ]);
  assert.deepEqual(blocked.routes,done.routes);
  assert.deepEqual(blocked.saved,[...done.saved,{}]);
  assert.deepEqual(blocked.posts.map(post=>[post.valid,post.body.conversation_id,post.accepted]),[[true,id(2),2]]);
  assert.equal(await readStatus(page),statusPrefix+receipts);
}

async function verifyCancelledNavigation(page,source) {
  await openChat(page,source,2);
  await page.clock.runFor(100);
  await page.evaluate(()=>{ window.approveHistory = true; });
  await runAction(page,'Sync visible history (oldest first)');
  await page.clock.runFor(300);
  // Discard the departing document before its asynchronous cleanup can run.
  await runAction(page,'Cancel history sync');
  const departed = await page.evaluate(()=>{
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    return window.fixture;
  });
  const tab = handoff(departed,[path(1),path(2)]);
  const {transfer,until} = tab.contextShareHistory;
  assert.deepEqual(Object.values(departed.values),[{transfer,until}]);
  assert.deepEqual(departed.alerts,[]);
  await openChat(page,source,1,{tab,values:departed.values});
  await page.clock.runFor(20000);
  const arrived = await page.evaluate(()=>window.fixture);
  assert.deepEqual(arrived.values,{});
  assert.deepEqual(arrived.saved,[{}]);
  assert.deepEqual(arrived.routes,[]);
  assert.deepEqual(arrived.alerts,[]);
  // Ordinary sync can acknowledge the open chat without scrolling or moving on.
  assert.ok(arrived.initialTop>0);
  assert.deepEqual(arrived.posts.map(p=>[p.valid,p.top,p.accepted]),[[true,arrived.initialTop,2]]);
  assert.equal(await readStatus(page),statusPrefix+receipts);
}

async function verifyInterruptedBranch(page,leaf) {
  const selectReply = key=>page.evaluate(key=>{
    document.querySelector('[data-response-body]').dataset.responseBody = key;
    document.querySelector('[data-chatgpt-selection-message-id]').dataset.chatgptSelectionMessageId = key;
  },key);
  // An acknowledgement of a different branch cannot resolve a failed update.
  await page.evaluate(()=>{ window.holdLeaf = false; window.finishLeaf(503); });
  await selectReply(id(20));
  await page.clock.runFor(60000);
  const stopped = await page.evaluate(()=>window.fixture);
  assert.deepEqual(stopped.routes,[]);
  assert.deepEqual(stopped.saved,[{}]);
  assert.match(stopped.alerts.at(-1),/Chat 1 of 2.*paused.*unconfirmed message update.*Retry paused history sync/);
  await selectReply(leaf.body.active_leaf_id);
  await runAction(page,'Retry paused history sync');
  await page.clock.runFor(20000);
  const recovered = await page.evaluate(()=>window.fixture);
  assert.deepEqual(recovered.posts.at(-1),leaf);
  assert.deepEqual(recovered.alerts,stopped.alerts);
  handoff(recovered,[path(2)],2,{messages:3});
}

async function verifyStalledHistory(page,source,queue,accepted,expected) {
  await openChat(page,source,1,{tab:queue,accepted});
  const reply = page.locator('[data-response-body]');
  await reply.evaluate(body=>{
    body.closest('main').setAttribute('aria-busy','true');
    body.querySelector('span').firstChild.data = 'Lake';
  });
  await page.clock.runFor(20000);
  await reply.evaluate(body=>{ body.querySelector('span').firstChild.data += ' 1'; });
  await page.clock.runFor(20000);
  assert.deepEqual(await page.evaluate(()=>window.fixture.alerts),[]);
  await page.clock.runFor(12000);
  await reply.evaluate(body=>{
    body.querySelector('span').firstChild.data += ' is blue.';
    body.closest('main').removeAttribute('aria-busy');
  });
  await page.clock.runFor(4000);
  const paused = await page.evaluate(()=>window.fixture);
  assert.deepEqual(paused.posts,[]);
  assert.deepEqual(paused.routes,[]);
  assert.deepEqual(paused.saved,[{}]);
  assert.equal(paused.alerts.length,1);
  assert.match(paused.alerts[0],/Chat 1 of 2.*paused.*current reply.*Retry paused history sync/);
  assert.doesNotMatch(paused.alerts[0],/Lake|pcp_cgpt_/);
  await runAction(page,'Retry paused history sync');
  await page.clock.runFor(20000);
  const resumed = await page.evaluate(()=>window.fixture);
  assert.deepEqual(resumed.posts,expected);
  assert.deepEqual(resumed.alerts,paused.alerts);
  handoff(resumed,[path(2)]);
}

async function verifyPausedHistory(page,source,queue,accepted,[first,leaf]) {
  // A later branch update for an already saved reply still requires a receipt.
  // Reuse the successful pass as the exact expected transcript and metadata.
  for (const action of ['replace','cancel','retry']) {
    await openChat(page,source,1,{tab:queue,accepted});
    await page.evaluate(()=>{ window.holdLeaf = true; });
    await page.clock.runFor(20000);
    if (action==='replace') {
      await verifyInterruptedBranch(page,leaf);
      continue;
    }
    const cancel = action==='cancel';
    await page.evaluate(()=>window.finishLeaf(409));
    await page.clock.runFor(35000);
    const paused = await page.evaluate(()=>window.fixture);
    assert.deepEqual(paused.posts,[first,{valid:true,body:leaf.body,top:leaf.top}]);
    assert.deepEqual(paused.saved,[{}]);
    assert.deepEqual(paused.routes,[]);
    assert.equal(paused.alerts.length,1);
    assert.match(paused.alerts[0],/Chat 1 of 2.*409.*registered writer.*Retry paused history sync/);
    assert.doesNotMatch(paused.alerts[0],/Private diagnostic|Lake 1|pcp_cgpt_/);
    await runAction(page,cancel?'Cancel history sync':'Retry paused history sync');
    await page.clock.runFor(15000);
    const retry = await page.evaluate(()=>window.fixture);
    assert.deepEqual(retry.saved,[{}]);
    assert.deepEqual(retry.routes,[]);
    if (cancel) {
      assert.deepEqual(retry.posts,paused.posts);
      assert.equal(await control(page,'Retry paused history sync').count(),0);
      assert.match(await readStatus(page),/History sync cancelled/);
      continue;
    }
    const attempts = retry.posts.slice(paused.posts.length);
    assert.deepEqual(attempts.at(-1),paused.posts[1]);
    for (const post of attempts) {
      assert.ok(post.valid);
      assert.equal(post.body.conversation_id,id(1));
      assert.deepEqual(post.body.messages,[first.body.messages[1]]);
    }
    await page.evaluate(()=>window.finishLeaf());
    // The retried reply was already included in the first two-message receipt.
    assert.equal(await readStatus(page),statusPrefix+'Chat 1 of 2. 0 chats confirmed, 2 remaining. 1 rejected upload attempt. '+receipts);
    await page.clock.runFor(10000);
    const resumed = await page.evaluate(()=>window.fixture);
    assert.equal(resumed.posts.length,retry.posts.length);
    assert.deepEqual(resumed.posts.at(-1),leaf);
    assert.deepEqual(resumed.alerts,paused.alerts);
    handoff(resumed,[path(2)],2,{rejectedUploads:1});
  }
}

async function verifyControls(page,source) {
  const bindingId = id(15);
  await page.setViewportSize({width:320,height:568});
  await page.emulateMedia({colorScheme:'dark'});
  await openChat(page,source,2,{bindingId});
  await page.clock.runFor(5000);
  const marker = name=>page.locator('nav a[href="'+path(2)+'"]').getByRole('img',{name});
  const marks = page.getByRole('img',{name:/^ContextShare · /});
  assert.deepEqual(await page.evaluate(()=>window.menuLabels()),['ContextShare · Disable','ContextShare · Unbind']);
  assert.equal(await marker(/Visible branch confirmed/).count(),1);
  const values = await page.evaluate(()=>window.fixture.values);
  assert.deepEqual(Object.keys(values),['contextshare-chatgpt-1-receipt-'+bindingId+'-'+id(2)]);
  assert.ok(Number.isSafeInteger(Object.values(values)[0]));
  await openPanel(page);
  const box = await region(page).boundingBox();
  assert.ok(box && box.x>=0 && box.y>=0 && box.x+box.width<=320 && box.y+box.height<=568);
  const current = control(page,'Sync this chat now');
  for (const item of [trigger(page),current,control(page,'Sync all sidebar history (oldest first)'),
    control(page,'Sync visible history (oldest first)'),control(page,'Open Connections')]) {
    const rect = await item.boundingBox();
    assert.ok(rect && rect.width>=44 && rect.height>=44);
  }
  assert.doesNotMatch(await region(page).innerText(),/Lake|Private|pcp_cgpt_|00000000-/);
  await current.evaluate(el=>el.click());
  await page.clock.runFor(3500);
  assert.equal(await page.evaluate(()=>window.fixture.posts.length),1,'An untrusted page action started a sync');
  await current.press('Space');
  await page.clock.runFor(1100);
  assert.equal(await marker(/Earlier receipt/).count(),1);
  await page.clock.runFor(4000);
  assert.deepEqual(await page.evaluate(()=>window.fixture.posts.map(p=>p.accepted)),[2,0]);
  assert.equal(await marker(/Visible branch confirmed/).count(),1);
  await current.press('Escape');
  assert.ok(!await region(page).isVisible());
  assert.ok(await trigger(page).evaluate(el=>el.matches(':focus')));

  // A server-confirmed branch is historical on reload. A newer sidebar date
  // makes it stale before this page has sent anything to ContextShare.
  await openChat(page,source,2,{values,bindingId});
  assert.equal(await marker(/Earlier receipt/).count(),1);
  await page.locator('nav a[href="'+path(2)+'"]').evaluate(el=>{
    el.dataset.updatedAt='2026-04-01T00:00:00Z';
  });
  await page.clock.runFor(1000);
  assert.equal(await marker(/Chat updated after/).count(),1);
  assert.equal(await page.evaluate(()=>window.fixture.posts.length),0);
  await page.evaluate(()=>{ window.syntheticLocation.search='?temporary-chat=true'; });
  await page.clock.runFor(3000);
  assert.equal(await trigger(page).count(),0);
  assert.equal(await marks.count(),0);
  assert.equal(await page.evaluate(()=>window.fixture.posts.length),0);

  await openChat(page,source,2,{values,bindingId:id(16)});
  assert.equal(await marks.count(),0,'A prior binding must never supply marks');
  await page.evaluate(()=>{ document.querySelector('[data-testid="accounts-profile-button"]').remove(); });
  await page.clock.runFor(4000);
  assert.equal(await trigger(page).count(),0);
  assert.equal(await marks.count(),0);
  assert.equal(await page.evaluate(()=>window.fixture.posts.length),0);
}

export async function verifyChatgptUserscript(browser,source) {
  const context = await browser.newContext({offline:true,serviceWorkers:'block'});
  try {
    const errors = [];
    await context.route('**/*',route=>{ errors.push('unexpected request'); return route.abort(); });
    const page = await context.newPage();
    page.on('pageerror',()=>errors.push('script error'));
    await page.clock.install({time:new Date('2026-03-01T00:00:00Z')});
    await page.clock.pauseAt(new Date('2026-03-01T01:00:00Z'));
    await openChat(page,source,2);
    await page.clock.runFor(5000);
    assert.equal(await readStatus(page),statusPrefix+receipts);
    const automatic = await page.evaluate(()=>window.fixture);
    assert.deepEqual(automatic.posts.map(p=>p.accepted),[2]);
    assert.deepEqual(automatic.routes,[]);
    const sent = automatic.posts[0].body;
    assert.equal(sent.conversation_id,id(2));
    assert.equal(sent.title,'Lake 2');
    assert.equal(sent.active_leaf_id,id(6));
    assert.deepEqual(sent.messages,[
      {id:id(4),role:'user',content:'Describe the fictional lake.'},
      {id:id(6),role:'assistant',content:'Lake 2 is blue.',parent_id:id(4),model:'example',usage:{input_tokens:3,output_tokens:2}},
    ]);

    await runAction(page,'Sync visible history (oldest first)');
    const canceled = await page.evaluate(()=>window.fixture);
    assert.match(canceled.confirmations[0],/2 visible history chats in this tab, by oldest update first/);
    assert.deepEqual(canceled.saved,[]);
    assert.deepEqual(canceled.routes,[]);
    await startScan(page);
    await page.clock.runFor(5000);
    assert.ok(await page.evaluate(()=>document.querySelector('nav').scrollTop>0 && window.fixture.confirmations.length===1));
    await page.clock.runFor(22000);
    const start = await page.evaluate(()=>window.fixture);
    assert.equal(start.confirmations.length,2);
    assert.match(start.confirmations[1],/2 discovered sidebar chats in this tab, by oldest update first/);
    assert.deepEqual(start.posts,automatic.posts);
    const next = handoff(start,[path(1),path(2)]);
    const accepted = sent.messages.map(m=>m.id);
    await openChat(page,source,1,{tab:next,accepted});
    await page.clock.runFor(20000);
    const older = await page.evaluate(()=>window.fixture);
    assert.ok(older.initialTop>0);
    assert.deepEqual(older.posts.map(p=>[p.top,p.accepted]),[[0,2],[older.initialTop,0]]);
    assert.equal(older.posts[0].body.conversation_id,id(1));
    assert.deepEqual(older.posts[0].body.messages,[
      {id:id(3),role:'user',content:'[ChatGPT Web import · 1 image omitted]'},
      {id:id(5),role:'assistant',content:'Lake 1 is blue.',parent_id:id(3),model:'example',usage:{input_tokens:3,output_tokens:2}},
    ]);
    assert.equal(older.posts[1].body.active_leaf_id,id(5));
    const last = handoff(older,[path(2)]);
    await openChat(page,source,2,{tab:last,accepted:[...accepted,id(3),id(5)]});
    await page.clock.runFor(10000);
    const finished = statusPrefix+'History sync finished for 2 chats. 0 remaining. '+
      '4 messages in completed chats (2 new, 2 already recorded). '+receipts;
    assert.equal(await readStatus(page),finished);
    await page.evaluate(()=>{ document.body.append(document.createElement('aside')); });
    await page.clock.runFor(3000);
    assert.equal(await readStatus(page),finished);
    const newer = await page.evaluate(()=>window.fixture);
    assert.deepEqual(newer.saved,[{}]);
    assert.deepEqual(newer.tabEvents,['read','read','saved','read']);
    assert.deepEqual(newer.routes,[]);
    assert.deepEqual(newer.posts,[{body:sent,valid:true,accepted:0,top:0}]);
    assert.deepEqual([...start.alerts,...older.alerts,...newer.alerts],[]);
    assert.ok([...start.posts,...older.posts].every(post=>post.valid));
    await verifyPausedHistory(page,source,next,accepted,older.posts);
    await verifyStalledHistory(page,source,next,accepted,older.posts);
    await verifyCancelledNavigation(page,source);
    await verifyDelayedSidebar(page,source);
    await verifyLateLayout(page,source,automatic.posts);
    await verifyControls(page,source);
    assert.deepEqual(context.pages(),[page]);
    assert.deepEqual(errors,[]);
  } finally {
    await context.close();
  }
}
