// Only the job-private synthetic application. Never open a provider page or access a real conversation.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import postgres from 'postgres';

const host = 'http://127.0.0.1:3000';
const api = host+'/api/v1/';
const endpoint = api+'chatgpt-import';
const incoming = api+'agent/chatgpt';
const {PCP_TEST_DATABASE_URL:database, PCP_UI_SESSION:session, PCP_UI_CSRF:csrf, PCP_UI_BASE, GIT_COMMIT} = process.env;
assert.ok(/^postgresql:\/\/postgres:[0-9a-f]{64}@pcp-approval-\d+-\d+-db:5432\/pcp_test$/.test(database));
assert.ok(session && csrf && GIT_COMMIT && PCP_UI_BASE===host);
const get = url=>fetch(url,{redirect:'error',signal:AbortSignal.timeout(7000)});
const health = await (await get(api+'health')).json();
assert.equal(health.build.target,'jenkins-ci');
assert.equal(health.build.commit,GIT_COMMIT);
const headers = {cookie:'__Host-pcp_session='+session+'; __Host-pcp_csrf='+csrf,'X-PCP-CSRF':csrf};
const mutate = (path,method,auth,body)=>fetch(path,{method,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000),
  headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify(body)});
const auth = key=>({authorization:'Bearer '+key});
const sql = postgres(database,{max:1,connect_timeout:5,onnotice(){}});
const name = 'Browser fixture '+randomUUID();
const batch = {conversation_id:randomUUID(),title:name,
  messages:[{id:randomUUID(),role:'user',content:'Example request'},{id:randomUUID(),role:'assistant',content:'Example answer'}]};
