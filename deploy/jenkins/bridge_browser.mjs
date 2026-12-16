import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import postgres from 'postgres';

const host = 'http://127.0.0.1:3000';
const api = host+'/api/v1/task-bridges';
const { PCP_TEST_DATABASE_URL: database, PCP_UI_BASE, GIT_COMMIT } = process.env;
const owner = 'bridge_'+randomUUID();
const reader = 'tsk_'+owner+'_reader', source = 'tsk_'+owner+'_source';
const root = reader+'_root', sibling = reader+'_sibling', other = source+'_root';
const readerTitle = 'Reader '+owner.slice(-8), sourceTitle = 'Source '+'S'.repeat(74);
const errors = [];
let phase = 'isolated runtime';

const role = (scope,kind,name) => scope.getByRole(kind,{name,exact:true});
const panel = page => role(page,'region','Task bridges');
const button = (page,name) => role(panel(page),'button',name);
const review = page => role(panel(page),'link','Review in Approvals');
const state = (page,name) => role(panel(page),'heading',name).waitFor();
const token = () => randomBytes(32).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const desktop = {session:token(),csrf:token()}, phone = {session:token(),csrf:token()};

async function open(browser,identity,touch) {
  const context = await browser.newContext(touch
    ? {viewport:{width:320,height:740},isMobile:true,hasTouch:true,colorScheme:'dark'}
    : {viewport:{width:1280,height:800}});
  const base = {url:'https://127.0.0.1:3000/',secure:true,sameSite:'Lax'};
  await context.addCookies([
    {...base,name:'__Host-pcp_session',value:identity.session,httpOnly:true},
    {...base,name:'__Host-pcp_csrf',value:identity.csrf},
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror',error => errors.push(error.name));
  return page;
}

async function send(url,method,body) {
  const response = await fetch(url,{method,redirect:'error',signal:AbortSignal.timeout(7000),
    headers:{cookie:'__Host-pcp_session='+desktop.session,'x-pcp-csrf':desktop.csrf,'content-type':'application/json'},
    body:JSON.stringify(body)});
  assert.equal(response.status,200);
  return await response.json();
}

async function expand(page,touch) {
  const toggle = panel(page).getByRole('button',{name:/^Task bridges/});
  if (touch) await toggle.tap(); else await toggle.press('Enter');
  assert.equal(await toggle.getAttribute('aria-expanded'),'true');
}

async function forest(expected) {
  const response = await fetch(host+'/api/v1/stats/forest',{redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{cookie:'__Host-pcp_session='+desktop.session}});
  assert.equal(response.status,200);
  const data = await response.json();
  const edges = data.references.filter(row => row.type==='task_bridge');
  assert.deepEqual(edges,expected ? [{type:'task_bridge',from:source,to:reader,revision:null}] : []);
}

async function inspectForest(page) {
  await page.bringToFront();
  await page.goto(host+'/stats');
  const view = role(page,'region','Task forest');
  await role(view,'checkbox','Shared context').check();
  const graph = role(view,'group','Task dependency graph');
  const path = graph.locator('svg [data-reference="task_bridge"][data-from="'+source+'"][data-to="'+reader+'"]');
  await path.waitFor({state:'attached'});
  assert.ok(await path.evaluate(el => getComputedStyle(el).markerEnd!=='none'));
  await role(graph,'button','Inspect '+readerTitle).click();
  const details = role(page,'region','Task details');
  await role(details,'button','Approved L2 bridge · from '+sourceTitle).waitFor();
}

async function direction(page) {
  const pair = panel(page).locator('dl');
  await pair.waitFor();
  assert.deepEqual(await pair.locator('dt').allTextContents(),['Reader task','Source task']);
  assert.deepEqual(await pair.locator('code').allTextContents(),[reader,source]);
  assert.equal(await role(pair,'link',readerTitle).getAttribute('href'),'/tasks/'+reader);
  assert.equal(await role(pair,'link',sourceTitle).getAttribute('href'),'/tasks/'+source);
  assert.ok(await panel(page).evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left>=-1 && box.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1;
  }));
}

async function submit(page,label,touch,status=200) {
  const response = page.waitForResponse(r => r.url()===api && r.request().method()==='POST');
  if (touch) await button(page,label).tap();
  else await button(page,label).click();
  const reply = await response;
  assert.equal(reply.status(),status);
  return {sent:reply.request().postDataJSON(),received:await reply.json()};
}

