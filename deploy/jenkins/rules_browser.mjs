import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import postgres from 'postgres';

// Only run in the same disposable app and isolated network as Approval CI.
const host = 'http://127.0.0.1:3000';
const api = host + '/api/v1/rules/tasks';
const library = host + '/api/v1/rules/library';
const dbUrl = process.env.PCP_TEST_DATABASE_URL;
const owner = process.env.PCP_UI_SESSION;
const other = process.env.PCP_OTHER_SESSION;
const suffix = randomUUID();
const key = part => 'tsk_rules_' + suffix + '_' + part;
const title = part => 'Rule check ' + part + ' ' + suffix.slice(0, 8);
const root = key('root'), branch = key('branch'), leaf = key('leaf'), blocked = key('private'), foreign = key('other');
const goal = 'Use the sandbox for purchases.';
const project = 'rules-test-' + suffix, mirror = randomUUID();
const repository = 'git:example.test/owner/' + project;
const mirrorText = 'Use the local checkout fixture ' + suffix + '.';
const mirrorHash = createHash('sha256').update(mirrorText, 'utf8').digest('hex');
const projectText = 'Keep <strong>this instruction</strong> literal.';
const taskText = 'Verify the two synthetic cart entries.';
const details = 'Keep this literal <strong>text</strong>.\n' + 'Q'.repeat(900) + ' Last line.';
const errors = [];
let phase = 'runtime identity';

async function read(cookie, id, status = 200, endpoint = api) {
  const reply = await fetch(endpoint + (id ? '?task_id=' + encodeURIComponent(id) : ''), {
    redirect: 'error', headers: cookie ? { cookie: '__Host-pcp_session=' + cookie } : {},
    signal: AbortSignal.timeout(7000),
  });
  assert.equal(reply.status, status);
  assert.match(reply.headers.get('cache-control') || '', /\bno-store\b/i);
  return reply.json();
}

