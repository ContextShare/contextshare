import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('./userscript/pairing.js',import.meta.url),'utf8');
const site = 'https://pcp.trance-0.com';
const base = site+'/api/v1/web-plugins/';
const pair_id = randomUUID(), token_id = randomUUID();
const verification_uri = '/settings/web-plugins?pair_id='+pair_id;
const ticket = {pair_id,user_code:'ABCD-0000-1234',device_code:'d'.repeat(64),expires_in:600,interval:5,verification_uri};
const paired = {status:'paired',provider:'chatgpt',token_id,expires_at:'2099-02-03T00:00:00Z'};
const ok = {ok:true,revoked:true,id:token_id};

// Run only the isolated binding helper. All credentials and responses here are synthetic.
function harness(replies, hideDuring) {
  const requests = [], notices = [], tabs = [], delays = [], window = new EventTarget();
  const document = new EventTarget();
  let hidden = false;
  document.hidden = false;
  let now = 1000, cancel;
  const browser = runInNewContext(source + '\n({pairBrowser,unpairBrowser})', {
    window, document, crypto:webcrypto, bytes:new TextEncoder(), Date:class extends Date {static now(){return now;}},
    tokenFormat:/^pcp_cgpt_[a-f0-9]{64}$/, uuid:/^[a-f0-9-]{36}$/,
    setTimeout(fn,ms) {
      const task = {pending:true};
      queueMicrotask(()=>{
        if (!task.pending) return;
        if (document.hidden && ms>16000 && hideDuring!=='expire') {
          document.hidden = false;
          document.dispatchEvent(new Event('visibilitychange'));
          return;
        }
        delays.push(ms); now+=ms; fn();
      });
      return task;
    },
    clearTimeout(task) { task.pending=false; },
    setPairingStatus(message,stop) { notices.push(message); cancel=stop; },
    GM_openInTab(url,options) { tabs.push({url,active:options.active}); },
    GM_xmlhttpRequest(options) {
      requests.push(options);
      if (!hidden && (options.url===base+hideDuring || hideDuring==='expire')) hidden = document.hidden = true;
      if (options.url===base+'poll' && hideDuring==='pair') assert.equal(document.hidden,false);
      const next = replies.shift();
      if (!next) return;
      if (next==='cancel') { cancel(); return; }
      if (next==='leave') { window.dispatchEvent(new Event('pagehide')); return; }
      if (next==='offline') { options.onerror(); return; }
      const [status,response,finalUrl=options.url] = next;
      options.onload({status,response,finalUrl});
    },
  });
  return {...browser,requests,notices,tabs,delays,document};
}

test('waits for the visible chat before claiming or saving a binding and respects the original deadline',async()=>{
  for (const phase of ['pair','poll','expire']) {
    const h=harness([[201,ticket],[200,paired]],phase);
    const result=await h.pairBrowser();
    if (phase==='expire') {
      assert.equal(result,undefined);
      assert.equal(h.requests.length,1);
      assert.match(h.notices.at(-1),/expired/);
    } else {
      assert.equal(result?.bindingId,token_id);
      assert.equal(h.document.hidden,false);
      assert.equal(h.requests.length,2);
    }
  }
});

test('only a local digest is registered and a confirmed browser can revoke only itself',async()=>{
  const h=harness([[201,ticket],[202,{status:'pending',interval:5}],[429,{code:'SLOW_DOWN',interval:10}],[200,paired],[200,ok]]);
  const result=await h.pairBrowser();
  assert.ok(result?.token && result.bindingId===token_id && result.expiresAt===paired.expires_at);
  assert.deepEqual(h.tabs,[{url:site+verification_uri,active:false}]);
  assert.deepEqual(h.delays,[5000,5000,10000]);
  assert.ok(h.notices.some(n=>n.includes(ticket.user_code)));
  assert.ok(!JSON.stringify([h.tabs,h.notices]).includes(ticket.device_code));
  assert.ok(!JSON.stringify([h.requests,h.tabs,h.notices]).includes(result.token));
  const [start,...polls] = h.requests;
  assert.equal(start.url,base+'pair');
  const first = JSON.parse(start.data);
  assert.deepEqual(Object.keys(first).sort(),['credential_hash','provider']);
  assert.ok(first.provider==='chatgpt' && first.credential_hash===createHash('sha256').update(result.token).digest('hex'));
  assert.ok(polls.every(p=>p.url===base+'poll' && JSON.parse(p.data).device_code===ticket.device_code));
  assert.ok(h.requests.every(p=>!p.headers.Authorization));
  assert.ok(await h.unpairBrowser(result));
  const last=h.requests.at(-1);
  assert.ok(last.url===base+'disconnect' && last.headers.Authorization==='Bearer '+result.token);
  assert.deepEqual(JSON.parse(last.data),{provider:'chatgpt'});
  assert.ok(h.requests.every(p=>p.method==='POST' && p.timeout===15000 && p.anonymous && p.redirect==='error'));
});

test('never open a different destination, a URL carrying a code or a malformed ticket',async()=>{
  for (const patch of [{verification_uri:'https://other.invalid/'},{verification_uri:verification_uri+'&code=hidden'},
      {pair_id:'bad'},{user_code:'unexpected'},{device_code:'bad'},{expires_in:601},{interval:0}]) {
    const h=harness([[201,{...ticket,...patch}]]);
    assert.equal(await h.pairBrowser(),undefined);
    assert.equal(h.tabs.length,0);
    assert.equal(h.requests.length,1);
  }
  const h=harness([[201,ticket,'https://other.invalid/']]);
  assert.equal(await h.pairBrowser(),undefined);
  assert.equal(h.tabs.length,0);
});

test('no binding on expiry, missing approval, timeout or browser departure',async()=>{
  for (const reply of [[404,{}],[403,{}],[200,{...paired,provider:'other'}],[200,{...paired,expires_at:'invalid'}],
    'cancel','leave','offline']) {
    const h=harness([[201,ticket],reply,...(reply==='offline'?[[404,{}]]:[]),[200,ok]]);
    assert.equal(await h.pairBrowser(),undefined);
    assert.equal(h.requests.at(-1).url,base+'disconnect');
  }
  const h=harness([[201,{...ticket,expires_in:3}]]);
  assert.equal(await h.pairBrowser(),undefined);
  assert.equal(h.requests.length,1);
  assert.match(h.notices.at(-1),/expired/);
  const timeout=harness([]);
  assert.equal(await timeout.pairBrowser(),undefined);
  assert.deepEqual(timeout.delays,[16000]);
});

test('an invalid disconnect request cannot send arbitrary bearer credentials',async()=>{
  const h=harness([]);
  assert.equal(await h.unpairBrowser({token:'wrong-kind'}),false);
  assert.equal(h.requests.length,0);
});