async function request(page,touch) {
  await page.goto(host+'/tasks/'+reader);
  await expand(page,touch);
  const select = role(panel(page),'combobox','Source task');
  await select.waitFor();
  assert.deepEqual(await select.locator('option').evaluateAll(options => options.map(o=>o.value).sort()),['',source,other].sort());
  assert.ok(await button(page,'Request task bridge').isDisabled());
  await role(panel(page),'searchbox','Find a task under another root').fill(sourceTitle);
  await select.selectOption(source);
  await direction(page);
  const {sent,received} = await submit(page,'Request task bridge',touch);
  assert.deepEqual(sent,{action:'request',id:received.bridge.id,reader_task_id:reader,source_task_id:source});
  assert.equal(received.bridge.state,'pending');
  assert.equal(received.bridge.revision,1);
  await state(page,'Pending review');
  const path = '/approvals?bridge='+sent.id;
  assert.equal(await review(page).getAttribute('href'),path);
  assert.equal(await button(page,'Approve bridge').count(),0);
  return {id:sent.id,path};
}

async function verify(browser,sql) {
  const wide = await open(browser,desktop,false);
  const narrow = await open(browser,phone,true);
  phase = 'desktop request with only different-root candidates';
  const first = await request(wide,false);
  await forest(false);

  phase = 'pending access excluded from automatic and bulk recommendations';
  await narrow.goto(host+'/approvals');
  await role(narrow,'button','Approve all recommended').waitFor();
  assert.ok(await role(narrow,'button','Approve all recommended').isDisabled());
  await narrow.getByText('0 of 0 eligible',{exact:true}).waitFor();
  await expand(narrow,true);
  await direction(narrow);
  assert.equal(await review(narrow).getAttribute('href'),first.path);
  await review(narrow).tap();
  await narrow.waitForURL(host+first.path);
  await state(narrow,'Pending review');
  await direction(narrow);
  await panel(narrow).getByText(/one-way shortcut to the source in the reader’s L2 list/).waitFor();
  await panel(narrow).getByText(/shared projects in L3 or read eligible history you own using a known task ID/).waitFor();
  assert.equal(await role(narrow,'button','Approve all recommended').count(),0);

  phase = 'phone approval of one exact request';
  const approved = await submit(narrow,'Approve bridge',true);
  assert.deepEqual(approved.sent,{action:'approve',id:first.id,revision:1});
  await state(narrow,'Active');
  phase = 'approved source-to-reader relationship in Stats';
  await forest(true);
  await inspectForest(wide);
  phase = 'active access on the source task';
  await wide.goto(host+'/tasks/'+source);
  await expand(wide,false);
  await state(wide,'Active');
  await direction(wide);
  assert.equal(await role(panel(wide),'link','View in Approvals').getAttribute('href'),first.path);

  phase = 'disabled account can revoke from the approval link';
  const preference = enabled => send(host+'/api/v1/components','PATCH',{id:'contextapproval',enabled});
  await preference(false);
  await forest(false);
  await narrow.reload();
  await role(narrow,'heading','Approvals unavailable').waitFor();
  await state(narrow,'Paused');
  assert.equal(await button(narrow,'Approve bridge').count(),0);
  const revoked = await submit(narrow,'Revoke bridge',true);
  assert.deepEqual(revoked.sent,{action:'revoke',id:first.id,revision:2});
  await state(narrow,'Revoked');
  await preference(true);
  await forest(false);

  phase = 'phone request and explicit denial';
  const second = await request(narrow,true);
  assert.notEqual(second.id,first.id);
  await review(narrow).tap();
  await narrow.waitForURL(host+second.path);
  const denied = await submit(narrow,'Deny bridge',true);
  assert.deepEqual(denied.sent,{action:'deny',id:second.id,revision:1});
  await state(narrow,'Denied');

  phase = 'another decision wins before desktop submission';
  const third = await request(wide,false);
  await review(wide).click();
  await wide.waitForURL(host+third.path);
  await state(wide,'Pending review');
  await send(api,'POST',{action:'deny',id:third.id,revision:1});
  const stale = await submit(wide,'Approve bridge',false,409);
  assert.equal(stale.received.code,'BRIDGE_CHANGED');
  await state(wide,'Denied');
  await panel(wide).getByRole('alert').filter({hasText:'This request changed'}).waitFor();
  assert.equal(await button(wide,'Approve bridge').count(),0);

  phase = 'withdrawal from the task with approvals switched off';
  const last = await request(wide,false);
  await preference(false);
  await wide.reload();
  await expand(wide,false);
  await state(wide,'Pending review');
  assert.equal(await button(wide,'Request task bridge').count(),0);
  const withdrawn = await submit(wide,'Withdraw request',false);
  assert.deepEqual(withdrawn.sent,{action:'revoke',id:last.id,revision:1});
  await button(wide,'Withdraw request').waitFor({state:'hidden'});
  const rows = await sql`SELECT state,revision FROM task_bridges WHERE owner_id=${owner} ORDER BY created_at`;
  assert.deepEqual(Array.from(rows,r=>[r.state,r.revision]),[['revoked',3],['denied',2],['denied',2],['revoked',2]]);

  phase = 'phone pagination and filtering with multiple pending requests';
  await preference(true);
  for (let i=0;i<5;i++) {
    const id = source+'_extra_'+i;
    await sql`INSERT INTO tasks(id,parent_id,title,owner_user_id) VALUES (${id},${other},${'Extra source '+i},${owner})`;
    await send(api,'POST',{action:'request',id:randomUUID(),reader_task_id:reader,source_task_id:id});
  }
  await narrow.goto(host+'/approvals');
  await expand(narrow,true);
  await panel(narrow).getByText('Page 1 of 2',{exact:true}).waitFor();
  assert.equal(await review(narrow).count(),4);
  await button(narrow,'Next').tap();
  await panel(narrow).getByText('Page 2 of 2',{exact:true}).waitFor();
  assert.equal(await review(narrow).count(),1);
  await role(panel(narrow),'searchbox','Filter task bridges').fill('Extra source 4');
  await role(panel(narrow),'link','Extra source 4').waitFor();
  assert.equal(await review(narrow).count(),1);
  await forest(false);
  assert.deepEqual(errors,[]);
}

