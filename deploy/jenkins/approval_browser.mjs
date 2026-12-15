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
  const context = await browser.newContext({viewport:{width:1280,height:850}});
  await context.addCookies([
    {url:'https://127.0.0.1:3000/',name:'__Host-pcp_session',value:process.env.PCP_UI_SESSION,secure:true,httpOnly:true,sameSite:'Lax'},
    {url:'https://127.0.0.1:3000/',name:'__Host-pcp_csrf',value:process.env.PCP_UI_CSRF,secure:true,sameSite:'Lax'},
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  const button = name => page.getByRole('button',{name,exact:true});
  const click = name => button(name).click();
  async function submit(name) {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && r.url() === api('approvals')),
      click(name),
    ]);
    assert.equal(response.status(),200,name + ' failed with HTTP ' + response.status());
  }
  async function list() {
    const result = await context.request.get(api('approvals'), {
      headers:{cookie:'__Host-pcp_session=' + process.env.PCP_UI_SESSION}, maxRedirects:0, timeout:5000,
    });
    assert.equal(result.status(),200);
    return (await result.json()).items;
  }
  const find = async (id, state, revision) =>
    (await list()).find(row => row.id === id && row.state === state && row.revision === revision);
  const first = waiter('wait','--file',stateDir+'/request.json');
  await attempt('initial question',() => find(id,'open',1));
  await page.goto(baseUrl+'/approvals?id='+id);
  await page.getByRole('heading',{name:question.title,exact:true}).waitFor();
  assert.equal(await button('Submit choice').isDisabled(),true);
  await click('Ask for clarification');
  await page.getByRole('textbox',{name:/what should the agent clarify/i}).fill('Which columns are covered?');
  await submit('Send clarification request');
  const followUp = await first;
  assert.equal(followUp.code,0,followUp.output);
  assert.equal(JSON.parse(followUp.output).text,'Which columns are covered?');
  const revised = {...question,title:'Choose the fallback for title search'};
  await write('revision.json',{id,revision:1,question:revised,response:'Only the visible title is searched.'});
  const second = waiter('revise','--file',stateDir+'/revision.json');
  await attempt('revised question',() => find(id,'open',2));
  await page.reload();
  await page.getByRole('heading',{name:revised.title,exact:true}).waitFor();
  await page.getByRole('radio',{name:'Full text'}).check();
  await submit('Submit choice');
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
  console.log('Clarification, revised choice, claim, acknowledgment and replay passed.');
  const create = async (title,impact='normal') => (await plugin('approvals',{
    native_id,run_id,session_id,task_id,action:'create',id:randomUUID(),expires_at,
    capabilities:['decision.wait.v1'],question:{...question,title,impact},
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
  await page.setViewportSize({width:390,height:844});
  await page.goto(baseUrl+'/approvals?id='+sensitive);
  await button('Decide locally').waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await click('Decide locally');
  await submit('Confirm local decision');
  await attempt('local decision',() => find(sensitive,'local',1));
  assert.deepEqual(errors,[]);
  console.log('Desktop bulk preview, later arrivals, security exclusion and mobile fallback passed.');
} finally {
  for (const child of running) child.kill();
  await browser.close();
  await plugin('lifecycle',{native_id,run_id,action:'end'});
}
