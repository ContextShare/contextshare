import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import postgres from 'postgres';

const host = 'http://127.0.0.1:3000';
const endpoint = host+'/api/v1/stats/context-usage';
const { PCP_TEST_DATABASE_URL:database, PCP_UI_BASE, GIT_COMMIT, PCP_OTHER_SESSION } = process.env;
const owner = 'ctx_'+randomUUID(), task = 'tsk_'+owner, empty = task+'_empty';
const [home,steady,unknown] = Array.from({length:3},()=> 'ses_'+randomUUID());
const session = randomBytes(32).toString('hex'), csrf = randomBytes(32).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const errors = [];
let phase = 'isolated runtime';
const role = (parent,kind,name) => parent.getByRole(kind,{name,exact:true});
const region = (parent,name) => role(parent,'region',name);
const button = (parent,name) => role(parent,'button',name);
const exact = (parent,label) => parent.getByText(label,{exact:true});

async function seed(sql) {
  await sql.begin(async tx => {
    await tx`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES (${owner},'https://id.test',${owner},'Usage reviewer')`;
    await tx`INSERT INTO web_sessions(id_hash,user_id,csrf_hash,expires_at)
      VALUES (${hash(session)},${owner},${hash(csrf)},now()+interval '20 minutes')`;
    await tx`INSERT INTO tasks(id,title,owner_user_id) VALUES
      (${task},'Measured task',${owner}),(${empty},'Unmeasured task',${owner})`;
    await tx`INSERT INTO sessions(id,title,task_id,owner_user_id,class) VALUES
      (${home},'Context reader',${task},${owner},'trusted'),
      (${steady},'Local reader',${task},${owner},'trusted'),
      (${unknown},'No evidence',${empty},${owner},'trusted')`;
    async function event(id,kind,level,bytes,other_task_bytes,other_session_bytes,tasks,sessions,days) {
      const json = tx.json({v:1,task_id:task,kind,level,bytes,other_task_bytes,other_session_bytes,
        other_tasks:tasks.map(x=>'omit-task-'+x),other_sessions:sessions.map(x=>'omit-session-'+x)});
      await tx`INSERT INTO events(id,session_id,action,actor,details_json,created_at)
        VALUES (${'evt_'+randomUUID()},${id},'context.usage',${'user:'+owner},${json},now()-${days}::int*interval '1 day')`;
    }
    await event(home,'L1','L1',10000,0,0,[],[],1);
    await event(home,'list','L2',20000,10000,0,[1,2],[],1);
    await event(home,'list','L3',30000,20000,0,[2,3,4,5],[],1);
    await event(home,'history','direct',340000,270000,320000,[1],[1,2],1);
    await event(steady,'L1','L1',100000,0,0,[],[],14);
  });
}

async function read(query,cookie=session,status=200) {
  const response = await fetch(endpoint+query,{redirect:'error',signal:AbortSignal.timeout(10000),
    headers:cookie ? {cookie:'__Host-pcp_session='+cookie} : {}});
  assert.equal(response.status,status);
  assert.match(response.headers.get('cache-control') || '',/no-store/i);
  const text = await response.text();
  assert.doesNotMatch(text,/omit-|Context reader|Local reader|Measured task/);
  return JSON.parse(text);
}

async function checkScope() {
  await read('',null,401);
  await read('?session_id='+home,PCP_OTHER_SESSION,404);
  await read('?task_id='+task,PCP_OTHER_SESSION,404);
  await read('?task_id='+task+'&session_id='+home,session,400);
  const overview = await read('?days=30');
  assert.equal(overview.bytes,500000);
  assert.equal(overview.home_sessions,2);
  assert.equal(overview.warning_sessions,1);
  assert.equal(overview.other_tasks,5);
  assert.equal(overview.other_sessions,2);
  assert.deepEqual([...overview.reasons].sort(),['breadth','share','volume']);
  const selected = await read('?session_id='+home);
  assert.equal(selected.requests,4);
  assert.equal(selected.bytes,400000);
  assert.equal(selected.other_task_bytes,300000);
  assert.equal(selected.other_session_bytes,320000);
  assert.equal((await read('?task_id='+task+'&days=7')).bytes,400000);
  assert.equal((await read('?session_id='+steady)).status,'measured');
  assert.equal((await read('?task_id='+empty)).status,'unmeasured');
}

async function breakdown(scope,touch) {
  const control = exact(scope,'Context breakdown');
  if (touch) await control.tap(); else await control.press('Enter');
  const levels = role(scope,'group','Retrieval level');
  await levels.waitFor();
  assert.deepEqual(await levels.locator('dt').allTextContents(),
    ['L1 · Home','L2 · Nearby tasks and bridges','L3 · Tree and shared projects','Direct · Known ID']);
  await exact(levels,'1 request · 340,000 bytes').waitFor();
  await exact(role(scope,'group','Operation'),'2 requests · 50,000 bytes').waitFor();
  const text = await scope.innerText();
  assert.match(text,/5 distinct other tasks/);
  assert.match(text,/2 distinct other sessions/);
  assert.doesNotMatch(text,/omit-/);
  assert.ok(await scope.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left>=-1 && box.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1;
  }));
}

