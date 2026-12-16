import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import postgres from 'postgres';

// Only run in the same disposable app and isolated network as Approval CI.
const host = 'http://127.0.0.1:3000';
const api = host + '/api/v1/rules/tasks';
const dbUrl = process.env.PCP_TEST_DATABASE_URL;
const owner = process.env.PCP_UI_SESSION;
const other = process.env.PCP_OTHER_SESSION;
const suffix = randomUUID();
const key = part => 'tsk_rules_' + suffix + '_' + part;
const title = part => 'Rule check ' + part + ' ' + suffix.slice(0, 8);
const root = key('root'), branch = key('branch'), leaf = key('leaf'), blocked = key('private'), foreign = key('other');
const goal = 'Use the sandbox for purchases.';
const details = 'Keep this literal <strong>text</strong>.\n' + 'Q'.repeat(900) + ' Last line.';
const errors = [];
let phase = 'runtime identity';

async function read(cookie, id, status = 200) {
  const reply = await fetch(api + (id ? '?task_id=' + encodeURIComponent(id) : ''), {
    redirect: 'error', headers: cookie ? { cookie: '__Host-pcp_session=' + cookie } : {},
    signal: AbortSignal.timeout(7000),
  });
  assert.equal(reply.status, status);
  assert.match(reply.headers.get('cache-control') || '', /\bno-store\b/i);
  return reply.json();
}

async function seed(sql) {
  await sql.begin(async tx => {
    await tx`INSERT INTO tasks (id,title,parent_id,owner_user_id,description,generated_description) VALUES
      (${root},${title('root')},NULL,'reviewer','Replaced root description',NULL),
      (${branch},${title('branch')},${root},'reviewer','Generated context','Generated context'),
      (${leaf},${title('leaf')},${branch},'reviewer',${details},NULL),
      (${blocked},${title('private')},${root},'reviewer','Private branch goal',NULL),
      (${foreign},${title('other')},NULL,'other','Foreign branch goal',NULL)`;
    await tx`INSERT INTO tasks (id,title,parent_id,owner_user_id)
      SELECT ${key('sibling-')}::text || n::text, ${title('sibling')}::text || ' ' || n::text, ${root}, 'reviewer'
      FROM generate_series(1,43) AS more(n)`;
    await tx`INSERT INTO task_published_briefs (task_id,revision,publisher,body) VALUES
      (${root},1,'reviewer',${tx.json({ goal, constraints: 'Use fixtures only.', acceptance: 'No live charges.', sources: ['omit-source'] })})`;
    await tx`INSERT INTO task_context_policies (task_id,owner_user_id,instance_ids,enabled,revision)
      VALUES (${blocked},'reviewer','[]',false,4)`;
  });
}

const role = (page, kind, name) => page.getByRole(kind, { name, exact: true });
const button = (page, name) => role(page, 'button', name);
const promptFor = (page, which) => button(page, 'View prompt for ' + title(which));
const prompt = page => page.locator('pre[aria-label="Full PCP task prompt"]');

async function open(browser, phone) {
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 850 } });
  const cookie = { url: 'https://127.0.0.1:3000/', secure: true, sameSite: 'Lax' };
  await ctx.addCookies([
    { ...cookie, name: '__Host-pcp_session', value: phone ? process.env.PCP_PHONE_SESSION : owner, httpOnly: true },
    { ...cookie, name: '__Host-pcp_csrf', value: phone ? process.env.PCP_PHONE_CSRF : process.env.PCP_UI_CSRF },
  ]);
  const page = await ctx.newPage();
  page.on('pageerror', err => errors.push(err.name));
  page.setDefaultTimeout(12000);
  await page.goto(host + '/rules');
  await promptFor(page, 'root').waitFor();
  return page;
}