async function main() {
  assert.match(database ?? '', /^postgresql:\/\/postgres:[0-9a-f]{64}@pcp-approval-\d+-\d+-db:5432\/pcp_test$/);
  assert.ok(GIT_COMMIT && PCP_UI_BASE===host);
  const health = await (await fetch(host+'/api/v1/health',{redirect:'error',signal:AbortSignal.timeout(7000)})).json();
  assert.equal(health.build.target,'jenkins-ci');
  assert.equal(health.build.commit,GIT_COMMIT);
  const sql = postgres(database,{max:1,connect_timeout:5,onnotice() {}});
  let browser,seeded = false;
  try {
    phase = 'private fixture owner, browser sessions and task trees';
    await sql.begin(async tx => {
      await tx`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES (${owner},'https://id.test',${owner},'Bridge reviewer')`;
      for (const identity of [desktop,phone]) {
        await tx`INSERT INTO web_sessions(id_hash,user_id,csrf_hash,expires_at)
          VALUES (${hash(identity.session)},${owner},${hash(identity.csrf)},now()+interval '20 minutes')`;
      }
      await tx`INSERT INTO tasks(id,parent_id,title,owner_user_id) VALUES
        (${root},null,'Reader root',${owner}),(${reader},${root},${readerTitle},${owner}),
        (${sibling},${root},'Same root',${owner}),(${other},null,'Source root',${owner}),
        (${source},${other},${sourceTitle},${owner})`;
    });
    seeded = true;
    browser = await chromium.launch({headless:true});
    await verify(browser,sql);
    console.log('Verified individual desktop and phone history decisions, strict direction, stale revisions, disabled revocation and withdrawal.');
  } finally {
    try { await browser?.close(); }
    finally {
      try {
        if (seeded) await sql.begin(async tx => {
          await tx`DELETE FROM tasks WHERE owner_user_id=${owner}`;
          await tx`DELETE FROM events WHERE action LIKE 'context.bridge_%' AND details_json->>'reader_task_id'=${reader}`;
          await tx`DELETE FROM users WHERE id=${owner}`;
        });
      } finally { await sql.end({timeout:3}); }
    }
  }
}

main().catch(error => {
  console.error('Task history verification failed during '+phase+' ('+error.name+').');
  process.exitCode = 1;
});
