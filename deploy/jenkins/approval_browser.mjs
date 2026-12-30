import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import postgres from 'postgres';

// No configurable target. CI shares only the disposable app's network namespace.
const baseUrl = 'http://127.0.0.1:3000';
const stateDir = '/tmp/approval-fixture';
const native_id = randomUUID(), run_id = randomUUID();
const token = process.env.PCP_TEST_PLUGIN;
const api = path => baseUrl + '/api/v1/' + path;
const write = (file, data) => writeFile(stateDir + '/' + file, JSON.stringify(data), {mode:0o600});
const question = {
  title: 'Where should fallback search run?', where: 'Search / query path',
  why: 'The index can be offline.', how: 'Measure query latency and verify scope.',
  context: 'A synthetic integration check.', impact: 'normal', urgency: 'normal',
  options: [
    {id:'sql',label:'Bounded SQL',advantage:'No extra service',drawback:'Limited ranking',confidence:0.55},
    {id:'index',label:'Full text',advantage:'Better recall',drawback:'Additional index',confidence:0.45},
  ], recommended_id:'sql',
};
async function plugin(path, body) {
  const result = await fetch(api('plugin/' + path), {method:'POST',redirect:'error',signal:AbortSignal.timeout(7500),
    headers:{authorization:'Bearer ' + token,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal(result.status, 200, path + ' failed with HTTP ' + result.status);
  return result.json();
}

async function attempt(step, fn, ms = 25000) {
  const end = Date.now()+ms;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result;
    await delay(250);
  }
  throw Error('Unable to verify Approval: browser CI / timed out waiting for ' + step);
}

const running = new Set();
function waiter(...args) {
  const child = spawn(process.execPath, ['adapters/codex/bin/pcp-approval.mjs',...args], {
    env: {PATH:process.env.PATH,HOME:'/tmp',PCP_INSTANCE_CONFIG:stateDir+'/instance.json',CODEX_THREAD_ID:native_id},
    stdio:['ignore','pipe','pipe'],timeout:90000,
  });
  running.add(child);
  let output='', updates='';
  child.stderr.on('data', chunk => { updates += chunk; });
  child.stdout.on('data', chunk => { output += chunk; });
  return new Promise(resolve => child.once('close', code => {
    running.delete(child);
    resolve({code, output, updates});
  }));
}

const health = await attempt('the runtime health check',async () => {
  const response = await fetch(api('health'),{signal:AbortSignal.timeout(4000)}).catch(() => null);
  return response?.ok && response.json();
},45000);
assert.equal(health.build.commit, process.env.GIT_COMMIT);
assert.equal(health.build.target,'jenkins-ci');
console.log('Verified runtime health, version ' + health.version + ', commit ' + health.build.commit);
const unauthenticated = await fetch(api('approvals'),{redirect:'error',signal:AbortSignal.timeout(5000)});
assert.equal(unauthenticated.status,401);
const binding = await plugin('lifecycle',{native_id,run_id,action:'start',title:'Check search defaults'});
const {session_id,task_id,external_key} = binding;
await mkdir(stateDir+'/lifecycle',{recursive:true,mode:0o700});
await write('instance.json',{baseUrl,token,stateDir});
await write('settings.json',{instance_id:'fixture',device_id:'ci-desktop',config:{sync_enabled:true}});
await write('lifecycle/'+native_id+'.json',{baseUrl,instanceId:'fixture',remoteId:session_id,taskId:task_id,
  runId:run_id,externalKey:external_key,status:'active'});
const expires_at = new Date(Date.now()+600000).toISOString();
const id = randomUUID();
await write('request.json',{id,expires_at,question});
const previewHtml = n => '<!doctype html><style>summary{color:#036}</style><details><summary>Sample '+n+
  '</summary><p>Revision '+n+' example</p></details><script>throw Error("untrusted")</script>'+
  '<img src="/unexpected-preview-request"><form><input></form>';
const writePreview = n => writeFile(stateDir+'/sample.html',previewHtml(n),{mode:0o600});
const folderPath = '/artifacts?approval_folder='+id;
const folderApi = api('artifacts/approvals?approval_folder='+id);
function assertWaiting({updates,output}) {
  const first = JSON.parse(updates.trim().split('\n')[0]);
  assert.equal(first.event,'waiting');
  assert.equal(first.board,baseUrl+'/approvals?id='+id);
  assert.equal(first.approval_folder,baseUrl+folderPath);
  assert.doesNotMatch(updates+output,/doctype html|unexpected-preview-request|sample\.html/);
}
async function folderInfo(cookie,status) {
  const response=await fetch(folderApi,{headers:cookie?{cookie:'__Host-pcp_session='+cookie}:{},
    redirect:'error',signal:AbortSignal.timeout(5000)});
  assert.equal(response.status,status);
  assert.match(response.headers.get('cache-control')||'',/no-store/);
  const body=await response.text();
  assert.doesNotMatch(body,/doctype html|unexpected-preview-request/);
  if(status===200) return JSON.parse(body);
  assert.ok(!body.includes(task_id) && !body.includes(question.title));
}

// Deliberately disagree with timestamp order. Only this run's highest ordinal
// should be visible, even after the question has moved to history.
const messages = [
  {ordinal:1,role:'user',content:'Context fixture: first message',observed_at:'2026-02-04T12:00:00.000Z'},
  {ordinal:2,role:'assistant',content:'Context fixture: second message',observed_at:'2026-02-03T12:00:00.000Z'},
  {ordinal:3,role:'assistant',content:'Context fixture: <em>literal</em> '+ 'x'.repeat(128),observed_at:'2026-02-02T12:00:00.000Z'},
  {ordinal:4,role:'user',content:'Context fixture: after acknowledgement',observed_at:'2026-02-01T12:00:00.000Z'},
];
const fixtureProject = 'prj_preview_'+id;
async function appendFixture(rows, linkProject = false) {
  const database = process.env.PCP_TEST_DATABASE_URL;
  assert.ok(/^postgresql:\/\/postgres:[0-9a-f]{64}@pcp-approval-\d+-\d+-db:5432\/pcp_test$/.test(database),
    'Approval context requires the disposable Jenkins database');
  const sql = postgres(database,{max:1,connect_timeout:5});
  try {
    await sql.begin(async tx => {
      await tx`SELECT id FROM sessions WHERE id=${session_id} FOR UPDATE`;
      const lease = await tx`SELECT set_config('pcp.writer_run',run_id,true),
        set_config('pcp.writer_owner',owner_key,true)
        FROM session_writer_locks WHERE session_id=${session_id} AND run_id=${run_id}
          AND owner_key='plugin:fixture' AND expires_at>clock_timestamp() FOR UPDATE`;
      assert.equal(lease.length,1);
      if (linkProject) {
        await tx`INSERT INTO projects(id,canonical_key,display_name,git_remotes_json,owner_user_id)
          VALUES (${fixtureProject},${'local:'+fixtureProject},'Preview project','[]','reviewer')`;
        await tx`INSERT INTO task_projects(task_id,project_id,is_primary)
          VALUES (${task_id},${fixtureProject},true)`;
      }
      for (const row of rows) await tx`INSERT INTO messages
        (id,session_id,ordinal,role,content,observed_at,created_at)
        VALUES (${randomUUID()},${session_id},${row.ordinal},${row.role},${row.content},${row.observed_at},${row.observed_at})`;
    });
  } finally { await sql.end({timeout:3}); }
}
const contextPath = '/approvals/'+id+'/context';
const noTranscript = text => assert.ok(!text.includes('Context fixture:'),'Unexpected message outside the context view');
async function readContext(cookie, status = 200) {
  const response = await fetch(api('approvals/'+id+'/context'), {
    headers:cookie ? {cookie:'__Host-pcp_session='+cookie} : {}, redirect:'error', signal:AbortSignal.timeout(5000),
  });
  assert.equal(response.status,status);
  assert.match(response.headers.get('cache-control') || '',/\bno-store\b/i);
  if (status !== 200) {
    const body = await response.text();
    noTranscript(body);
    assert.ok(!body.includes(session_id) && !body.includes(question.title));
    return;
  }
  return response.json();
}
async function contextLink(scope, approvalId) {
  const link = scope.getByRole('link',{name:'Latest message',exact:true});
  await link.waitFor();
  assert.equal(await link.getAttribute('href'),'/approvals/'+approvalId+'/context');
  assert.equal(await link.getAttribute('target'),'_blank');
  const rel = (await link.getAttribute('rel') || '').split(/\s+/);
  assert.ok(rel.includes('noopener') && rel.includes('noreferrer'));
  return link;
}
async function openContext(phone, link) {
  const [view] = await Promise.all([phone.context().waitForEvent('page',{timeout:15000}),link.tap()]);
  view.setDefaultTimeout(15000);
  await view.bringToFront();
  await view.waitForURL(baseUrl+contextPath);
  await view.getByRole('heading',{name:'Latest message',exact:true}).waitFor();
  assert.equal(await view.evaluate(() => window.opener === null),true);
  assert.equal(await view.getByRole('link',{name:'Back to question'}).getAttribute('href'),'/approvals?id='+id);
  assert.equal(await view.getByRole('link',{name:'Open session'}).getAttribute('href'),'/dashboard?session='+session_id);
  return view;
}
async function verifyContext(view, title, message) {
  const data = await readContext(process.env.PCP_PHONE_SESSION);
  assert.deepEqual(data,{id,title,session_id,message});
  const article = view.getByRole('article',{name:'Latest session message'});
  await article.getByText(message.content,{exact:true}).waitFor();
  await view.getByText(title,{exact:true}).waitFor();
  assert.ok((await article.innerText()).includes('#'+message.ordinal));
  assert.equal(await article.locator('strong').textContent(),message.role);
  assert.equal(await article.locator('time').getAttribute('datetime'),message.observed_at);
  assert.equal(await article.locator('em').count(),0);
  assert.ok(await view.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
}
const browser = await chromium.launch({headless:true});
try {
  const errors = [];
  let backgroundReads = 0;
  async function reviewer(session, csrf, options) {
    const context = await browser.newContext(options);
    const cookie = {url:'https://127.0.0.1:3000/',secure:true,sameSite:'Lax'};
    await context.addCookies([
      {...cookie,name:'__Host-pcp_session',value:session,httpOnly:true},
      {...cookie,name:'__Host-pcp_csrf',value:csrf},
    ]);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.name));
    page.on('request', request => {
      if (!request.isNavigationRequest() && /\/approvals\/[^/]+\/context$/.test(new URL(request.url()).pathname)) backgroundReads++;
    });
    return page;
  }
  const page = await reviewer(process.env.PCP_UI_SESSION,process.env.PCP_UI_CSRF,{viewport:{width:1280,height:850}});
  const phone = await reviewer(process.env.PCP_PHONE_SESSION,process.env.PCP_PHONE_CSRF,
    {viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const button = name => page.getByRole('button',{name,exact:true});
  const approveAll = 'Approve all recommended';
  const click = name => button(name).click();
  async function submit(name, client = page, status = 200) {
    const [response] = await Promise.all([
      client.waitForResponse(r => r.request().method() === 'POST' && r.url() === api('approvals')),
      client.getByRole('button',{name,exact:true}).click(),
    ]);
    assert.equal(response.status(),status,name + ' returned HTTP ' + response.status());
    return response;
  }
  async function readBoard() {
    const result = await page.context().request.get(api('approvals'), {
      headers:{cookie:'__Host-pcp_session=' + process.env.PCP_UI_SESSION}, maxRedirects:0, timeout:5000,
    });
    assert.equal(result.status(),200);
    const body = await result.text();
    noTranscript(body);
    return JSON.parse(body);
  }
  const list = async () => (await readBoard()).items;
  const find = async (id, state, revision) =>
    (await list()).find(row => row.id === id && row.state === state && row.revision === revision);
  await writePreview(1);
  const first = waiter('wait','--file',stateDir+'/request.json','--preview','sql=sample.html');
  const opened=await attempt('initial question',() => find(id,'open',1));
  assert.doesNotMatch(JSON.stringify(opened),/doctype html|unexpected-preview-request/);
  await folderInfo(null,401);
  await folderInfo(process.env.PCP_OTHER_SESSION,404);
  const initialFolder=await folderInfo(process.env.PCP_UI_SESSION,200);
  assert.equal(initialFolder.folder.id,id);
  assert.equal(initialFolder.folder.task_id,task_id);
  assert.equal(initialFolder.folder.project_id,opened.project_id);
  assert.equal(initialFolder.files.length,1);
  assert.deepEqual(initialFolder.files[0].pin,opened.question.options[0].demo);
  // A stale Connections form must not strand a process already waiting for a decision.
  const override = await page.context().request.post(api('connections/authorize'), {
    headers:{cookie:'__Host-pcp_session=' + process.env.PCP_UI_SESSION,'x-pcp-csrf':process.env.PCP_UI_CSRF},
    data:{instance_id:'fixture',session_id,purpose:'upload',native_id},maxRedirects:0,timeout:5000,
  });
  assert.equal(override.status(),409);
  assert.equal((await override.json()).code,'PERMANENT_UPLOAD_BINDING_PROTECTED');
  assert.ok(await find(id,'open',1));
  console.log('Verified a temporary grant cannot overwrite the active Approval writer.');
  await page.goto(baseUrl+'/approvals?id='+id);
  await page.getByRole('heading',{name:question.title,exact:true}).waitFor();
  // A phone reviewer should be able to discover the real wait without a link.
  await phone.goto(baseUrl+'/profile');
  const primary = phone.getByRole('navigation', { name: 'Primary' });
  const shortcuts = primary.getByRole('group', { name: 'Page shortcuts' });
  const approvals = shortcuts.getByRole('link', { name: 'Approvals', exact: true });
  await approvals.waitFor();
  assert.equal(await approvals.getAttribute('href'), '/approvals');
  assert.equal(await primary.getByRole('button', { name: 'Jump to a page' }).getAttribute('aria-expanded'), 'false');
  await approvals.tap();
  await phone.waitForURL('**/approvals');
  const phoneRow = title => phone.locator('aside[aria-label="Questions"] li').filter({hasText:title});
  await contextLink(phoneRow(question.title),id);
  const phoneApprove = phone.getByRole('button',{name:approveAll,exact:true});
  await phone.getByText('1 of 1 eligible',{exact:true}).waitFor();
  assert.ok(await phoneApprove.isEnabled());
  await phone.getByRole('button').filter({hasText:question.title}).tap();
  await phone.getByRole('heading',{name:question.title,exact:true}).waitFor();
  assert.equal(new URL(phone.url()).searchParams.get('id'),id);
  await attempt('single recommendation in the phone detail viewport',() => phoneApprove.evaluate(element => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
  }));
  await phoneApprove.tap();
  const phoneDialog = phone.getByRole('dialog',{name:'Review recommendations',exact:true});
  await phoneDialog.getByText('1 eligible · 0 excluded',{exact:true}).waitFor();
  await phoneDialog.getByRole('button',{name:'Confirm 1 recommendation',exact:true}).waitFor();
  await phoneDialog.getByText('Model confidence 55%',{exact:true}).waitFor();
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal((await find(id,'open',1)).decision,null);
  await phoneDialog.getByRole('button',{name:'Cancel',exact:true}).tap();
  await phoneDialog.waitFor({state:'hidden'});
  assert.equal((await find(id,'open',1)).decision,null);
  console.log('Verified the phone Approvals shortcut opens the pending question from the packaged waiter.');
  await readContext(null,401);
  assert.deepEqual(await readContext(process.env.PCP_PHONE_SESSION),{id,title:question.title,session_id,message:null});
  const selected = await contextLink(phone.getByRole('article',{name:question.title,exact:true}),id);
  const preview = await openContext(phone,selected);
  await preview.getByText('No messages recorded yet.',{exact:true}).waitFor();
  await appendFixture(messages.slice(0,3));
  await readContext(process.env.PCP_OTHER_SESSION,404);
  await preview.getByRole('button',{name:'Refresh latest message'}).tap();
  await verifyContext(preview,question.title,messages[2]);
  await preview.close();
  await phone.bringToFront();
  assert.equal(new URL(phone.url()).searchParams.get('id'),id);
  noTranscript(await phone.locator('main').textContent());
  console.log('Verified private, uncached mobile context, empty state and latest message by ordinal.');
  assert.equal(await button('Submit choice').isDisabled(),true);
  // Simulate a slow connection for exactly the original desktop answer.
  // Keep GETs live, especially the fresh read that follows STALE_REVISION.
  // Intercepting polls instead can strand that read while removing a route.
  let releaseAnswer, markHeld;
  const hold = new Promise(resolve => { releaseAnswer = resolve; });
  const held = new Promise(resolve => { markHeld = resolve; });
  const delayAnswer = async route => {
    const req = route.request();
    if (req.method() === 'POST' && req.postDataJSON().action === 'answer') {
      markHeld(req.postDataJSON());
      await hold;
    }
    await route.continue();
  };
  await page.route(api('approvals'), delayAnswer);
  await page.getByRole('radio',{name:'Bounded SQL'}).check();
  const staleResponse = submit('Submit choice',page,409);
  const original = await Promise.race([held, staleResponse.then(() => { throw Error('Desktop write was not held'); })]);
  assert.equal(original.id,id);
  assert.equal(original.revision,1);
  assert.equal(original.choice_id,'sql');
  assert.equal(await button('Submit choice').isDisabled(),true);
  await phone.getByRole('button',{name:'Ask for clarification',exact:true}).tap();
  await phone.getByRole('textbox',{name:/what should the agent clarify/i}).fill('Which columns are covered?');
  await submit('Send clarification request',phone);
  const followUp = await first;
  assert.equal(followUp.code,0,followUp.output);
  assertWaiting(followUp);
  assert.equal(JSON.parse(followUp.output).text,'Which columns are covered?');
  const revised = {...question,title:'Choose the fallback for title search'};
  await write('revision.json',{id,revision:1,question:revised,response:'Only the visible title is searched.'});
  await writePreview(2);
  const second = waiter('revise','--file',stateDir+'/revision.json','--preview','sql=sample.html');
  await attempt('revised question',() => find(id,'open',2));
  const refreshed = page.waitForResponse(r => r.request().method() === 'GET' && r.url() === api('approvals?id='+id));
  releaseAnswer();
  const stale = await staleResponse;
  assert.equal((await stale.json()).code,'STALE_REVISION');
  const recheck = await refreshed;
  assert.equal(recheck.status(),200);
  const current = (await recheck.json()).items.find(row => row.id === id);
  assert.equal(current?.revision,2,'Automatic stale-answer refresh must load the new revision');
  assert.equal(current.question.title,revised.title);
  assert.equal(current.decision,null);
  await page.getByRole('alert').filter({hasText:'The agent revised this question'}).waitFor();
  await page.getByRole('heading',{name:revised.title,exact:true}).waitFor();
  assert.equal(await button('Submit choice').isDisabled(),true);
  assert.equal(await page.getByRole('radio',{checked:true}).count(),0);
  await page.unroute(api('approvals'), delayAnswer);
  const revisions = client => client.getByRole('combobox',{name:'Revision',exact:true});
  await revisions(page).selectOption('1');
  await page.getByRole('heading',{name:question.title,exact:true}).waitFor();
  await page.getByText('Which columns are covered?',{exact:true}).waitFor();
  await page.getByText('Only the visible title is searched.',{exact:true}).waitFor();
  const demoButton=page.getByRole('button',{name:'Preview demo for Bounded SQL',exact:true});
  const previewDialog=page.getByRole('dialog',{name:'Demo · Bounded SQL',exact:true});
  async function checkSample(rev) {
    await demoButton.click();
    const frame=previewDialog.frameLocator('iframe');
    await frame.getByText('Sample '+rev,{exact:true}).click();
    await frame.getByText('Revision '+rev+' example',{exact:true}).waitFor();
    assert.equal(await frame.locator('script,img,form,input').count(),0);
    assert.equal(await previewDialog.locator('iframe').getAttribute('sandbox'),'');
    await previewDialog.getByRole('button',{name:'Close'}).click();
  }
  await checkSample(1);
  assert.equal(await page.getByRole('radio').count(),0);
  assert.equal(await button('Submit choice').count(),0);
  assert.equal(await page.getByText(/Discussion and history/).count(),0);
  await revisions(page).selectOption('2');
  await checkSample(2);
  assert.equal(await page.getByRole('radio',{checked:true}).count(),0);
  console.log('Verified a delayed original answer was rejected and the automatic read showed the unselected replacement revision.');
  assert.equal((await find(id,'open',2)).decision,null);
  await phone.getByRole('button',{name:'Refresh approvals'}).click();
  await phone.getByRole('heading',{name:revised.title,exact:true}).waitFor();
  await phone.getByRole('radio',{name:'Full text'}).check();
  await submit('Submit choice',phone);
  const result = await second;
  assert.equal(result.code,0,result.output);
  assertWaiting(result);
  const event = JSON.parse(result.output);
  assert.equal(event.event,'decision');
  assert.equal(event.choice_id,'index');
  assert.equal(event.revision,2);
  const completed = await find(id,'consumed',2);
  assert.equal(completed.decision.id,event.decision_id);
  assert.equal(completed.history.filter(h => h.action === 'ack').length,1);
  const replay = await waiter('wait','--id',id);
  assert.equal(replay.code,2);
  assert.equal(JSON.parse(replay.output).event,'reconcile');
  await page.getByRole('button',{name:'Refresh approvals'}).click();
  await page.getByText('No open questions.',{exact:true}).waitFor();
  await phone.getByText('No open questions.',{exact:true}).waitFor();
  await click('Approval history');
  await page.getByText('Decision · Full text',{exact:true}).waitFor();
  await revisions(page).selectOption('1');
  assert.equal(await page.getByText('Decision · Full text',{exact:true}).count(),0);
  await page.getByText('Branch from revision 1',{exact:true}).click();
  const branchNote = await page.getByLabel('Branch request',{exact:true}).inputValue();
  assert.ok(branchNote.includes('source_id='+id) && branchNote.includes('source_revision=1'));
  assert.equal((await find(id,'consumed',2)).decision.id,event.decision_id);
  await click('Back to inbox');
  await page.getByText('No open questions.',{exact:true}).waitFor();
  console.log('Independent phone and desktop sessions passed clarification, stale rejection, revised choice, claim, acknowledgment and replay.');
  await plugin('lifecycle',{native_id,run_id,action:'heartbeat'});
  await appendFixture(messages.slice(3),true);
  await phone.goto(baseUrl+'/approvals');
  await phone.getByRole('button',{name:'Approval history',exact:true}).tap();
  const historyLink = await contextLink(phoneRow(revised.title),id);
  const historyView = await openContext(phone,historyLink);
  await verifyContext(historyView,revised.title,messages[3]);
  await historyView.close();
  await phone.bringToFront();
  assert.ok(await find(id,'consumed',2));
  await phoneRow(revised.title).getByRole('button',{name:/Choose the fallback for title search/}).tap();
  await phone.getByRole('heading',{name:revised.title,exact:true}).waitFor();
  const folderLink=phone.getByRole('link',{name:'Approval folder',exact:true});
  assert.equal(await folderLink.getAttribute('href'),folderPath);
  const [folderPage]=await Promise.all([phone.context().waitForEvent('page',{timeout:15000}),folderLink.tap()]);
  folderPage.setDefaultTimeout(15000);
  await folderPage.waitForURL(baseUrl+folderPath);
  await folderPage.getByRole('heading',{name:'approval/'+id+'/',exact:true}).waitFor();
  assert.equal(await folderPage.getByRole('link',{name:'Open approval'}).getAttribute('href'),'/approvals?id='+id);
  const info=await folderInfo(process.env.PCP_PHONE_SESSION,200);
  assert.equal(info.files.length,2);
  assert.deepEqual(info.files[1],initialFolder.files[0]);
  assert.equal(info.folder.project_id,null);
  assert.deepEqual(info.folder.pin_project,{id:fixtureProject,name:'Preview project'});
  const linkProject = folderPage.getByRole('button',{name:'Link to project',exact:true});
  await linkProject.tap();
  await folderPage.getByText(fixtureProject,{exact:true}).waitFor();
  await folderPage.getByRole('button',{name:'Cancel',exact:true}).press('Escape');
  assert.equal(await linkProject.getAttribute('aria-expanded'),'false');
  assert.equal((await folderInfo(process.env.PCP_UI_SESSION,200)).folder.project_id,null);
  await linkProject.tap();
  const [linked] = await Promise.all([
    folderPage.waitForResponse(r => r.request().method()==='POST' && r.url()===folderApi),
    folderPage.getByRole('button',{name:'Confirm link',exact:true}).tap(),
  ]);
  assert.equal(linked.status(),200);
  const projectLink = folderPage.getByRole('link',{name:'Open project',exact:true});
  assert.equal(await projectLink.getAttribute('href'),'/projects/'+fixtureProject);
  assert.equal(await folderPage.getByRole('link',{name:'Preview project / approval'}).getAttribute('href'),
    '/artifacts?approval_folder=all&project_id='+fixtureProject);
  const pinned=await folderInfo(process.env.PCP_UI_SESSION,200);
  assert.equal(pinned.folder.project_id,fixtureProject);
  assert.equal(pinned.folder.pin_project,undefined);
  assert.deepEqual(pinned.files,info.files);
  await folderInfo(process.env.PCP_OTHER_SESSION,404);
  assert.equal((await find(id,'consumed',2)).decision.id,event.decision_id);
  console.log('Verified confirmation of a task-only folder on a phone, with both pages and the original decision intact.');
  for(const [i,rev] of [2,1].entries()) {
    const file=info.files[i];
    assert.equal(file.name,'revision-'+rev+'-sql.html');
    assert.equal(file.pin.sha256,createHash('sha256').update(previewHtml(rev)).digest('hex'));
    const href=await folderPage.getByRole('link',{name:'Preview '+file.name,exact:true}).getAttribute('href');
    const expected='/artifacts?task_id='+task_id+'&file_id='+file.pin.asset_id+'&version=1&sha256='+file.pin.sha256+'&approval_id='+id;
    assert.equal(href,expected);
  }
  assert.ok(await folderPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await folderPage.getByRole('link',{name:'Preview revision-1-sql.html'}).tap();
  await folderPage.frameLocator('iframe[title="Isolated HTML preview"]').getByText('Sample 1',{exact:true}).waitFor();
  await folderPage.close();
  await phone.bringToFront();
  console.log('Verified packaged HTML uploads, old and new sandboxed previews, private folder and phone links.');
  console.log('Verified the consumed question opens fresh session context from phone history.');
  const create = async (title,impact='normal',capabilities=['decision.wait.v1'],recommended_id='sql',
    options=question.options) => (await plugin('approvals',{
    native_id,run_id,session_id,task_id,action:'create',id:randomUUID(),expires_at,
    capabilities,question:{...question,title,impact,recommended_id,options},
  })).item.id;
  await plugin('lifecycle',{native_id,run_id,action:'heartbeat'});
  const scored = (sql,index) => [{...question.options[0],confidence:sql},{...question.options[1],confidence:index}];
  const normal = await create('Batch queue scope','normal',undefined,'sql',scored(0.95,0.05));
  const another = await create('Batch ranking','normal',undefined,'index',scored(0.5,0.5));
  const sensitive = await create('Batch access','security');
  const missing = await create('Batch manual choice','normal',undefined,null);
  const outside = await create('Individual selection','normal',undefined,'sql',scored(0.75,0.25));
  await page.goto(baseUrl+'/approvals');
  await page.getByText('3 of 5 eligible',{exact:true}).waitFor();
  const queue = page.locator('aside[aria-label="Questions"] li');
  assert.match(await queue.first().innerText(),/Batch ranking/);
  assert.match(await queue.last().innerText(),/Batch queue scope/);
  await queue.first().getByText('Uncertainty 1.00',{exact:true}).waitFor();
  await page.getByRole('heading',{name:'Batch ranking',exact:true}).waitFor();
  assert.equal(await page.getByText('Model confidence 50%',{exact:true}).count(),2);
  assert.equal(await page.locator('main input[type="search"]').count(),0);
  const filter = page.getByRole('combobox',{name:'Question type'});
  await filter.selectOption('restricted');
  await page.getByText('0 of 1 eligible',{exact:true}).waitFor();
  assert.ok(await button(approveAll).isDisabled());
  await filter.selectOption('all');
  await page.getByText('3 of 5 eligible',{exact:true}).waitFor();

  // Without an agent polling, a saved answer remains 'answered'. The phone
  // should already be on the next open question and stay there on refresh.
  await phone.goto(baseUrl+'/approvals?id='+outside);
  await phone.getByRole('radio',{name:'Bounded SQL'}).check();
  await submit('Submit choice',phone);
  await phone.getByRole('heading',{name:'Batch queue scope',exact:true}).waitFor();
  await phone.waitForURL(url => url.pathname === '/approvals' && url.searchParams.get('id') === normal);
  assert.equal(await phone.getByRole('radio',{checked:true}).count(),0);
  const single = await find(outside,'answered',1);
  assert.equal(single.decision.choice_id,'sql');
  await phone.getByRole('button',{name:'Refresh approvals'}).tap();
  await phone.getByRole('button',{name:'Approval history'}).tap();
  const latest = phone.locator('aside[aria-label="Questions"] li').first();
  await latest.getByText('Individual selection',{exact:true}).waitFor();
  assert.equal(await latest.locator('time').getAttribute('datetime'),single.decision.at);
  await phone.goto(baseUrl+'/approvals?id='+outside);
  await phone.getByText('Decision · Bounded SQL',{exact:true}).waitFor();
  console.log('Verified immediate advance before agent pickup, newest decision first and direct history links.');
  await click('Refresh approvals');
  await page.getByText('2 of 4 eligible',{exact:true}).waitFor();
  const review = await submit(approveAll);
  const reviewText = await review.text();
  noTranscript(reviewText);
  const offered = JSON.parse(reviewText);
  assert.deepEqual(offered.eligible.map(item => item.id),[another,normal]);
  assert.deepEqual(new Set(offered.skipped.map(item => item.id)),new Set([sensitive,missing]));
  const dialog = page.getByRole('dialog');
  await dialog.getByText('2 eligible · 2 excluded',{exact:true}).waitFor();
  await dialog.locator('ol li').first().getByText('Model confidence 50%',{exact:true}).waitFor();
  await dialog.locator('ol li').last().getByText('Model confidence 95%',{exact:true}).waitFor();
  await dialog.getByText(/All questions · 4 in this review/).waitFor();
  await dialog.getByText(/Individual review required/).waitFor();
  await dialog.getByText(/No recommendation/).waitFor();
  assert.equal(await dialog.getByText('Individual selection').count(),0);
  await contextLink(dialog.locator('li').filter({hasText:normal}),normal);
  await contextLink(dialog.locator('li').filter({hasText:sensitive}),sensitive);
  noTranscript(await dialog.textContent());
  const late = await create('Batch queue Later request');
  const confirmed = await submit('Confirm 2 recommendations');
  const submitted = confirmed.request().postDataJSON();
  assert.equal(submitted.preview_id,offered.preview_id);
  assert.deepEqual(submitted.items,offered.eligible);
  await page.getByText('Accepted (2)',{exact:true}).waitFor();
  await contextLink(dialog.locator('li').filter({hasText:normal}),normal);
  noTranscript(await dialog.textContent());
  await click('Done');
  assert.equal((await find(normal,'answered',1)).decision.choice_id,'sql');
  assert.equal((await find(another,'answered',1)).decision.choice_id,'index');
  assert.ok(await find(missing,'open',1));
  assert.ok(await find(outside,'answered',1));
  assert.ok(await find(sensitive,'open',1));
  assert.ok(await find(late,'open',1));
  await phone.goto(baseUrl+'/approvals?id='+sensitive);
  await phone.getByRole('button',{name:'Decide locally',exact:true}).tap();
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await submit('Confirm local decision',phone);
  await attempt('local decision',() => find(sensitive,'local',1));
  // Exercise the same immutable demo links in terminal history. Only the
  // owner's browser may save files. The writer receives references alone.
  const filePath = api('artifacts/tasks/'+task_id);
  const ownerHeaders = {cookie:'__Host-pcp_session='+process.env.PCP_UI_SESSION,
    'x-pcp-csrf':process.env.PCP_UI_CSRF,'content-type':'application/json'};
  async function saveDemo(name, content) {
    const response = await fetch(filePath,{method:'POST',headers:ownerHeaders,redirect:'error',
      body:JSON.stringify({name,content})});
    assert.equal(response.status,200);
    const {file} = await response.json();
    return {asset_id:file.id,version:file.version,sha256:file.sha256};
  }
  const sample = await saveDemo('sample.json',JSON.stringify({
    format:'contextshare.ui-demo.v1',sample:true,title:'Synthetic files',
    views:[{label:'Sources',layout:'table',columns:['File','Scope','Status'],
      rows:[{title:'Example source',subtitle:'Synthetic entry',group:'Task',status:'Checked',
        tone:'success',details:[{label:'Where',value:'Example only'}]}]}],
  }));
  const html = await saveDemo('layout.html',
    '<style>summary{color:#175}</style><details><summary>Explore example</summary>Example details</details>' +
    '<meta http-equiv="refresh" content="0;url=/unexpected-preview-request">' +
    '<img src="/unexpected-preview-request"><a href="/unexpected-preview-request">Text</a>' +
    '<script>throw Error("Untrusted script")</script><form><input type="password"></form>');
  const previews = [
    {...question.options[0],demo:sample},{...question.options[1],demo:html},
  ];
  const unsupported = await create('Client has no waiter','normal',[],'sql',previews);
  const branchId = await create('Previous designs','normal',['decision.wait.v1','decision.clarify.v1'],'sql',previews);
  const edit = await fetch(filePath+'/'+sample.asset_id,{method:'PATCH',headers:ownerHeaders,redirect:'error',
    body:JSON.stringify({version:1,content:'{}'})});
  assert.equal(edit.status,200);
  const isolatedReads = [];
  phone.on('request', request => {
    if (request.url().includes('/unexpected-preview-request')) isolatedReads.push('unexpected');
  });
  await phone.goto(baseUrl+'/approvals?id='+unsupported);
  await phone.getByText(/cannot wait for remote decisions/).waitFor();
  assert.equal(await phone.getByRole('button',{name:'Submit choice'}).count(),0);
  await phone.getByText('Example source',{exact:true}).waitFor({state:'attached'});
  await phone.getByRole('button',{name:'Preview demo for Full text'}).tap();
  const isolated = phone.getByRole('dialog',{name:'Demo · Full text'});
  const frame = isolated.frameLocator('iframe');
  await frame.getByText('Explore example').tap();
  await frame.getByText('Example details').waitFor();
  assert.equal(await frame.locator('script,form,a,img,input,meta[http-equiv=refresh]').count(),0);
  assert.equal(await isolated.locator('iframe').getAttribute('sandbox'),'');
  assert.equal(await isolated.locator('iframe').evaluate(el => el.contentDocument === null),true);
  await isolated.getByRole('button',{name:'Close'}).tap();
  assert.deepEqual(isolatedReads,[]);
  const artifact = await phone.getByRole('link',{name:'Open Bounded SQL in Artifacts, version 1'}).getAttribute('href');
  assert.ok(artifact.startsWith('/artifacts?task_id='+task_id+'&file_id='+sample.asset_id+'&version=1&sha256='+sample.sha256));
  await phone.goto(baseUrl+artifact);
  const demo = phone.getByRole('region',{name:'Interactive demo'});
  await demo.getByText('Example source',{exact:true}).tap();
  await demo.getByText('Example only').waitFor();
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1));
  await phone.getByRole('button',{name:'Source',exact:true}).tap();
  await phone.getByLabel('File source').filter({hasText:'contextshare.ui-demo.v1'}).waitFor();
  assert.equal((await find(unsupported,'local',1)).decision,null);
  console.log('Verified isolated HTML and the pinned JSON page from Approval history on a phone.');
  await plugin('lifecycle',{native_id,run_id,action:'heartbeat'});
  const branchWait = {native_id,run_id,task_id,session_id,id:branchId};
  await phone.goto(baseUrl+'/approvals?id='+branchId);
  await phone.getByRole('button',{name:'Ask for clarification',exact:true}).tap();
  await phone.getByRole('textbox',{name:/what should the agent clarify/i}).fill('Try a text version.');
  await submit('Send clarification request',phone);
  await plugin('approvals',{...branchWait,revision:1,action:'revise',question,response:'Text only.'});
  await phone.reload();
  await phone.getByRole('heading',{name:question.title,exact:true}).waitFor();
  assert.equal(await phone.getByRole('button',{name:'Preview demo for Bounded SQL'}).count(),0);
  await revisions(phone).selectOption('1');
  await phone.getByRole('heading',{name:'Previous designs',exact:true}).waitFor();
  await phone.getByText('Example source',{exact:true}).waitFor({state:'attached'});
  assert.equal(await phone.getByRole('link',{name:'Open Bounded SQL in Artifacts, version 1'}).getAttribute('href'),artifact.replace(unsupported,branchId));
  await phone.getByRole('button',{name:'Preview demo for Full text'}).tap();
  await frame.getByText('Explore example').tap();
  await frame.getByText('Example details').waitFor();
  await isolated.getByRole('button',{name:'Close'}).tap();
  assert.equal(await phone.getByRole('radio').count(),0);
  await phone.getByRole('button',{name:'Branch from revision 1',exact:true}).tap();
  await phone.getByRole('textbox',{name:/what should the agent change from revision 1/i}).fill('Use the first design.');
  const requested = (await (await submit('Request branch',phone)).json()).item;
  assert.equal(requested.revision,2);
  assert.equal(requested.clarification_source.question.title,'Previous designs');
  assert.deepEqual(requested.clarification_source.question.options,previews);
  const branched = (await plugin('approvals',{...branchWait,revision:2,action:'revise',
    question:{...question,title:'Updated design',options:previews},response:'Kept both previews.'})).item;
  assert.equal(branched.revision,3);
  assert.equal(branched.revision_label,'1.1');
  await phone.reload();
  await phone.getByRole('heading',{name:'Updated design',exact:true}).waitFor();
  assert.equal(await revisions(phone).locator('option:checked').textContent(),'Revision 1.1');
  await phone.getByText('Use the first design.',{exact:true}).waitFor();
  await phone.getByText('Kept both previews.',{exact:true}).waitFor();
  assert.equal(await phone.getByText('Text only.',{exact:true}).count(),0);
  assert.equal(await phone.getByRole('radio',{checked:true}).count(),0);
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await plugin('approvals',{...branchWait,revision:3,action:'cancel'});
  console.log('Verified revision-specific cards, original demos, questions and replies, and a fresh branch.');
  console.log('Bulk preview, later arrivals, security exclusion, mobile fallback and unsupported-client checks passed.');

  // Use a unique winner at the exact boundary, then revise with a stronger
  // winner that differs from the recommendation. History keeps the policy used.
  await plugin('lifecycle',{native_id,run_id,action:'heartbeat'});
  const previous = (await readBoard()).auto_approval;
  assert.deepEqual(previous,{enabled:false,threshold:0.5,version:0});
  const settings = client => client.locator('summary').filter({hasText:'Auto-approval'});
  const toggle = client => client.getByRole('switch',{name:'Auto-approve across all sessions'});
  const threshold = client => client.getByRole('spinbutton',{name:'Uncertainty below'});
  let policyId;
  try {
    await page.goto(baseUrl+'/approvals');
    await settings(page).click();
    await toggle(page).check();
    await threshold(page).fill('0.5');
    const saved = await submit('Save');
    assert.deepEqual(saved.request().postDataJSON(),{action:'set_auto_approval',...previous,enabled:true});
    assert.deepEqual((await saved.json()).auto_approval,{enabled:true,threshold:0.5,version:1});
    policyId = await create('Policy boundary','normal',['decision.wait.v1','decision.clarify.v1'],'sql',
      [...scored(0.5,0.3),{...question.options[0],id:'cache',label:'Cached results',confidence:0.2}]);
    assert.ok(await find(policyId,'open',1));
    await phone.goto(baseUrl+'/approvals?id='+policyId);
    await settings(phone).tap();
    assert.ok(await toggle(phone).isChecked());
    assert.equal(await threshold(phone).inputValue(),'0.5');
    await phone.getByRole('button',{name:'Ask for clarification',exact:true}).tap();
    await phone.getByRole('textbox',{name:/what should the agent clarify/i}).fill('Recheck the ranking.');
    await submit('Send clarification request',phone);
    const bound = {native_id,run_id,session_id,task_id,id:policyId};
    const {item} = await plugin('approvals',{...bound,action:'revise',revision:1,
      question:{...question,title:'Automatic choice',options:scored(0.25,0.75)},response:'Rechecked the ranking.'});
    assert.equal(item.decision.choice_id,'index');
    assert.equal(item.decision.source,'auto_approval');
    for (const action of ['consume','ack']) await plugin('approvals',{...bound,action,revision:2,decision_id:item.decision.id});
  } finally {
    const {version} = (await readBoard()).auto_approval;
    if (version !== previous.version) {
      const restored = await fetch(api('approvals'),{method:'POST',headers:ownerHeaders,redirect:'error',
        signal:AbortSignal.timeout(5000),body:JSON.stringify({action:'set_auto_approval',...previous,version})});
      assert.equal(restored.status,200);
      assert.deepEqual((await readBoard()).auto_approval,{...previous,version:version+1});
    }
  }
  await page.goto(baseUrl+'/approvals?id='+policyId);
  await queue.filter({hasText:'Automatic choice'}).getByText('Auto-approved',{exact:true}).waitFor();
  const automatic = page.getByText('Auto-approved · Option uncertainty 0.25 below 0.5 · Confidence 0.75 · Policy v1',{exact:true});
  await automatic.waitFor();
  await page.getByText('Decision · Full text',{exact:true}).waitFor();
  await revisions(page).selectOption('1');
  await page.getByRole('heading',{name:'Policy boundary',exact:true}).waitFor();
  assert.equal(await automatic.count(),0);
  await revisions(page).selectOption('2');
  await automatic.waitFor();
  console.log('Verified account auto-approval, strict boundary, highest confidence and revision-specific history.');

  // At the exact confirmation boundary withdraw the session from the
  // second signed-in client. Do not mock the archive or decision response.
  await plugin('lifecycle',{native_id,run_id,action:'heartbeat'});
  await page.goto(baseUrl+'/approvals');
  await page.getByText('1 of 2 eligible',{exact:true}).waitFor();
  await submit(approveAll);
  await page.getByText('1 eligible · 1 excluded',{exact:true}).waitFor();
  let archived = false;
  const sessionRequest = {
    headers:{cookie:'__Host-pcp_session='+process.env.PCP_PHONE_SESSION,'x-pcp-csrf':process.env.PCP_PHONE_CSRF},
    maxRedirects:0,timeout:5000,
  };
  await page.route(api('approvals'),async route => {
    if (route.request().method() === 'POST' && route.request().postDataJSON()?.action === 'confirm') {
      const response = await phone.context().request.post(api('sessions/'+session_id+'/archive'),sessionRequest);
      archived = response.status() === 200;
    }
    await route.continue();
  });
  try {
    const confirmation = await submit('Confirm 1 recommendation');
    assert.ok(archived);
    const batch = await confirmation.json();
    assert.deepEqual(batch.accepted,[]);
    assert.deepEqual(batch.skipped.map(item => item.id),[late]);
    await page.getByText('Accepted (0)',{exact:true}).waitFor();
    await page.getByText('Skipped (1)',{exact:true}).waitFor();
    assert.equal(await page.getByText(late,{exact:false}).count(),0);
    assert.equal(await page.getByText('Later request',{exact:false}).count(),0);
    assert.equal(await dialog.getByRole('link',{name:'Latest message'}).count(),0);
    assert.equal((await list()).length,0);
    await readContext(process.env.PCP_PHONE_SESSION,404);
    await folderInfo(process.env.PCP_PHONE_SESSION,404);
    assert.equal(backgroundReads,0,'The board must not prefetch private messages');
    await phone.goto(baseUrl+contextPath);
    await phone.getByRole('alert').filter({hasText:'This message is unavailable.'}).waitFor();
    assert.equal(await phone.getByRole('link',{name:'Open session'}).count(),0);
    noTranscript(await phone.locator('main').textContent());
  } finally {
    if (archived) {
      const restored = await phone.context().request.patch(api('sessions/'+session_id),
        {...sessionRequest,data:{archived:false}});
      assert.equal(restored.status(),200);
    }
  }
  assert.equal((await find(late,'cancelled',1)).decision,null);
  assert.deepEqual(errors,[]);
  console.log('Revoked visibility before bulk confirmation hid withdrawn titles and IDs and applied no decisions.');
} finally {
  for (const child of running) child.kill();
  await browser.close();
  await plugin('lifecycle',{native_id,run_id,action:'end'});
}
