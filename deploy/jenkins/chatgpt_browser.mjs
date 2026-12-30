// Only the job-private synthetic application. Never open a provider page or access a real conversation.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { assembleUserscript } from './chatgpt-userscript/assemble.mjs';
import { verifyChatgptUserscript } from './chatgpt_script_browser.mjs';
import { chromium } from 'playwright-core';
import {
  host, fixtureDatabase, signedPage, role, button, selectedSettings, settingsNav, fitsScreen, expectResponse,
} from './browser_fixture.mjs';

const api = host+'/api/v1/';
const endpoint = api+'chatgpt-import';
const incoming = api+'agent/chatgpt';
const { PCP_UI_SESSION: session, PCP_UI_CSRF: csrf } = process.env;
assert.ok(session && csrf);
const { sql } = await fixtureDatabase({ healthTimeout: 7000 });
const get = url=>fetch(url,{redirect:'error',signal:AbortSignal.timeout(7000)});
const headers = {cookie:'__Host-pcp_session='+session+'; __Host-pcp_csrf='+csrf,'X-PCP-CSRF':csrf};
const mutate = (path,method,auth,body)=>fetch(path,{method,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000),
  headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify(body)});
const auth = key=>({authorization:'Bearer '+key});
const name = 'Browser fixture '+randomUUID();
const batch = {conversation_id:randomUUID(),title:name,
  messages:[{id:randomUUID(),role:'user',content:'Example request'},
    {id:randomUUID(),role:'assistant',content:'Example answer '.repeat(7_000)+'✓'}]};
const tokens = page => role(page, 'list', 'Import tokens');
const secret = page => role(page, 'textbox', 'New import token');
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
  const source = assembleUserscript(fileURLToPath(new URL('./chatgpt-userscript/',import.meta.url)));
  assert.ok(source.startsWith('// ==UserScript==\n'));
  assert.ok((await script.text())===source,'The installation route must serve the reviewed script exactly.');
  assert.equal((await get(endpoint)).status,401);
  assert.equal((await mutate(endpoint,'POST',{cookie:headers.cookie},{})).status,403);
  assert.equal((await mutate(incoming,'POST',headers,batch)).status,401);
  browser = await chromium.launch({headless:true});
  phase = 'assembled userscript on an isolated synthetic page';
  await verifyChatgptUserscript(browser, source);
  console.log('Verified offline userscript page load, sidebar scan, ordered handoff and duplicate receipts in one tab.');
  for (const width of sizes) {
    phase = 'personal Settings on '+width+'px';
    const page = await signedPage(browser, errors, { session, csrf }, {
      mobile: width === 320, width, height: 720, colorScheme: width === 320 ? 'dark' : 'light',
      failure: 'unexpected page error',
    });
    page.on('request',r=>{ if (!r.url().startsWith(host+'/') || r.url().includes('pcp_cgpt_')) errors.push('unexpected URL'); });
    await page.goto(host+'/settings#chatgpt-import');
    const panel = selectedSettings(page);
    await role(panel, 'heading', 'ChatGPT import').waitFor();
    assert.equal(await panel.getByRole('link',{name:'Install userscript'}).getAttribute('href'),'/contextshare-chatgpt.user.js');
    const personalName = name+' '+width;
    await page.getByRole('textbox',{name:'Browser name'}).fill(personalName);
    await page.getByRole('combobox',{name:'Expires in'}).selectOption('1h');
    const response = await expectResponse(page, 'POST', endpoint, 201, () => button(page,'Create token').click());
    assert.match(response.headers()['cache-control'],/no-store/);
    const issued = await response.json();
    tokenIds.add(issued.id);
    assert.ok(/^pcp_cgpt_[a-f0-9]{64}$/.test(issued.token));
    assert.ok((await secret(page).inputValue())===issued.token);
    await fitsScreen(page);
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
      await role(settingsNav(page), 'link', 'General').click();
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
    await expectResponse(page, 'PATCH', endpoint, 200, () => button(row,'Confirm revoke').click());
    await row.getByText(/· revoked/).waitFor();
    assert.equal((await mutate(incoming,'POST',auth(issued.token),batch)).status,401);
    const history = panel.getByText('Import history',{exact:true});
    const paste = role(panel, 'textbox', 'Conversation JSON');
    let uploads = 0;
    page.on('request', request => { if (request.url() === endpoint + '/history') uploads++; });
    await history.click();
    if (width===1280) {
      phase = 'missing importer script after a deployment';
      const sample = JSON.stringify({...batch, messages:[batch.messages[0]]});
      await paste.fill(sample);
      const scripts = /\/_next\/static\/chunks\/.*\.js(?:\?|$)/;
      await page.route(scripts, route => route.fulfill({ status: 404, body: '' }));
      await button(panel,'Review import').click();
      await panel.getByText(/The history importer could not load\. Reload Settings/).waitFor();
      assert.ok(await paste.inputValue() === sample);
      assert.equal(await button(panel,'Confirm import').count(),0);
      assert.equal(uploads,0);
      await page.unroute(scripts);
      await page.reload();
      await row.getByText(/· revoked/).waitFor();
      if (!await paste.isVisible()) await history.click();
      phase = 'malformed JSON after reloading the importer';
      await paste.fill('{');
      await button(panel,'Review import').click();
      await panel.getByText(/No import started\. Check the JSON file/).waitFor();
      assert.equal(uploads,0);
    }
    phase = 'review and repeat a signed-in history import on '+width+'px';
    const file = panel.getByLabel('conversations.json',{exact:true});
    if (width===1280) {
      await file.setInputFiles({name:'conversations.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify([batch]))});
    } else {
      await paste.fill(JSON.stringify(batch));
    }
    await button(panel,'Review import').click();
    await panel.getByText('1 conversation · 2 messages · 1 batch',{exact:true}).waitFor();
    assert.equal(uploads,0);
    await expectResponse(page, 'POST', endpoint + '/history', 200, () => button(panel,'Confirm import').click());
    await panel.getByText('Imported 0 new messages. Checked 2 in 1 conversation.',{exact:true}).waitFor();
    assert.equal(await paste.inputValue(),'');
    await fitsScreen(page);
    await page.reload();
    await row.getByText(/· revoked/).waitFor();
    assert.equal(await secret(page).count(),0);
    await fitsScreen(page);
    await page.context().close();
  }
  assert.deepEqual(errors,[]);
  console.log('Verified installer, one-time token display, CSRF, import deduplication, revocation and 320px layout.');
} catch (error) {
  // Keep responses and browser arguments out of CI logs.
  const line = error.stack?.match(/chatgpt_script_browser\.mjs:(\d+):/);
  const where = line ? ' at userscript check line '+line[1] : '';
  console.error('ChatGPT import verification failed during '+phase+where+' ('+error.name+').');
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