async function seed(sql) {
  await sql.begin(async tx => {
    await tx`INSERT INTO projects(id,canonical_key,display_name,git_remotes_json,owner_user_id)
      VALUES (${project},${repository},${title('project')},${tx.json([repository.slice(4)])},'reviewer')`;
    await tx`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind,source_key)
      VALUES (${mirror},'reviewer',${project},${repository},'git','AGENTS.md')`;
    await tx`INSERT INTO rule_bodies(owner_id,digest,body) VALUES ('reviewer',${mirrorHash},${mirrorText})`;
    const commit = 'a'.repeat(40);
    await tx`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,source,rationale)
      VALUES ('reviewer',${mirror},1,${title('mirror')},'mirror',${mirrorHash},'[]',
        ${tx.json({repository,commit,path:'AGENTS.md',parentCommit:commit})},'Isolated source')`;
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
  await button(page, 'Project library').waitFor();
  await page.getByText('Published additions are available to eligible agents.', { exact: false }).waitFor();
  return page;
}

const resolved = page => page.locator('pre[aria-label="Resolved project rules"]');
const instructions = page => role(page, 'region', 'Rules in scope');
const entry = (page, name) => instructions(page).locator('details').filter({
  has: page.locator('summary').filter({hasText: title(name)}),
});

async function expand(page, name) {
  const row = entry(page, name);
  const item = row.locator('summary');
  await item.waitFor();
  if (await row.getAttribute('open') === null) await item.click();
  await button(row, 'History').waitFor();
  return row;
}

async function change(page, action, status = 200) {
  const [response] = await Promise.all([
    page.waitForResponse(reply => reply.url() === library && reply.request().method() === 'PUT'),
    action.click(),
  ]);
  assert.equal(response.status(), status);
  assert.match(response.headers()['cache-control'] || '', /\bno-store\b/i);
  if (status === 200) {
    await page.getByRole('dialog').waitFor({state: 'hidden'});
    return response.json();
  }
}

async function addRule(page, task) {
  const label = task ? 'New task rule' : 'New project rule';
  const name = task ? 'addition' : 'cart';
  await button(instructions(page), label).click();
  const dialog = role(page, 'dialog', label);
  await role(dialog, 'textbox', 'Rule title').fill(title(name));
  const save = button(dialog, 'Save draft');
  const text = role(dialog, 'textbox', 'Markdown');
  await text.fill(task ? taskText : projectText);
  assert.ok(await save.isDisabled());
  await role(dialog, 'textbox', 'Rationale').fill('Review the synthetic rule.');
  if (!task) {
    await role(dialog, 'textbox', 'Path conditions').fill('src/**');
    await text.fill('token = ' + 'x'.repeat(20));
    await change(page, save, 422);
    await dialog.getByText(/possible secret/).waitFor();
    await text.fill(projectText);
  }
  const draft = await change(page, save);
  assert.equal(draft.revision, 1);
  const row = await expand(page, name);
  await row.getByText('Inactive', {exact: true}).waitFor();
  assert.ok(!(await (task ? prompt(page) : resolved(page)).textContent()).includes(task ? taskText : projectText));
  await button(row, 'Publish').click();
  const publish = role(page, 'dialog', 'Publish rule');
  await role(publish, 'textbox', 'Rationale').fill('Approved for fixture checks.');
  const active = await change(page, button(publish, 'Confirm publish'));
  assert.equal(active.revision, 2);
  assert.equal(active.id, draft.id);
  await entry(page, name).locator('summary').filter({ hasText: /rev 2 .*published/ }).waitFor();
  return active;
}

async function paths(page, mode) {
  await role(page, 'combobox', 'Path preview').selectOption(mode);
  const apply = button(page, 'Preview selection');
  if (mode === 'files') {
    const files = role(page, 'textbox', 'Changed file paths');
    await files.fill('../not-in-repo');
    assert.ok(await apply.isDisabled());
    await files.fill('src/view.tsx');
  }
  await apply.click();
}

async function projectRules(page) {
  phase = 'read-only Git source and project rule lifecycle';
  const projectList = role(page, 'region', 'Your projects');
  await role(projectList, 'searchbox', 'Filter projects').fill(title('project'));
  await projectList.getByRole('button').filter({hasText: title('project')}).click();
  const git = await expand(page, 'mirror');
  await git.getByText('Read-only Git mirror.', {exact: true}).waitFor();
  assert.equal(await git.locator('button').count(), 1);
  await button(git, 'History').click();
  const history = role(page, 'dialog', 'Revision history');
  await history.locator('summary').filter({hasText: 'Revision 1'}).click();
  await history.getByText(mirrorText, {exact: true}).waitFor();
  assert.equal(await history.getByText(/Restore revision/).count(), 0);
  await history.press('Escape');
  await history.waitFor({state: 'hidden'});
  const active = await addRule(page, false);
  assert.equal(await resolved(page).textContent(), mirrorText);
  await paths(page, 'unknown');
  await instructions(page).getByText('Rule preview blocked', {exact: true}).waitFor();
  assert.equal(await resolved(page).count(), 0);
  assert.equal(await button(page, 'Copy project rules').count(), 0);
  await paths(page, 'files');
  assert.equal(await resolved(page).textContent(), mirrorText + '\n\n' + projectText);
  assert.equal(await resolved(page).locator('strong').count(), 0);
  await entry(page, 'cart').getByText(/src\/view.tsx matches/).waitFor();
  return active;
}

async function linkedPrompt(page, original) {
  phase = 'private task link and exact root-to-leaf prompt copy';
  await promptFor(page, 'root').click();
  await role(page, 'combobox', 'Project for task').selectOption(project);
  await button(page, 'Link project').click();
  await change(page, button(page, 'Confirm link'));
  await button(page, 'Unlink project').waitFor();
  await promptFor(page, 'leaf').click();
  await page.getByText('Inherited from ' + title('root') + '.', {exact: true}).waitFor();
  await addRule(page, true);
  await paths(page, 'unknown');
  await page.getByText('Rule preview blocked', {exact: true}).waitFor();
  assert.equal(await button(page, 'Copy prompt').count(), 0);
  assert.equal(await page.locator('pre[aria-label="Task text without project rules"]').textContent(), original);
  await paths(page, 'files');
  const assembled = [mirrorText, projectText, taskText, original].join('\n\n');
  assert.equal(await prompt(page).textContent(), assembled);
  // Compare a synthetic write inside this isolated page. Never use the host clipboard.
  await page.evaluate(expected => {
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {
      writeText: async text => { if (text !== expected) throw new Error('Prompt mismatch'); },
    }});
  }, assembled);
  await button(page, 'Copy prompt').click();
  await page.getByText('Copied', {exact: true}).waitFor();
  const inherited = await expand(page, 'cart');
  assert.equal(await button(inherited, 'Create draft').count(), 0);
  await promptFor(page, 'root').click();
  await button(page, 'Unlink project').click();
  await change(page, button(page, 'Confirm unlink'));
  await button(page, 'Link project').waitFor();
  assert.ok(!(await prompt(page).textContent()).includes(mirrorText));
}