async function verify(browser,touch) {
  const context = await browser.newContext({locale:'en-US',...(touch
    ? {viewport:{width:320,height:740},isMobile:true,hasTouch:true,colorScheme:'dark'}
    : {viewport:{width:1280,height:850}})});
  const base = {url:'https://127.0.0.1:3000/',secure:true,sameSite:'Lax'};
  await context.addCookies([
    {...base,name:'__Host-pcp_session',value:session,httpOnly:true},
    {...base,name:'__Host-pcp_csrf',value:csrf},
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>errors.push(error.name));
  const activate = async element => touch ? element.tap() : element.click();
  const device = touch ? 'phone' : 'desktop';
  phase = device+' byte-weighted overview and warning reasons';
  await page.bringToFront();
  await page.goto(host+'/stats');
  const overview = region(page,'Context usage overview');
  await exact(overview,'5 requests · 500,000 bytes').waitFor();
  await exact(overview,'60%').waitFor();
  await exact(overview,'64%').waitFor();
  const warning = overview.getByRole('status');
  assert.match(await warning.innerText(),/Possible drift in 1 of 2 measured sessions/);
  assert.equal(await warning.locator('li').count(),3);
  assert.match(await warning.innerText(),/Access is unchanged/);
  await breakdown(overview,touch);

  phase = device+' reporting window and measured session';
  const ranges = role(page,'group','Session activity window');
  await activate(button(ranges,'7 days'));
  await exact(overview,'4 requests · 400,000 bytes').waitFor();
  await exact(overview,'75%').waitFor();
  await exact(overview,'80%').waitFor();
  await activate(button(ranges,'30 days'));
  await exact(overview,'5 requests · 500,000 bytes').waitFor();
  const compare = region(page,'Compare sessions');
  const row = title => compare.getByRole('row').filter({has:role(page,'heading',title)});
  await activate(button(row('Context reader'),'Details'));
  const selected = region(compare,'Session context usage');
  await exact(selected,'4 requests · 400,000 bytes').waitFor();
  await breakdown(selected,touch);
  await activate(button(row('No evidence'),'Details'));
  await exact(selected,'Unmeasured').waitFor();
  assert.equal(await selected.getByRole('status').count(),0);
  assert.equal(await exact(selected,'Context breakdown').count(),0);

  phase = device+' selected task context and unmeasured task';
  const forest = region(page,'Task forest');
  await activate(button(forest,'Task list'));
  await activate(button(forest,'Inspect Measured task'));
  const taskPanel = region(forest,'Task context usage');
  await exact(taskPanel,'5 requests · 500,000 bytes').waitFor();
  await breakdown(taskPanel,touch);
  await activate(button(forest,'Inspect Unmeasured task'));
  await exact(taskPanel,'Unmeasured').waitFor();
  assert.equal(await taskPanel.getByRole('status').count(),0);

  phase = device+' dashboard session details';
  await activate(role(row('Context reader'),'link','View timeline'));
  await page.waitForURL(host+'/dashboard?session='+home+'&stats=1');
  const sessionPanel = region(region(page,'Session stats panel'),'Session context usage');
  await exact(sessionPanel,'4 requests · 400,000 bytes').waitFor();
  await breakdown(sessionPanel,touch);
  await context.close();
}

async function main() {
  assert.match(database ?? '',/^postgresql:\/\/postgres:[0-9a-f]{64}@pcp-approval-\d+-\d+-db:5432\/pcp_test$/);
  assert.ok(GIT_COMMIT && PCP_UI_BASE===host && PCP_OTHER_SESSION);
  const health = await (await fetch(host+'/api/v1/health',{redirect:'error',signal:AbortSignal.timeout(7000)})).json();
  assert.equal(health.build.target,'jenkins-ci');
  assert.equal(health.build.commit,GIT_COMMIT);
  const sql = postgres(database,{max:1,connect_timeout:5,onnotice() {}});
  let browser,seeded = false;
  try {
    phase = 'private owner and core usage evidence';
    await seed(sql);
    seeded = true;
    phase = 'owner scope, weighting and data minimization';
    await checkScope();
    browser = await chromium.launch({headless:true});
    await verify(browser,false);
    await verify(browser,true);
    assert.deepEqual(errors,[]);
    console.log('Verified desktop and phone context usage, weighted shares, soft signals, task and session scopes and unmeasured history.');
  } finally {
    try { await browser?.close(); }
    finally {
      try {
        if (seeded) await sql.begin(async tx => {
          await tx`DELETE FROM events WHERE session_id IN (${home},${steady},${unknown})`;
          await tx`DELETE FROM sessions WHERE owner_user_id=${owner}`;
          await tx`DELETE FROM tasks WHERE owner_user_id=${owner}`;
          await tx`DELETE FROM users WHERE id=${owner}`;
        });
      } finally { await sql.end({timeout:3}); }
    }
  }
}

main().catch(error=>{
  console.error('Context usage verification failed during '+phase+' ('+error.name+').');
  process.exitCode = 1;
});