async function verify(browser, sql) {
  phase = 'authenticated task hierarchy';
  await read(null, root, 401);
  await read(other, root, 404);
  await read(owner, foreign, 404);
  const tree = await read(owner);
  assert.equal(tree.tasks.filter(task => task.id.startsWith(key(''))).length, 47);
  assert.ok(tree.tasks.every(t => Object.keys(t).sort().join() === 'completed,id,parentId,title'));
  assert.ok(!JSON.stringify(tree).includes(foreign));
  const result = await read(owner, leaf);
  assert.deepEqual(result.sources.map(s => s.kind), ['published', 'generated', 'description']);
  assert.deepEqual(result.sources.map(s => s.id), [root, branch, leaf]);
  assert.ok(result.text.includes(goal) && result.text.includes(details));
  assert.doesNotMatch(JSON.stringify(result), /omit-source|Replaced root|Private branch goal|Foreign branch goal/);
  assert.deepEqual(await read(owner, blocked), { taskId: blocked, scope: 'disabled', sources: [], text: null });

  phase = 'desktop selection and keyboard navigation';
  const page = await open(browser, false);
  await button(page, 'View prompt for ' + title('sibling') + ' 43').waitFor();
  await button(page, 'Collapse ' + title('root')).press('Enter');
  assert.equal(await promptFor(page, 'leaf').count(), 0);
  await button(page, 'Expand ' + title('root')).press('Enter');
  await promptFor(page, 'root').press('Enter');
  await prompt(page).waitFor();
  assert.ok((await prompt(page).innerText()).includes(goal));
  assert.ok(!(await prompt(page).innerText()).includes('Generated context'));
  await promptFor(page, 'leaf').press('Enter');
  await page.getByText('Last line.', { exact: false }).first().waitFor();
  assert.equal(await prompt(page).textContent(), result.text);
  assert.equal(await prompt(page).locator('strong').count(), 0);
  await button(page, 'Copy prompt').waitFor();
  await prompt(page).press('Escape');
  assert.ok(await promptFor(page, 'leaf').evaluate(element => element === document.activeElement));

  phase = 'filter and policy revalidation';
  const search = role(page, 'searchbox', 'Filter tasks');
  await search.fill(title('leaf'));
  await promptFor(page, 'leaf').waitFor();
  await button(page, 'Collapse ' + title('branch')).waitFor();
  assert.equal(await promptFor(page, 'private').count(), 0);
  await search.fill('');
  await promptFor(page, 'private').click();
  await page.getByText('Task sharing is off.', { exact: false }).waitFor();
  assert.equal(await prompt(page).count(), 0);
  assert.equal(await button(page, 'Copy prompt').count(), 0);
  await promptFor(page, 'leaf').click();
  await prompt(page).waitFor();
  await sql`INSERT INTO task_context_policies(task_id,owner_user_id,instance_ids,enabled,revision)
    VALUES (${branch},'reviewer','["fixture"]',true,7)`;
  await button(page, 'Refresh tasks and prompt').click();
  await page.getByText('Approved connections only · policy rev 7', { exact: true }).waitFor();
  await page.getByText('This preview follows the nearest configured sharing policy.', { exact: false }).waitFor();
  const restricted = await read(owner, leaf);
  assert.deepEqual(restricted.sources.map(s => s.id), [branch, leaf]);
  assert.ok(!restricted.text.includes(goal));
  assert.equal(await prompt(page).textContent(), restricted.text);
  await page.getByText('Preview ready', { exact: true }).waitFor();
  await page.context().close();

  phase = 'phone prompt and return focus';
  const phone = await open(browser, true);
  await promptFor(phone, 'leaf').tap();
  await prompt(phone).waitFor();
  assert.equal(await prompt(phone).textContent(), restricted.text);
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await button(phone, 'Close prompt').tap();
  assert.ok(await promptFor(phone, 'leaf').evaluate(element => element === document.activeElement));
  assert.deepEqual(errors, []);
}

async function main() {
  assert.ok(/^postgresql:\/\/postgres:[0-9a-f]{64}@pcp-approval-\d+-\d+-db:5432\/pcp_test$/.test(dbUrl));
  assert.ok(owner && other && process.env.PCP_UI_CSRF && process.env.PCP_PHONE_CSRF && process.env.PCP_PHONE_SESSION);
  const health = await (await fetch(host + '/api/v1/health', { redirect: 'error', signal: AbortSignal.timeout(5000) })).json();
  assert.equal(health.build.target, 'jenkins-ci');
  assert.equal(health.build.commit, process.env.GIT_COMMIT);
  const sql = postgres(dbUrl, { max: 1, connect_timeout: 5 });
  let browser;
  try {
    phase = 'synthetic task publications';
    await seed(sql);
    browser = await chromium.launch({ headless: true });
    await verify(browser, sql);
    console.log('Verified owner-only Rules trees, full root-to-task prompts, keyboard and phone navigation, scope boundaries and sample preview.');
  } finally {
    try {
      await browser?.close();
      await sql`DELETE FROM tasks WHERE id IN (${root}, ${foreign})`;
    } finally { await sql.end({ timeout: 3 }); }
  }
}

main().catch(error => {
  // Never serialize Playwright request state, fixture credentials or a database URL.
  console.error('Rules browser verification failed during ' + phase + ' (' + error.name + (error.code ? ', ' + error.code : '') + ').');
  process.exitCode = 1;
});