async function revisionChecks(page, active) {
  phase = 'restore a revision, keep published behavior and retire';
  await button(page, 'Project library').click();
  await role(page, 'region', 'Your projects').getByRole('button').filter({hasText: title('project')}).click();
  await paths(page, 'files');
  const row = await expand(page, 'cart');
  await button(row, 'History').click();
  const history = role(page, 'dialog', 'Revision history');
  await history.locator('summary').filter({hasText: 'Revision 1'}).click();
  await button(history, 'Restore revision 1 as draft').click();
  const draft = role(page, 'dialog', 'Edit draft');
  const markdown = role(draft, 'textbox', 'Markdown');
  assert.equal(await markdown.inputValue(), projectText);
  await markdown.fill('Restored draft awaiting review.');
  await role(draft, 'textbox', 'Rationale').fill('Restore the initial draft.');
  const restored = await change(page, button(draft, 'Save draft'));
  assert.equal(restored.id, active.id);
  assert.equal(restored.revision, 3);
  await row.locator('summary').filter({hasText: 'draft rev 3'}).waitFor();
  assert.equal(await resolved(page).textContent(), mirrorText + '\n\n' + projectText);
  await expand(page, 'cart');
  await button(row, 'Retire').click();
  const retire = role(page, 'dialog', 'Retire rule');
  await role(retire, 'textbox', 'Rationale').fill('End fixture publication.');
  const retired = await change(page, button(retire, 'Confirm retirement'));
  assert.equal(retired.revision, 4);
  await row.locator('summary').filter({hasText: 'retired'}).waitFor();
  assert.equal(await resolved(page).textContent(), mirrorText);

  phase = 'concurrent revision from a second personal session';
  await expand(page, 'cart');
  await button(row, 'Create draft').click();
  const pending = role(page, 'dialog', 'Edit draft');
  await role(pending, 'textbox', 'Rationale').fill('Old revision');
  const newer = await fetch(library, {
    method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(7000),
    headers: {cookie: '__Host-pcp_session=' + process.env.PCP_PHONE_SESSION,
      'X-PCP-CSRF': process.env.PCP_PHONE_CSRF, 'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'save', projectId: project, taskId: null, revision: 4, id: active.id,
      title: title('cart'), text: 'Concurrent changes retained.', paths: [], rationale: 'Separate browser session.'}),
  });
  assert.equal(newer.status, 200);
  assert.equal((await newer.json()).revision, 5);
  await change(page, button(pending, 'Save draft'), 409);
  await page.getByText(/rule or its scope changed/).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await resolved(page).count(), 0);
  await button(page, 'Reload rules').click();
  await role(page, 'region', 'Your projects').getByRole('button').filter({hasText: title('project')}).click();
  await expand(page, 'cart');
  await row.getByText('Concurrent changes retained.', {exact: true}).waitFor();

  phase = 'hidden tab clears private source and editor';
  await button(instructions(page), 'New project rule').click();
  const dialog = role(page, 'dialog', 'New project rule');
  await role(dialog, 'textbox', 'Markdown').fill('Transient private fixture');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', {configurable: true, value: true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await dialog.waitFor({state: 'detached'});
  assert.equal(await resolved(page).count(), 0);
  assert.equal(await page.getByText(mirrorText, {exact: true}).count(), 0);
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await role(page, 'region', 'Your projects').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
}

async function verify(browser, sql) {
  phase = 'account-specific delivery';
  for (const [user,enabled] of [[owner,true],[other,false]]) {
    const catalog = await read(user, null, 200, library);
    assert.equal(catalog.delivery, enabled);
    assert.ok(!JSON.stringify(catalog).includes(createHash('sha256').update('reviewer').digest('hex')));
    assert.equal(catalog.projects.some(p => p.id === project), enabled);
  }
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
  const active = await projectRules(page);
  await button(page, 'Task prompts').press('Enter');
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
  await linkedPrompt(page, result.text);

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
  assert.equal(await page.getByText('Preview ready', { exact: true }).count(), 0);
  await button(page, 'Path and budget example').click();
  await page.getByText('Preview ready', { exact: true }).waitFor();
  await revisionChecks(page, active);
  await page.context().close();

  phase = 'phone prompt and return focus';
  const phone = await open(browser, true);
  await phone.setViewportSize({width: 320, height: 680});
  await role(phone, 'region', 'Your projects').getByRole('button').filter({hasText: title('project')}).tap();
  await expand(phone, 'mirror');
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await button(instructions(phone), 'New project rule').tap();
  const mobileEditor = role(phone, 'dialog', 'New project rule');
  await mobileEditor.waitFor();
  assert.ok(await mobileEditor.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button(mobileEditor, 'Cancel').tap();
  await button(phone, 'Task prompts').tap();
  await promptFor(phone, 'leaf').tap();
  await prompt(phone).waitFor();
  assert.equal(await prompt(phone).textContent(), restricted.text);
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await button(phone, 'Close prompt').tap();
  assert.ok(await promptFor(phone, 'leaf').evaluate(element => element === document.activeElement));
  await phone.goto(host + '/rules?task_id=' + encodeURIComponent(leaf));
  assert.equal(await prompt(phone).textContent(), restricted.text);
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
    console.log('Verified private Rules, per-account delivery, Git mirrors, draft lifecycle, project links, full prompt copies, hidden tabs, keyboard and mobile.');
  } finally {
    try {
      await browser?.close();
      await sql`DELETE FROM projects WHERE id=${project} AND owner_user_id='reviewer'`;
      await sql`DELETE FROM rule_bodies b WHERE owner_id='reviewer' AND digest=${mirrorHash}
        AND NOT EXISTS (SELECT 1 FROM rule_revisions r WHERE r.owner_id=b.owner_id AND r.digest=b.digest)`;
      await sql`DELETE FROM tasks WHERE id IN (${root}, ${foreign})`;
    } finally { await sql.end({ timeout: 3 }); }
  }
}

main().catch(error => {
  // Never serialize Playwright request state, fixture credentials or a database URL.
  console.error('Rules browser verification failed during ' + phase + ' (' + error.name + (error.code ? ', ' + error.code : '') + ').');
  process.exitCode = 1;
});