const button = (page,label)=>page.getByRole('button',{name:label,exact:true});
const tokens = page=>page.getByRole('list',{name:'Import tokens',exact:true});
const secret = page=>page.getByRole('textbox',{name:'New import token',exact:true});
const sizes = [1280,320];
const tokenIds = new Set();
let phase = 'userscript installation';
let browser;
const errors = [];
try {
  const script = await get(host+'/contextshare-chatgpt.user.js');
  assert.equal(script.status,200);
  assert.match(script.headers.get('content-type'),/^text\/javascript/);
  assert.equal(script.headers.get('x-content-type-options'),'nosniff');
  const source = readFileSync(new URL('./contextshare-chatgpt.user.js',import.meta.url),'utf8');
  assert.ok((await script.text())===source,'The installation route must serve the reviewed script exactly.');
  assert.equal((await get(endpoint)).status,401);
  assert.equal((await mutate(endpoint,'POST',{cookie:headers.cookie},{})).status,403);
  assert.equal((await mutate(incoming,'POST',headers,batch)).status,401);
  browser = await chromium.launch({headless:true});
  for (const width of sizes) {
    phase = 'personal Settings on '+width+'px';
    const context = await browser.newContext({viewport:{width,height:720},hasTouch:width===320,
      isMobile:width===320,colorScheme:width===320?'dark':'light'});
    const base = {url:'https://127.0.0.1:3000/',secure:true,sameSite:'Lax'};
    await context.addCookies([
      {...base,name:'__Host-pcp_session',value:session,httpOnly:true},
      {...base,name:'__Host-pcp_csrf',value:csrf},
    ]);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror',()=>errors.push('unexpected page error'));
    page.on('request',r=>{ if (!r.url().startsWith(host+'/') || r.url().includes('pcp_cgpt_')) errors.push('unexpected URL'); });
    await page.goto(host+'/settings#chatgpt-import');
    const panel = page.getByRole('region',{name:'Selected settings',exact:true});
    await panel.getByRole('heading',{name:'ChatGPT import',exact:true}).waitFor();
    assert.equal(await panel.getByRole('link',{name:'Install userscript'}).getAttribute('href'),'/contextshare-chatgpt.user.js');
    const personalName = name+' '+width;
    await page.getByRole('textbox',{name:'Browser name'}).fill(personalName);
    await page.getByRole('combobox',{name:'Expires in'}).selectOption('1h');
    const created = page.waitForResponse(r=>r.url()===endpoint && r.request().method()==='POST');
    await button(page,'Create token').click();
    const response = await created;
    assert.equal(response.status(),201);
    assert.match(response.headers()['cache-control'],/no-store/);
    const issued = await response.json();
    tokenIds.add(issued.id);
    assert.ok(/^pcp_cgpt_[a-f0-9]{64}$/.test(issued.token));
    assert.ok((await secret(page).inputValue())===issued.token);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    assert.ok(!await page.evaluate(()=>/pcp_cgpt_/.test(JSON.stringify([localStorage,sessionStorage,document.cookie]))));
    if (width===1280) {
      phase = 'concurrent import, retry and token isolation';
      const replacement = await mutate(endpoint,'POST',headers,{name,expires_in:'1h'});
      assert.equal(replacement.status,201);
      const second = await replacement.json();
      tokenIds.add(second.id);
      const list = await (await fetch(endpoint,{headers,redirect:'error'})).json();
      assert.ok(list.tokens.some(t=>t.id===issued.id));
      assert.ok(!/pcp_cgpt_|token_hash/.test(JSON.stringify(list)));
      assert.equal((await fetch(endpoint,{headers:auth(issued.token),redirect:'error'})).status,401);
      const imports = await Promise.all([issued.token,second.token].map(key=>mutate(incoming,'POST',auth(key),batch)));
      assert.deepEqual(imports.map(r=>r.status),[200,200]);
      const results = await Promise.all(imports.map(r=>r.json()));
      assert.equal(results[0].session_id,results[1].session_id);
      assert.deepEqual(results.map(r=>r.accepted).sort(),[0,2]);
      assert.equal((await mutate(incoming,'POST',auth(issued.token),
        {...batch,messages:[{...batch.messages[0],content:'Changed'}]})).status,409);
      assert.equal((await mutate(endpoint,'PATCH',headers,{token_id:second.id,revoke:true})).status,200);
      await page.getByRole('navigation',{name:'Settings',exact:true}).getByRole('link',{name:'General',exact:true}).click();
      await secret(page).waitFor({state:'detached'});
      await page.goBack();
      await button(page,'Create token').waitFor();
    } else {
      await button(page,'Dismiss').click();
    }
    phase = 'one-time disclosure and revocation on '+width+'px';
    assert.equal(await secret(page).count(),0);
    const row = tokens(page).getByRole('listitem').filter({hasText:personalName});
    await button(row,'Revoke '+personalName).click();
    await button(row,'Cancel').click();
    await button(row,'Revoke '+personalName).click();
    const revoked = page.waitForResponse(r=>r.url()===endpoint && r.request().method()==='PATCH');
    await button(row,'Confirm revoke').click();
    assert.equal((await revoked).status(),200);
    await row.getByText(/· revoked/).waitFor();
    assert.equal((await mutate(incoming,'POST',auth(issued.token),batch)).status,401);
    phase = 'review and repeat a signed-in history import on '+width+'px';
    await panel.getByText('Import history',{exact:true}).click();
    const file = panel.getByLabel('conversations.json',{exact:true});
    if (width===1280) {
      await file.setInputFiles({name:'conversations.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify([batch]))});
    } else {
      await panel.getByRole('textbox',{name:'Conversation JSON'}).fill(JSON.stringify(batch));
    }
    await button(panel,'Review import').click();
    await panel.getByText('1 conversation · 2 messages · 1 batch',{exact:true}).waitFor();
    const receipt = page.waitForResponse(r=>r.url()===endpoint+'/history' && r.request().method()==='POST');
    await button(panel,'Confirm import').click();
    assert.equal((await receipt).status(),200);
    await panel.getByText('Imported 0 new messages. Checked 2 in 1 conversation.',{exact:true}).waitFor();
    assert.equal(await panel.getByRole('textbox',{name:'Conversation JSON'}).inputValue(),'');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.reload();
    await row.getByText(/· revoked/).waitFor();
    assert.equal(await secret(page).count(),0);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await context.close();
  }
  assert.deepEqual(errors,[]);
  console.log('Verified installer, one-time token display, CSRF, import deduplication, revocation and 320px layout.');
} catch (error) {
  // Keep responses and browser arguments out of CI logs.
  console.error('ChatGPT import verification failed during '+phase+' ('+error.name+').');
  process.exitCode = 1;
} finally {
  await browser?.close();
  for (const id of tokenIds) {
    await mutate(endpoint,'PATCH',headers,{token_id:id,revoke:true}).catch(()=>{});
  }
  await sql.begin(async tx=>{
    const owned = await tx`SELECT s.id,s.task_id FROM sessions s JOIN chatgpt_conversations c ON c.session_id=s.id
      WHERE s.owner_user_id='reviewer' AND c.owner_id='reviewer' AND c.conversation_id=${batch.conversation_id}::uuid`;
    for (const row of owned) {
      await tx`DELETE FROM events WHERE session_id=${row.id}`;
      await tx`DELETE FROM messages WHERE session_id=${row.id}`;
      await tx`DELETE FROM sessions WHERE id=${row.id} AND owner_user_id='reviewer'`;
      await tx`DELETE FROM tasks WHERE id=${row.task_id} AND owner_user_id='reviewer'`;
    }
    if (tokenIds.size) await tx`DELETE FROM chatgpt_import_tokens WHERE owner_id='reviewer' AND id IN ${tx([...tokenIds])}`;
  });
  await sql.end({timeout:3});
}
