import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import postgres from 'postgres';

const host = 'http://127.0.0.1:3000';
const {PCP_TEST_DATABASE_URL: database, PCP_UI_SESSION: session, PCP_UI_CSRF: csrf, PCP_UI_BASE, GIT_COMMIT} = process.env;
const tag = randomUUID();
const id = 'tsk_checklist_'+tag;
const closed = id+'_closed';
const name = 'Checklist '+tag.slice(0,8);
const task = host+'/tasks/'+id;
const rulePath = '/rules?task_id='+id;
const description = [
  'Current work',
  '[ ] Review first item',
  '[x] First result',
  'Ordinary [x] text',
  '- [X] Second result',
  '[ ] Check both versions',
  'Z'.repeat(270),
  '[ ] Last open item',
].join('\n');
const updated = description.replace('[ ] Review','[x] Review');
const errorNames = [];
let phase = 'isolated runtime';

const role = (page,kind,name) => page.getByRole(kind,{name,exact:true});
const field = page => role(page,'textbox','Description');
const rules = page => role(page,'link','View task rules');
const panel = page => role(page,'region','Task description');
const button = (page,label) => role(page,'button',label);

async function open(browser,phone) {
  const context = await browser.newContext(phone
    ? {viewport:{width:320,height:740},isMobile:true,hasTouch:true,colorScheme:'dark'}
    : {viewport:{width:1280,height:800}});
  const base = {url:'https://127.0.0.1:3000/',secure:true,sameSite:'Lax'};
  await context.addCookies([
    {...base,name:'__Host-pcp_session',value:session,httpOnly:true},
    {...base,name:'__Host-pcp_csrf',value:csrf},
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror',error => errorNames.push(error.name));
  return page;
}

async function counts(page,open,finished) {
  const status = role(panel(page),'status','Action items');
  await status.getByText(open+' open',{exact:true}).waitFor();
  await status.getByText(finished+' finished',{exact:true}).waitFor();
  assert.equal(await field(page).getAttribute('aria-describedby'),await status.getAttribute('id'));
}

async function full(page,value) {
  await button(panel(page),'Collapse description').waitFor();
  assert.equal(await field(page).inputValue(),value);
  await page.waitForFunction(() => {
    const el = document.querySelector('section[aria-label="Task description"] textarea');
    return el && el.clientHeight>120 && el.scrollHeight<=el.clientHeight+1 && el.scrollWidth<=el.clientWidth+1;
  });
  assert.ok(await panel(page).evaluate(el => {
    const bounds = el.getBoundingClientRect();
    return bounds.left>=-1 && bounds.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1;
  }));
}

async function toggle(page,touch=false) {
  const collapse = button(page,'Collapse description');
  assert.equal(await collapse.getAttribute('aria-expanded'),'true');
  assert.equal(await collapse.getAttribute('aria-controls'),await field(page).getAttribute('id'));
  if (touch) await collapse.tap();
  else await collapse.press('Enter');
  const expand = button(page,'Expand description');
  await expand.waitFor();
  assert.equal(await expand.getAttribute('aria-expanded'),'false');
  await page.waitForFunction(() => {
    const el = document.querySelector('section[aria-label="Task description"] textarea');
    return el && el.scrollHeight>el.clientHeight;
  });
  if (touch) await expand.tap();
  else await expand.press('Space');
}

async function verify(browser,sql) {
  const page = await open(browser,false);
  let writes = 0;
  page.on('request',request => {
    if (request.url()===host+'/api/v1/tasks/'+id && request.method()==='PATCH') writes++;
  });
  phase = 'checklist disclosure and Rules eligibility';
  await page.goto(task);
  await full(page,description);
  await counts(page,3,2);
  assert.equal(await rules(page).getAttribute('href'),rulePath);
  await toggle(page);
  await full(page,description);
  assert.equal(writes,0);

  phase = 'editing and saving just the description on blur';
  await field(page).fill(updated);
  await counts(page,2,3);
  assert.equal(writes,0);
  const response = page.waitForResponse(reply => reply.url()===host+'/api/v1/tasks/'+id && reply.request().method()==='PATCH');
  await field(page).press('Tab');
  const patch = await response;
  assert.equal(patch.status(),200);
  assert.deepEqual(patch.request().postDataJSON(),{description:updated});
  await page.getByText('Description updated.',{exact:true}).waitFor();
  await panel(page).locator('textarea[aria-busy="false"]').waitFor();
  await full(page,updated);
  await field(page).focus();
  await field(page).press('Tab');
  assert.equal(writes,1);
  const [saved] = await sql`SELECT description,completed FROM tasks WHERE id=${id} AND owner_user_id='reviewer'`;
  assert.equal(saved.description,updated);
  assert.equal(saved.completed,false);

  phase = 'corresponding effective task prompt';
  await rules(page).click();
  await page.waitForURL(host+rulePath);
  await page.getByRole('button',{name:'View prompt for '+name,exact:true,pressed:true}).waitFor();
  const prompt = page.locator('pre[aria-label="Full PCP task prompt"]');
  assert.ok((await prompt.textContent()).includes(updated));
  assert.equal(await prompt.locator('[data-prompt-section="brief"]').count(),1);

  phase = 'board drawer and task switching';
  await page.goto(host+'/projects');
  await button(page,name).click();
  const drawer = role(page,'complementary','Task detail panel');
  await drawer.waitFor();
  await full(page,updated);
  await counts(drawer,2,3);
  assert.equal(await rules(drawer).getAttribute('href'),rulePath);
  await button(drawer,'Close task detail').click();
  await drawer.waitFor({state:'hidden'});

  phase = 'restricted task with no rule access';
  const denied = page.waitForResponse(r => r.request().method()==='HEAD' &&
    r.url()===host+'/api/v1/rules/library?task_id='+closed);
  await page.goto(host+'/tasks/'+closed);
  await field(page).waitFor();
  assert.equal((await denied).status(),404);
  assert.equal(await rules(page).count(),0);
  assert.equal(await role(panel(page),'status','Action items').count(),0);
  assert.equal(await button(page,'Collapse description').count(),0);
  await page.context().close();

  phase = 'narrow phone and disabled personal setting';
  const phone = await open(browser,true);
  let heads = 0, settings = 0;
  phone.on('request',req => { if (req.url().startsWith(host+'/api/v1/rules/')) heads++; });
  // Simulate a disabled preference in this isolated browser without
  // modifying any other component test's account.
  await phone.route(host+'/api/v1/components',async route => {
    const response = await route.fetch();
    const json = await response.json();
    const rules = json.components.find(c => c.id==='contextrules');
    rules.preferred = rules.enabled = false;
    settings++;
    await route.fulfill({response,json});
  });
  await phone.goto(task);
  await full(phone,updated);
  await toggle(phone,true);
  await full(phone,updated);
  await counts(phone,2,3);
  assert.ok(settings>0);
  assert.equal(await rules(phone).count(),0);
  assert.equal(heads,0);
  assert.deepEqual(errorNames,[]);
  await phone.context().close();
}

async function main() {
  assert.match(database ?? '', /^postgresql:\/\/postgres:[0-9a-f]{64}@pcp-approval-\d+-\d+-db:5432\/pcp_test$/);
  assert.ok(session && csrf && GIT_COMMIT && PCP_UI_BASE===host);
  const health = await (await fetch(host+'/api/v1/health',{redirect:'error',signal:AbortSignal.timeout(7000)})).json();
  assert.equal(health.build.target,'jenkins-ci');
  assert.equal(health.build.commit,GIT_COMMIT);
  const sql = postgres(database,{max:1,connect_timeout:5,onnotice() {}});
  let browser,seeded = false;
  try {
    phase = 'owned synthetic task fixtures';
    await sql.begin(async tx => {
      await tx`INSERT INTO tasks(id,title,description,owner_user_id,completed) VALUES
        (${id},${name},${description},'reviewer',false),
        (${closed},${name+' restricted'},'No shared instructions.','reviewer',false)`;
      await tx`INSERT INTO task_context_policies(task_id,owner_user_id,enabled)
        VALUES (${closed},'reviewer',false)`;
    });
    seeded = true;
    browser = await chromium.launch({headless:true});
    await verify(browser,sql);
    console.log('Verified checklist counts, expansion, blur saves, task-specific Rules, drawer and phone access.');
  } finally {
    try { await browser?.close(); }
    finally {
      try { if (seeded) await sql`DELETE FROM tasks WHERE id IN (${id},${closed}) AND owner_user_id='reviewer'`; }
      finally { await sql.end({timeout:3}); }
    }
  }
}

main().catch(error => {
  console.error('Task checklist verification failed during '+phase+' ('+error.name+').');
  process.exitCode = 1;
});
