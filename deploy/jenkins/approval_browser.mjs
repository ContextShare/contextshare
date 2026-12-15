import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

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
    stdio:['ignore','pipe','inherit'],timeout:65000,
  });
  running.add(child);
  let output='';
  child.stdout.on('data', chunk => { output += chunk; });
  return new Promise(resolve => child.once('close', code => {
    running.delete(child);
    resolve({code, output});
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
const browser = await chromium.launch({headless:true});
try {
  const errors = [];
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
    return page;
  }
  const page = await reviewer(process.env.PCP_UI_SESSION,process.env.PCP_UI_CSRF,{viewport:{width:1280,height:850}});
  const phone = await reviewer(process.env.PCP_PHONE_SESSION,process.env.PCP_PHONE_CSRF,
    {viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const button = name => page.getByRole('button',{name,exact:true});
  const click = name => button(name).click();
  async function submit(name, client = page, status = 200) {
    const [response] = await Promise.all([
      client.waitForResponse(r => r.request().method() === 'POST' && r.url() === api('approvals')),
      client.getByRole('button',{name,exact:true}).click(),
    ]);
    assert.equal(response.status(),status,name + ' returned HTTP ' + response.status());
    return response;
  }
  async function list() {
    const result = await page.context().request.get(api('approvals'), {
      headers:{cookie:'__Host-pcp_session=' + process.env.PCP_UI_SESSION}, maxRedirects:0, timeout:5000,
    });
    assert.equal(result.status(),200);
    return (await result.json()).items;
  }
  const find = async (id, state, revision) =>
    (await list()).find(row => row.id === id && row.state === state && row.revision === revision);
  const first = waiter('wait','--file',stateDir+'/request.json');
  await attempt('initial question',() => find(id,'open',1));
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
  const shortcut = phone.getByRole('navigation',{name:'Primary'}).getByRole('link',{name:'Approvals',exact:true});
  await shortcut.tap();
  await phone.waitForURL('**/approvals');
  await phone.getByRole('button').filter({hasText:question.title}).tap();
  await phone.getByRole('heading',{name:question.title,exact:true}).waitFor();
  assert.equal(new URL(phone.url()).searchParams.get('id'),id);
  console.log('Verified the first phone navbar link opens the pending question from the packaged waiter.');
  assert.equal(await button('Submit choice').isDisabled(),true);
  // Keep a real revision-one form on the desktop while the phone clarifies.
  // Delay only background reads. Every write and response uses the real server.
  let resumeReads;
  const waiting = new Promise(resolve => { resumeReads = resolve; });
  await page.route(api('approvals'),async route => {
    if (route.request().method() === 'GET') await waiting;
    await route.continue();
  });
  await page.getByRole('radio',{name:'Bounded SQL'}).check();
  await phone.getByRole('button',{name:'Ask for clarification',exact:true}).tap();
  await phone.getByRole('textbox',{name:/what should the agent clarify/i}).fill('Which columns are covered?');
  await submit('Send clarification request',phone);
  const followUp = await first;
  assert.equal(followUp.code,0,followUp.output);
  assert.equal(JSON.parse(followUp.output).text,'Which columns are covered?');
  const revised = {...question,title:'Choose the fallback for title search'};
  await write('revision.json',{id,revision:1,question:revised,response:'Only the visible title is searched.'});
  const second = waiter('revise','--file',stateDir+'/revision.json');
  await attempt('revised question',() => find(id,'open',2));
  const stale = await submit('Submit choice',page,409);
  resumeReads();
  await page.unroute(api('approvals'));
  assert.equal((await stale.json()).code,'STALE_REVISION');
  await page.getByRole('alert').filter({hasText:'The agent revised this question'}).waitFor();
  await page.getByRole('heading',{name:revised.title,exact:true}).waitFor();
  assert.equal(await button('Submit choice').isDisabled(),true);
  assert.equal((await find(id,'open',2)).decision,null);
  await phone.getByRole('button',{name:'Refresh approvals'}).click();
  await phone.getByRole('heading',{name:revised.title,exact:true}).waitFor();
  await phone.getByRole('radio',{name:'Full text'}).check();
  await submit('Submit choice',phone);
  const result = await second;
  assert.equal(result.code,0,result.output);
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
  await page.getByText('Decision · Full text',{exact:true}).waitFor();
  console.log('Independent phone and desktop sessions passed clarification, stale rejection, revised choice, claim, acknowledgment and replay.');
  const create = async (title,impact='normal',capabilities=['decision.wait.v1']) => (await plugin('approvals',{
    native_id,run_id,session_id,task_id,action:'create',id:randomUUID(),expires_at,
    capabilities,question:{...question,title,impact},
  })).item.id;
  const normal = await create('Select the scope');
  const sensitive = await create('Review access','security');
  await page.goto(baseUrl+'/approvals');
  await submit('Review defaults');
  await page.getByText('1 eligible · 1 excluded',{exact:true}).waitFor();
  const late = await create('Later request');
  await submit('Confirm 1 default');
  await page.getByText('Accepted (1)',{exact:true}).waitFor();
  await click('Done');
  assert.equal((await find(normal,'answered',1)).decision.choice_id,'sql');
  assert.ok(await find(sensitive,'open',1));
  assert.ok(await find(late,'open',1));
  await phone.goto(baseUrl+'/approvals?id='+sensitive);
  await phone.getByRole('button',{name:'Decide locally',exact:true}).tap();
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await submit('Confirm local decision',phone);
  await attempt('local decision',() => find(sensitive,'local',1));
  const unsupported = await create('Client has no waiter','normal',[]);
  await phone.goto(baseUrl+'/approvals?id='+unsupported);
  await phone.getByText(/cannot wait for remote decisions/).waitFor();
  assert.equal(await phone.getByRole('button',{name:'Submit choice'}).count(),0);
  assert.equal((await find(unsupported,'local',1)).decision,null);
  console.log('Bulk preview, later arrivals, security exclusion, mobile fallback and unsupported-client checks passed.');

  // At the exact confirmation boundary withdraw the session from the
  // second signed-in client. Do not mock the archive or decision response.
  await page.goto(baseUrl+'/approvals');
  await submit('Review defaults');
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
    const confirmation = await submit('Confirm 1 default');
    assert.ok(archived);
    const batch = await confirmation.json();
    assert.deepEqual(batch.accepted,[]);
    assert.deepEqual(batch.skipped.map(item => item.id),[late]);
    await page.getByText('Accepted (0)',{exact:true}).waitFor();
    await page.getByText('Skipped (1)',{exact:true}).waitFor();
    assert.equal(await page.getByText(late,{exact:false}).count(),0);
    assert.equal(await page.getByText('Later request',{exact:false}).count(),0);
    assert.equal((await list()).length,0);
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
