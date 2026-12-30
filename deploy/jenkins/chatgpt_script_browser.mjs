import assert from 'node:assert/strict';

const id = n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const path = n=>'/c/'+id(n);
const origin = 'https://chatgpt.com';
const revision = id(7);

// The first sidebar row is deliberately oldest, so reversing the DOM would
// visit the wrong chat. Both the sidebar and the older transcript overflow.
function documentFor(n) {
  const prompt = id(n+2), reply = id(n+4);
  const image = '<img width="32" height="32" alt="Private thumbnail" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">';
  const body = n===1
    ? `<div><button aria-haspopup="dialog" aria-label="Private thumbnail">${image}</button></div>`
    : '<div data-user-message-bubble>Describe the fictional lake.</div>';
  return `<!doctype html><title>Lake ${n} – ChatGPT</title>
    <style>
      h4{margin:0} nav{height:40px;overflow-y:auto} nav a{display:block;height:40px}
      .sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
    </style>
    <button data-testid="accounts-profile-button">Fixture account</button>
    <nav aria-label="Chat history">
      <a href="${path(1)}" data-updated-at="2026-01-01T00:00:00Z">First</a>
      <a href="${path(2)}" data-updated-at="2026-02-01T00:00:00Z">Last</a>
    </nav>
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

async function openChat(page,source,n,tab={},accepted=[]) {
  await page.goto('about:blank');
  await page.setContent(documentFor(n));
  await page.evaluate(({origin,pathname,revision,tab,accepted})=>{
    const token = 'pcp_cgpt_'+'0'.repeat(64);
    const menus = new Map(), seen = new Set(accepted);
    const main = document.querySelector('main');
    main.scrollTop = main.scrollHeight;
    const log = window.fixture = {initialTop:main.scrollTop,posts:[],saved:[],routes:[],confirmations:[],alerts:[]};
    Object.assign(window,{
      syntheticLocation:{origin,pathname,search:'',assign:url=>log.routes.push(url)},
      command:name=>menus.get('ContextShare · '+name)(),
      alert:text=>log.alerts.push(text),
      confirm:text=>{ log.confirmations.push(text); return window.approveHistory===true; },
      GM_getValue:key=>key==='contextshare-chatgpt-1' ? {token,revision,enabled:true} : undefined,
      GM_addValueChangeListener:()=>{},
      GM_registerMenuCommand:(label,action)=>{ menus.set(label,action); return label; },
      GM_getTab:callback=>callback(structuredClone(tab)),
      GM_saveTab:value=>{ tab=structuredClone(value); log.saved.push(tab); },
      GM_xmlhttpRequest:request=>{
        const valid = request.url==='https://pcp.trance-0.com/api/v1/agent/chatgpt' &&
          request.method==='POST' && request.anonymous && request.headers.Authorization==='Bearer '+token;
        const body = JSON.parse(request.data);
        const post = {valid,body,top:main.scrollTop};
        log.posts.push(post);
        const finish = (status=200)=>{
          if (status===409) return request.onload({status,response:{code:'SESSION_LOCKED',error:'Private diagnostic'}});
          const before = seen.size;
          for (const message of body.messages) seen.add(message.id);
          post.accepted = seen.size-before;
          request.onload({status,finalUrl:request.url,response:{ok:true,session_id:'fictional',accepted:post.accepted}});
        };
        if (window.holdLeaf && body.active_leaf_id) window.finishLeaf = finish;
        else queueMicrotask(finish);
        return {abort:()=>{}};
      },
    });
  },{origin,pathname:path(n),revision,tab,accepted});
  // Run the reviewed installer verbatim inside a lexical location binding.
  // No provider URL ever becomes a browser navigation or network request.
  await page.addScriptTag({content:'((location)=>{\n'+source+'\n})(window.syntheticLocation);'});
}

function handoff(log,paths) {
  assert.deepEqual(log.routes,[origin+paths[0]]);
  const saved = log.saved.at(-1);
  const until = saved.contextShareHistory.until;
  assert.ok(Number.isSafeInteger(until));
  // Check every write, including consumption on arrival. A token, transcript
  // or other additional field in any intermediate queue must fail the check.
  const expected = {contextShareHistory:{paths,total:2,revision,scroll:true,showSource:true,showCodeSource:true,until}};
  assert.deepEqual(log.saved,paths.length===2?[expected]:[{},expected]);
  return saved;
}

async function verifyPausedHistory(page,source,queue,accepted,[first,leaf]) {
  // A later branch update for an already saved reply still requires a receipt.
  // Reuse the successful pass as the exact expected transcript and metadata.
  for (const cancel of [true,false]) {
    await openChat(page,source,1,queue,accepted);
    await page.evaluate(()=>{ window.holdLeaf = true; });
    await page.clock.runFor(20000);
    await page.evaluate(()=>window.finishLeaf(409));
    await page.clock.runFor(35000);
    const paused = await page.evaluate(()=>window.fixture);
    assert.deepEqual(paused.posts,[first,{valid:true,body:leaf.body,top:leaf.top}]);
    assert.deepEqual(paused.saved,[{}]);
    assert.deepEqual(paused.routes,[]);
    assert.equal(paused.alerts.length,1);
    assert.match(paused.alerts[0],/Chat 1 of 2.*409.*registered writer.*Retry paused history sync/);
    assert.doesNotMatch(paused.alerts[0],/Private diagnostic|Lake 1|pcp_cgpt_/);
    await page.evaluate(cancel=>{
      if (cancel) window.command('Cancel history sync');
      window.command('Retry paused history sync');
    },cancel);
    await page.clock.runFor(15000);
    const retry = await page.evaluate(()=>window.fixture);
    assert.deepEqual(retry.saved,[{}]);
    assert.deepEqual(retry.routes,[]);
    if (cancel) {
      assert.deepEqual(retry.posts,paused.posts);
      assert.match(retry.alerts.at(-1),/No history sync is paused/);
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
    await page.clock.runFor(10000);
    const resumed = await page.evaluate(()=>window.fixture);
    assert.equal(resumed.posts.length,retry.posts.length);
    assert.deepEqual(resumed.posts.at(-1),leaf);
    assert.deepEqual(resumed.alerts,paused.alerts);
    handoff(resumed,[path(2)]);
  }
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

    await page.evaluate(()=>window.command('Sync visible history (oldest first)'));
    const canceled = await page.evaluate(()=>window.fixture);
    assert.match(canceled.confirmations[0],/2 visible history chats in this tab, by oldest update first/);
    assert.deepEqual(canceled.saved,[]);
    assert.deepEqual(canceled.routes,[]);
    await page.evaluate(()=>{
      window.approveHistory = true;
      window.command('Sync all sidebar history (oldest first)');
    });
    await page.clock.runFor(5000);
    assert.ok(await page.evaluate(()=>document.querySelector('nav').scrollTop>0 && window.fixture.confirmations.length===1));
    await page.clock.runFor(22000);
    const start = await page.evaluate(()=>window.fixture);
    assert.equal(start.confirmations.length,2);
    assert.match(start.confirmations[1],/2 discovered sidebar chats in this tab, by oldest update first/);
    assert.deepEqual(start.posts,automatic.posts);
    const next = handoff(start,[path(1),path(2)]);
    const accepted = sent.messages.map(m=>m.id);
    await openChat(page,source,1,next,accepted);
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
    await openChat(page,source,2,last,[...accepted,id(3),id(5)]);
    await page.clock.runFor(10000);
    await page.evaluate(()=>window.command('Status'));
    const newer = await page.evaluate(()=>window.fixture);
    assert.deepEqual(newer.saved,[{}]);
    assert.deepEqual(newer.routes,[]);
    assert.deepEqual(newer.posts,[{body:sent,valid:true,accepted:0,top:0}]);
    assert.deepEqual([...start.alerts,...older.alerts,...newer.alerts],['ContextShare · History sync finished for 2 chats.']);
    assert.ok([...start.posts,...older.posts].every(post=>post.valid));
    await verifyPausedHistory(page,source,next,accepted,older.posts);
    assert.deepEqual(context.pages(),[page]);
    assert.deepEqual(errors,[]);
  } finally {
    await context.close();
  }
}
