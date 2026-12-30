import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import postgres from 'postgres';
import { checkGrouping, checkLayout, checkPagination, checkDownloads } from './rules_library_browser.mjs';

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
const project = 'rules-test-' + suffix, mirror = randomUUID(), defaults = randomUUID();
const recording='ses_rules_'+suffix, writer=randomUUID();
const repository = 'git:example.test/owner/' + project;
const mirrorText = 'Use the local checkout fixture ' + suffix + '.';
const mirrorHash = createHash('sha256').update(mirrorText, 'utf8').digest('hex');
const sharedText = 'Follow the shared standards for ' + suffix + '.';
const sharedHash = createHash('sha256').update(sharedText, 'utf8').digest('hex');
const defaultText = 'Keep the checkout offline for ' + suffix + '.';
const defaultHash = createHash('sha256').update(defaultText, 'utf8').digest('hex');
const draftTitle = title('duplicate');
const rationale = 'Review the alternative wording.';
const alternatives = ['First', 'Second'].map(which => {
  const text = which + ' private alternative ' + suffix;
  return { text, condition: 'When editing the '+which.toLowerCase()+' page.', digest: createHash('sha256').update(text, 'utf8').digest('hex') };
});
const unconditional = defaultText;
let taskRule;
const projectText = 'Keep <strong>this instruction</strong> literal.';
const taskText = 'Verify the two synthetic cart entries.';
const details = 'Keep this literal <strong>text</strong>. \u{20000}\n\n3. ' + title('leaf') + ' [' + leaf + ']\nTask description\n' +
  'Q'.repeat(900) + ' Last line.';
const errors = [];
let globalRule;
const observation = 'The fixture task names two cart entries.';
const evidenceText = 'Verified both cart entries against the sandbox receipt.';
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
    const shared = randomUUID();
    await tx`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind,source_key)
      VALUES (${mirror},'reviewer',${project},${repository},'git','AGENTS.md'),
        (${shared},'reviewer',${project},${repository},'shared','standards/AGENTS.md'),
        (${defaults},'reviewer',${project},${repository},'addition',NULL)`;
    await tx`INSERT INTO rule_bodies(owner_id,digest,body) VALUES ('reviewer',${mirrorHash},${mirrorText}),
      ('reviewer',${sharedHash},${sharedText}), ('reviewer',${defaultHash},${defaultText})`;
    const commit = 'a'.repeat(40);
    await tx`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,source,rationale,applicability)
      VALUES ('reviewer',${mirror},1,${title('mirror')},'mirror',${mirrorHash},'[]',
        ${tx.json({repository,commit,path:'AGENTS.md',parentCommit:commit})},'Isolated source','When editing the repository.'),
        ('reviewer',${shared},1,${title('shared')},'mirror',${sharedHash},'[]',
          ${tx.json({repository:'git:example.test/common/standards',commit:'b'.repeat(40),path:'AGENTS.md',parentCommit:commit})},
          'Shared source','When using the shared conventions.'),
        ('reviewer',${defaults},1,${title('default')},'published',${defaultHash},'[]',NULL,'Project default','When working on this project.')`;
    // Duplicate titles can be distinguished by their actual conditions.
    for (const { text, condition, digest } of alternatives) {
      const id = randomUUID();
      await tx`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind)
        VALUES(${id},'reviewer',${project},${repository},'addition')`;
      await tx`INSERT INTO rule_bodies(owner_id,digest,body) VALUES('reviewer',${digest},${text})`;
      await tx`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,rationale,applicability)
        VALUES('reviewer',${id},1,${draftTitle},'draft',${digest},'["docs/**"]',${rationale},${condition})`;
    }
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
// The mobile picker also displays the selected title, but has its own accessible name.
const projectOption = page => role(page, 'region', 'Your projects').getByRole('button', { name: title('project') });
const promptFor = (page, which) => button(page, 'View prompt for ' + title(which));
// The surrounding section shares the preview title and contains the controls.
const previewFor = (page, name) => page.locator('[role="region"][aria-label="' + name + '"]');
const prompt = page => previewFor(page, 'Full ContextShare task prompt');

async function checkPreview(view, original) {
  // Ordered list numbers and line breaks are elements in rendered Markdown.
  // Check all visible content in order, then check exact bytes on copy.
  const text = await view.textContent();
  assert.equal(text.replaceAll('\n', ''), original.replace(/^\d+\. /gm, '').replaceAll('\n', ''));
  assert.equal(await view.locator('[data-markdown="plain"]').count(), 0);
  const briefs = view.locator('[data-prompt-section="brief"]');
  const starts = await briefs.locator('[data-markdown="rendered"] > ol:first-child').evaluateAll(rows => rows.map(row => row.start));
  assert.ok(starts.length > 0);
  assert.deepEqual(starts, Array.from({length: await briefs.count()}, (_, i) => i + 1));
}

async function checkCopy(page, action, original) {
  // Capture writes inside the isolated page. Never touch the host clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {
      writes: [], async writeText(text) { this.writes.push(text); },
    }});
  });
  await button(page, action).click();
  await page.getByText(action === 'Copy Rules only' ? 'Rules copied' : 'Copied', {exact: true}).waitFor();
  assert.deepEqual(await page.evaluate(() => navigator.clipboard.writes), [original]);
}

async function open(browser, phone) {
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark' }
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
  await button(page, 'Project library').click();
  await page.getByText('Delivery on', { exact: true }).waitFor();
  return page;
}

const resolved = page => previewFor(page, 'Resolved project rules');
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
  const text = role(dialog, 'textbox', 'Action (Markdown)');
  await text.fill(task ? taskText : projectText);
  assert.ok(await save.isDisabled());
  await role(dialog, 'textbox', 'Rationale').fill('Review the synthetic rule.');
  assert.ok(await save.isDisabled());
  await role(dialog, 'textbox', 'Applies when').fill('When the task updates this project.');
  await text.fill('   ');
  assert.ok(await save.isDisabled());
  await text.fill(task ? taskText : projectText);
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
  await row.getByText('Draft', {exact: true}).waitFor();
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

async function help(page, trigger, expected, interaction = 'focus', within) {
  await trigger.scrollIntoViewIfNeeded();
  await trigger[interaction]();
  const tip = page.getByRole('tooltip').filter({hasText: expected[0]});
  await tip.waitFor();
  assert.equal(await trigger.getAttribute('aria-describedby'), await tip.getAttribute('id'));
  const content = await tip.textContent();
  for (const text of expected) assert.ok(content.includes(text));
  assert.ok(await tip.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    return bounds.top >= 0 && bounds.left >= 0 && bounds.bottom <= window.innerHeight + 1 &&
      bounds.right <= window.innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
  }));
  if (within) await within(content);
  if (interaction === 'tap') await trigger.tap();
  else await page.keyboard.press('Escape');
  await tip.waitFor({state: 'detached'});
}

async function checkSources(page, assembled) {
  phase = 'Markdown actions, scope tooltips and original prompt bytes';
  const view = prompt(page);
  const parts = view.locator('[data-prompt-section]');
  const headers = await parts.evaluateAll(nodes => nodes.map(node => {
    const label = node.querySelector('[data-label]');
    return {
      kind: node.dataset.promptSection, color: getComputedStyle(node).backgroundColor,
      visible: !!label?.dataset.label && label.getBoundingClientRect().height > 0 &&
        !['none', 'normal', '""'].includes(getComputedStyle(label, '::before').content) &&
        label.closest('button').getAttribute('aria-label').includes(label.dataset.label),
    };
  }));
  assert.deepEqual(headers.map(h => h.kind), ['project','path','addition','context','brief','brief','brief']);
  assert.equal(new Set(headers.map(h => h.color)).size, headers.length);
  assert.ok(headers.every(h => h.visible));
  const source = i => parts.nth(i).getByRole('button');
  await help(page, source(0), ['Project rule', title('default'), title('project'), 'When working on this project.'], 'hover');
  await page.mouse.move(0, 0);
  await help(page, source(1), ['Matched file · src/view.tsx', 'src/**', 'rev 2']);
  await help(page, source(2), ['Task rule', title('root'), title('branch'), title('leaf')]);
  await help(page, source(4), ['Inherited task', 'Published brief · rev 1', root]);
  await help(page, source(6), ['Selected task', title('root'), title('branch'), leaf], 'focus', async () => {
    await checkPreview(view, assembled);
    assert.equal(await view.locator('strong').count(), 0);
  });
  await checkPreview(view, assembled);
}

async function paths(page, mode) {
  const modeField = role(page, 'combobox', 'Path preview');
  await modeField.selectOption(mode);
  assert.ok(await modeField.getAttribute('title'));
  assert.equal(await modeField.locator('option[title]').count(), 3);
  const apply = button(page, 'Preview selection');
  if (mode === 'files') {
    const files = role(page, 'textbox', 'Changed file paths');
    await files.fill('../not-in-repo');
    assert.ok(await apply.isDisabled());
    await help(page, button(page, 'About preview selection'), ['without saving any changes', 'Your files stay on your device']);
    await files.fill('src/view.tsx');
  }
  assert.match(await apply.getAttribute('title'), /without saving/);
  await apply.click();
}

async function distinguishDrafts(page) {
  phase = 'distinguish private drafts with identical names by condition';
  const rows = instructions(page).locator('details').filter({has:page.locator('summary').filter({hasText:draftTitle})});
  await rows.first().waitFor();
  assert.equal(await rows.count(), 2);
  for (const { text, digest, condition } of alternatives) {
    const row = rows.filter({has: page.locator('summary').filter({hasText:condition})});
    const summary = row.locator('summary');
    await summary.click();
    await row.getByText(text, {exact:true}).waitFor();
    assert.ok(!(await row.textContent()).includes(digest.slice(0,12)));
    await button(row, 'Edit draft').click();
    const dialog = role(page, 'dialog', 'Edit draft');
    await dialog.getByText(rationale, {exact:false}).waitFor();
    await dialog.getByText(/Save before switching tabs/).waitFor();
    assert.equal(await role(dialog,'textbox','Applies when').inputValue(),condition);
    assert.equal(await role(dialog,'textbox','Action (Markdown)').inputValue(),text);
    assert.equal(await role(dialog,'textbox','Rationale').inputValue(),'');
    assert.ok(await button(dialog, 'Save draft').isDisabled());
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await button(dialog, 'Cancel').click();
    await summary.click();
  }
  assert.equal(await resolved(page).textContent(), unconditional);
}

async function projectRules(page) {
  phase = 'published Markdown table and no legacy sources';
  const projectList = role(page, 'region', 'Your projects');
  await role(projectList, 'searchbox', 'Filter projects').fill(title('project'));
  await projectOption(page).click();
  const activity = role(page, 'region', 'Rule activity');
  const table = role(activity, 'table', 'Published rules');
  await table.getByText(defaultText,{exact:true}).waitFor();
  await table.getByText('When working on this project.',{exact:true}).waitFor();
  assert.equal(await table.getByRole('rowheader').count(),1);
  assert.equal(await page.getByText(draftTitle,{exact:true}).count(),0);
  assert.doesNotMatch(await page.locator('body').innerText(),/Instruction files|Git mirror|AGENTS\.md|git:example\.test/);
  await button(activity,'History for '+title('default')).click();
  await activity.getByText('No decisions, reads or reports recorded.').waitFor();
  await button(activity,'Properties for '+title('default')).click();
  await role(page,'region','Rule properties').getByText('Project default',{exact:false}).waitFor();
  await button(table,'Revision history for '+title('default')).click();
  const history=role(page,'dialog','Revision history');
  await history.locator('article[aria-current="true"]').getByText(defaultText,{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await history.waitFor({state:'hidden'});
  await button(page,'Drafts & preview').click();
  await distinguishDrafts(page);
  for (const text of [mirrorText, sharedText, repository, mirrorHash, sharedHash]) {
    assert.ok(!(await instructions(page).textContent()).includes(text));
  }
  assert.equal(await button(instructions(page), 'Copy to draft').count(),0);
  phase = 'project rule lifecycle';
  const active = await addRule(page, false);
  assert.equal(await resolved(page).textContent(), unconditional);
  await help(page, button(page, 'About path preview'),
    ['No changed files', 'Specific files', 'Files unknown', 'docs/setup.md', 'docs/**', 'never reads or uploads'], 'hover');
  assert.equal(await button(page, 'Path changes').count(), 0);
  await paths(page, 'unknown');
  await instructions(page).getByText('Rule preview blocked', {exact: true}).waitFor();
  assert.equal(await resolved(page).count(), 0);
  assert.equal(await button(page, 'Copy project rules').count(), 0);
  assert.equal(await button(page, 'Path changes').count(), 0);
  await paths(page, 'files');
  assert.equal(await resolved(page).textContent(), unconditional + '\n\n' + projectText);
  assert.equal(await resolved(page).locator('strong').count(), 0);
  await entry(page, 'cart').getByText(/src\/view.tsx matches/).waitFor();
  return active;
}

async function stalePrompt(page, sql) {
  const reload = button(page, 'Reload task and prompt');
  async function checkBlocked() {
    await reload.waitFor();
    assert.equal(await prompt(page).count(), 0);
    assert.equal(await button(page, 'Copy prompt').count(), 0);
    assert.equal(await instructions(page).count(), 0);
    assert.equal(await page.getByRole('dialog').count(), 0);
  }

  phase = 'reject changed ancestor during path preview';
  await sql`UPDATE tasks SET title=${title('updated-parent')} WHERE id=${branch}`;
  await paths(page, 'defaults');
  await checkBlocked();
  await reload.click();
  assert.ok((await prompt(page).textContent()).includes(title('updated-parent')));

  phase = 'reject task rule write after the task brief changed';
  await button(instructions(page), 'New task rule').click();
  const dialog = role(page, 'dialog', 'New task rule');
  await role(dialog, 'textbox', 'Rule title').fill(title('stale-draft'));
  await role(dialog, 'textbox', 'Action (Markdown)').fill('An obsolete draft.');
  await role(dialog, 'textbox', 'Rationale').fill('This change must be rejected.');
  await role(dialog, 'textbox', 'Applies when').fill('When editing this task.');
  await sql`UPDATE tasks SET description='Replacement task instructions.' WHERE id=${leaf}`;
  await change(page, button(dialog, 'Save draft'), 409);
  await checkBlocked();
  assert.equal((await sql`SELECT 1 FROM rule_revisions WHERE title=${title('stale-draft')}`).length, 0);
  await reload.click();
  assert.ok((await prompt(page).textContent()).includes('Replacement task instructions.'));
  await sql`UPDATE tasks SET title=${title('branch')} WHERE id=${branch}`;
  await sql`UPDATE tasks SET description=${details} WHERE id=${leaf}`;
  await button(page, 'Refresh tasks and prompt').click();
  await prompt(page).getByText('Last line.', {exact: false}).first().waitFor();
}

async function checkSessionException(page,sql) {
  phase='agent task decision and owner approval for one session';
  const localKey='ci-desktop:codex:'+suffix;
  await sql`INSERT INTO sessions(id,title,owner_user_id,task_id,class,device_id,agent_name,external_key)
    VALUES(${recording},'Test exception','reviewer',${leaf},'trusted','ci-desktop','codex',${localKey})`;
  await sql`INSERT INTO connection_sessions(instance_id,session_id,purpose,local_key)
    VALUES('fixture',${recording},'upload',${localKey})`;
  await sql`INSERT INTO session_writer_locks(session_id,run_id,owner_key,expires_at)
    VALUES(${recording},${writer},'plugin:fixture',now()+interval '15 minutes')`;
  const response=await fetch(library,{method:'POST',headers:{
    'Content-Type':'application/json',cookie:'__Host-pcp_session='+owner,'X-PCP-CSRF':process.env.PCP_UI_CSRF},
    body:JSON.stringify({projectId:project,taskId:leaf,paths:[]})});
  assert.equal(response.status,200);
  const report=await response.json();
  const {assessment}=report.rules.find(row=>row.active?.title===title('addition'));
  assert.equal(assessment.applies,null);
  const submitted=await fetch(host+'/api/v1/plugin/rules',{method:'POST',headers:{
    'Content-Type':'application/json',authorization:'Bearer '+process.env.PCP_TEST_PLUGIN},
    body:JSON.stringify({session_id:recording,task_id:leaf,run_id:writer,key:assessment.key,applies:true})});
  assert.equal(submitted.status,200);
  await button(page,'Refresh library').click();
  const row=await expand(page,'addition');
  await row.getByText('Applies to this task',{exact:true}).waitFor();
  await row.getByText('Temporary session exception',{exact:true}).click();
  await role(row,'combobox','Session').selectOption(recording);
  const approve=button(row,'Approve skipping for this session');
  assert.ok(await approve.isDisabled());
  await role(row,'textbox','Reason for the exception').fill('Isolated browser exception');
  await change(page,approve);
  await entry(page,'addition').getByText('1 session exception',{exact:true}).waitFor();
  const decision=await expand(page,'addition');
  await decision.getByText(/Isolated browser exception/).waitFor();
  await change(page,button(decision,'Revoke exception'));
  await (await expand(page,'addition')).getByText('Applies to this task',{exact:true}).waitFor();
  assert.equal(await entry(page,'addition').getByText('1 session exception',{exact:true}).count(),0);
  const [evidence]=await sql`SELECT revoked_at IS NOT NULL AS ended,approved_by,applies
    FROM rule_session_overrides WHERE session_id=${recording}`;
  assert.deepEqual(evidence,{ended:true,approved_by:'reviewer',applies:false});
  phase = 'separate rule decision, retrieval, plugin receipt and helpful vote';
  const plugin = (path,body) => fetch(host+'/api/v1/plugin/'+path,{method:'POST',redirect:'error',
    headers:{'Content-Type':'application/json',authorization:'Bearer '+process.env.PCP_TEST_PLUGIN},
    body:JSON.stringify(body)});
  const grant=await plugin('context-grants',{native_id:suffix,run_id:writer});
  assert.equal(grant.status,200);
  const {access_token:access}=await grant.json();
  assert.ok(access);
  const load = () => fetch(host+'/api/v1/agent/context?level=L1&path=README.md',{
    headers:{authorization:'Bearer '+access},redirect:'error'});
  // A server response alone, including a repeated check, is not a read.
  const ignored=await load();
  assert.equal(ignored.status,200);
  await ignored.arrayBuffer();
  const reply=await load();
  assert.equal(reply.status,200);
  const received=await reply.json();
  assert.equal(received.rules?.status,'ready');
  assert.equal(received.rules.text,taskText);
  const receipt=reply.headers.get('X-PCP-Retrieval');
  assert.ok(receipt);
  const binding={receipt,session_id:recording,task_id:leaf,run_id:writer};
  const feedback=data=>plugin('context-feedback',{...binding,...data});
  const rate={feedback:'useful',rule_key:assessment.key};
  assert.equal((await feedback(rate)).status,409);
  const ack={method:'hook',definition:true,history:false,rules:true};
  assert.equal((await feedback(ack)).status,200);
  assert.equal((await feedback(ack)).status,200);
  assert.equal((await feedback({feedback:'not_useful'})).status,200);
  assert.equal((await feedback({...rate,rule_key:'f'.repeat(64)})).status,409);
  assert.equal((await feedback(rate)).status,200);
  assert.equal((await feedback(rate)).status,200);
  assert.equal((await feedback({...rate,feedback:'not_useful'})).status,409);
  const url=library+'?activity=summary&project_id='+project;
  const summary=await read(owner,null,200,url);
  const first=summary.rules[0];
  assert.equal(first.title,title('addition'));
  assert.deepEqual([first.reads,first.applies,first.useful,first.unhelpful],[1,1,1,0]);
  assert.equal(first.bytes,Buffer.byteLength(taskText));
  assert.ok(!JSON.stringify(summary).includes(receipt));
  assert.ok(!JSON.stringify(summary).includes(mirrorText));
  await read(other,null,404,url);
  phase = 'receipt-bound agent check and application outcome';
  const decisionBinding={session_id:recording,task_id:leaf,run_id:writer,key:assessment.key};
  const eventUrl=library+'?activity=session&task_id='+leaf+'&session_id='+recording;
  const initial=await read(owner,null,200,eventUrl);
  const selected=initial.current.find(r=>r.title===title('addition'));
  assert.equal(selected.checked,false);
  assert.equal(selected.applied,null);
  assert.equal(selected.reads,1);
  assert.equal((await plugin('rules',{...decisionBinding,applies:true,evidence:observation})).status,200);
  const application={...decisionBinding,applied:true,receipt,evidence:evidenceText};
  assert.equal((await plugin('rules',{...application,receipt:randomUUID()})).status,409);
  assert.equal((await plugin('rules',application)).status,200);
  assert.equal((await plugin('rules',application)).status,200);
  assert.equal((await plugin('rules',{...application,applied:false})).status,409);
  const updated=await read(owner,null,200,eventUrl);
  assert.equal(updated.current.find(r=>r.title===title('addition')).applied,true);
  assert.ok(!JSON.stringify(updated).includes(receipt));
  await read(other,null,404,eventUrl);
  console.log('Verified separate task selection, temporary exception, condition evidence and immutable report.');
}

async function linkedPrompt(page, original, sql) {
  phase = 'private task link and exact root-to-leaf prompt copy';
  await promptFor(page, 'root').click();
  await role(page, 'combobox', 'Project for task').selectOption(project);
  await help(page, button(page, 'About project selection'), ['linked project', 'requires confirmation']);
  await button(page, 'Link project').click();
  await change(page, button(page, 'Confirm link'));
  await button(page, 'Unlink project').waitFor();
  await promptFor(page, 'leaf').click();
  await page.getByText('Inherited from ' + title('root') + '.', {exact: true}).waitFor();
  taskRule = await addRule(page, true);
  await role(page,'region','PCP global rules').waitFor();
  await role(page,'region','Project rules').waitFor();
  await role(page,'region','Task rules').waitFor();
  await checkSessionException(page,sql);
  await checkSessionHistory(page);
  const narrow=await open(page.context().browser(),true);
  await narrow.setViewportSize({width:320,height:680});
  await checkSessionHistory(narrow);
  await narrow.context().close();
  phase = 'new task defaults and linked task decisions within the selected project';
  await button(page, 'Project library').click();
  await projectOption(page).click();
  await page.waitForURL(host+'/rules?project_id='+project);
  const picker = role(page, 'combobox', 'Task in project');
  await picker.locator('option[value="' + leaf + '"]').waitFor({state:'attached'});
  assert.equal(await picker.inputValue(), '@all');
  assert.equal(await picker.locator('option[value="' + branch + '"]').count(),0);
  phase = 'Markdown export, triggers and applied task/session pairs';
  await checkDownloads(page,{project,ruleId:taskRule.id,name:title('addition'),leaf,recording,
    taskText,projectText,defaultText,omit:[mirrorText,sharedText,repository,mirrorHash,sharedHash,...alternatives.map(a=>a.text)]});
  await read(other,null,404,library+'?activity=export&project_id='+project);
  phase = 'rule activity filters and history';
  const activity=role(page,'region','Rule activity');
  await role(activity,'combobox','Sort rules').selectOption('cost');
  await activity.getByText('0 B repeated',{exact:true}).first().waitFor();
  await role(activity,'combobox','Sort rules').selectOption('useful');
  await activity.getByText('1/1 helpful',{exact:true}).waitFor();
  await button(activity,'History for '+title('addition')).press('Enter');
  const log=role(activity,'region','Access history');
  await log.getByText('1 of 1 rated helpful',{exact:true}).waitFor();
  await log.getByText('In prompt',{exact:true}).waitFor();
  await log.getByText('Selected for task',{exact:true}).waitFor();
  await log.getByText('Checked · Applies',{exact:true}).waitFor();
  await log.getByText('Reported applied',{exact:true}).waitFor();
  await log.getByText(observation,{exact:true}).waitFor();
  await log.getByText(evidenceText,{exact:true}).waitFor();
  assert.equal(await log.getByRole('time').count(),4);
  assert.equal(await role(log,'link','Test exception').first().getAttribute('href'),'/dashboard?session='+recording);
  await picker.selectOption('');
  await button(activity,'History for '+title('default')).waitFor();
  assert.equal(await button(activity,'History for '+title('addition')).count(),0);
  await picker.selectOption(leaf);
  await activity.getByText('Applies',{exact:true}).waitFor();
  await button(activity,'Properties for '+title('addition')).click();
  await role(page,'region','Rule properties').getByText('Applies to this task',{exact:true}).waitFor();
  await picker.selectOption('');
  await button(page,'Drafts & preview').click();
  assert.equal(await picker.locator('option').first().textContent(), 'New task defaults');
  assert.equal(await picker.locator('option[value="' + blocked + '"]').count(), 0);
  assert.equal(await picker.locator('option[value="' + foreign + '"]').count(), 0);
  await entry(page, 'default').getByText('Requires decision', {exact:true}).waitFor();
  await entry(page, 'cart').getByText('No matching files', {exact:true}).waitFor();
  assert.equal(await entry(page, 'mirror').count(),0);
  assert.equal(await entry(page, 'addition').count(), 0);
  await picker.selectOption(leaf);
  await entry(page, 'addition').getByText('Applies to task', {exact:true}).waitFor();
  await entry(page, 'addition').getByText(taskText, {exact:true}).waitFor();
  await entry(page, 'default').getByText('Pending decision', {exact:true}).waitFor();
  await picker.locator('option[value="'+branch+'"]').waitFor({state:'attached'});
  await picker.selectOption(branch);
  await button(instructions(page), 'New task rule').waitFor();
  assert.equal(await entry(page, 'addition').count(), 0);
  await picker.selectOption('');
  await button(instructions(page), 'New project rule').waitFor();
  assert.equal(await prompt(page).count(), 0);
  await button(page, 'Task prompts').click();
  await promptFor(page, 'leaf').waitFor();
  assert.equal(await promptFor(page,'root').count(),0);
  assert.equal(await promptFor(page,'branch').count(),0);
  assert.equal(await promptFor(page,'private').count(),0);
  await role(page,'checkbox','Show all tasks').check();
  await promptFor(page,'root').waitFor();
  await promptFor(page, 'leaf').click();
  await entry(page, 'addition').getByText('Applies to task', {exact:true}).waitFor();
  await paths(page, 'unknown');
  await page.getByText('Rule preview blocked', {exact: true}).waitFor();
  assert.equal(await button(page, 'Copy prompt').count(), 0);
  await checkPreview(previewFor(page, 'Task text without project rules'), original);
  assert.equal(await button(page, 'Copy Rules only').count(), 0);
  assert.equal(await page.locator('[data-prompt-section="git"]').count(), 0);
  await paths(page, 'files');
  const assembled = [unconditional, projectText, taskText, original].join('\n\n');
  await checkPreview(prompt(page), assembled);
  await checkSources(page, assembled);
  await help(page, button(page, 'How agents load context'), ['L1', 'L2', 'L3', 'immediate siblings', 'task ID']);
  phase = 'copying resolved Rules alone without task history';
  await checkCopy(page, 'Copy Rules only', [unconditional, projectText, taskText].join('\n\n'));
  console.log('Verified separate Rules copy, task history preview and on-demand retrieval guidance.');
  phase = 'path changes tooltips, additions and complete prompt copy';
  const diff = button(page, 'Path changes');
  await help(page, diff, ['Compare with No changed files', 'Copy still includes the full text'], 'hover');
  await diff.click();
  assert.equal(await diff.getAttribute('aria-pressed'), 'true');
  const additions = previewFor(page, 'Instructions added by selected paths');
  assert.equal(await additions.textContent(), projectText);
  assert.equal(await prompt(page).count(), 0);
  await help(page, additions.getByRole('button'), ['Matched file · src/view.tsx', 'src/**']);
  await checkCopy(page, 'Copy full prompt', assembled);
  await help(page, button(page, 'Full prompt'), ['task briefs from parent to child', 'in copy order']);
  await button(page, 'Full prompt').press('Enter');
  await checkPreview(prompt(page), assembled);
  await checkCopy(page, 'Copy prompt', assembled);
  const inherited = await expand(page, 'cart');
  assert.equal(await button(inherited, 'Create draft').count(), 0);
  await stalePrompt(page, sql);
  await promptFor(page, 'root').click();
  await button(page, 'Unlink project').click();
  await change(page, button(page, 'Confirm unlink'));
  await button(page, 'Link project').waitFor();
  assert.ok(!(await prompt(page).textContent()).includes(mirrorText));
}

async function revisionChecks(page, active) {
  phase = 'restore a revision, keep published behavior and retire';
  await button(page, 'Project library').click();
  await projectOption(page).click();
  await button(page,'Drafts & preview').click();
  await paths(page, 'files');
  const row = await expand(page, 'cart');
  await button(row, 'History').click();
  const history = role(page, 'dialog', 'Revision history');
  const current = history.locator('article[aria-current="true"]');
  await current.getByText(/Active publication/).waitFor();
  await button(history, 'Edit revision 2 as draft').waitFor();
  assert.equal(await button(history, 'Apply').count(), 0);
  await button(history,'Older version').press('Enter');
  await current.getByText(/Revision 1 · draft/).waitFor();
  await button(history,'Apply').click();
  await history.getByText(/Apply this revision as a new draft/).waitFor();
  const restored = await change(page,button(history,'Confirm apply'));
  assert.equal(restored.id, active.id);
  assert.equal(restored.revision, 3);
  await row.locator('summary').filter({hasText: 'Draft revision 3'}).waitFor();
  assert.equal(await resolved(page).textContent(), unconditional + '\n\n' + projectText);
  await expand(page, 'cart');
  await button(row, 'Edit draft').click();
  const draft=role(page,'dialog','Edit draft');
  assert.equal(await role(draft,'textbox','Action (Markdown)').inputValue(),projectText);
  assert.equal(await role(draft,'textbox','Applies when').inputValue(),'When the task updates this project.');
  assert.equal(await role(draft,'textbox','Path conditions').inputValue(),'src/**');
  await button(draft,'Cancel').click();
  await button(row, 'Retire').click();
  const retire = role(page, 'dialog', 'Retire rule');
  await role(retire, 'textbox', 'Rationale').fill('End fixture publication.');
  const retired = await change(page, button(retire, 'Confirm retirement'));
  assert.equal(retired.revision, 4);
  await row.locator('summary').filter({hasText: 'retired'}).waitFor();
  assert.equal(await resolved(page).textContent(), unconditional);
  await button(page, 'Path changes').click();
  await page.getByText('These paths add no instructions.', {exact: true}).waitFor();
  await button(page, 'All rules').click();
  assert.equal(await resolved(page).textContent(), unconditional);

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
      title: title('cart'), text: 'Concurrent changes retained.', condition: 'When reviewing concurrent work.', paths: [], rationale: 'Separate browser session.'}),
  });
  assert.equal(newer.status, 200);
  assert.equal((await newer.json()).revision, 5);
  await change(page, button(pending, 'Save draft'), 409);
  await page.getByText(/rule or its scope changed/).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await resolved(page).count(), 0);
  await button(page, 'Reload rules').click();
  await projectOption(page).click();
  await button(page,'Drafts & preview').click();
  await expand(page, 'cart');
  await row.getByText('Concurrent changes retained.', {exact: true}).waitFor();

  phase = 'hidden tab clears private source and editor';
  await button(instructions(page), 'New project rule').click();
  const dialog = role(page, 'dialog', 'New project rule');
  await dialog.getByText(/Save before switching tabs/).waitFor();
  await role(dialog, 'textbox', 'Action (Markdown)').fill('Transient private fixture');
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

async function fitsScreen(page) {
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
}

async function checkGlobal(page,sql) {
  phase='private PCP global rule lifecycle on an unlinked task';
  await button(page,'PCP global').click();
  const settings=role(page,'region','PCP global settings');
  await button(settings,'New global rule').click();
  const dialog=role(page,'dialog','New global rule');
  await role(dialog,'textbox','Rule title').fill(title('global'));
  await role(dialog,'textbox','Applies when').fill('When working with a synthetic fixture.');
  await role(dialog,'textbox','Action (Markdown)').fill('Use an isolated fixture.');
  await role(dialog,'textbox','Rationale').fill('Review across unlinked tasks.');
  const draft=await change(page,button(dialog,'Save draft'));
  globalRule=draft.id;
  const row=await expand(page,'global');
  await button(row,'Publish').click();
  const publish=role(page,'dialog','Publish rule');
  await role(publish,'textbox','Rationale').fill('Use for every test task.');
  await change(page,button(publish,'Confirm publish'));
  await settings.getByText(/Rules · 1 published/).waitFor();
  assert.equal((await read(other,null,200,library)).global.published,0);
  phase='owner task grouping configuration and reset';
  await checkGrouping(page,sql,{root,globalRule,change});
  phase='global conditions for an explicitly opened task';
  await page.goto(host+'/rules?task_id='+leaf);
  await role(page,'region','PCP global rules').getByText(title('global'),{exact:false}).first().waitFor();
  assert.equal(await role(page,'combobox','Project for task').inputValue(),'pcp:global');
  assert.ok((await prompt(page).textContent()).includes('Use an isolated fixture.'));
  await button(page,'PCP global').click();
  await button(await expand(page,'global'),'Retire').click();
  const retire=role(page,'dialog','Retire rule');
  await role(retire,'textbox','Rationale').fill('End the private fixture.');
  await change(page,button(retire,'Confirm retirement'));
  await settings.getByText(/Rules · 0 published/).waitFor();
}

async function checkSessionHistory(page) {
  phase='session checks, timeline filters, task links and responsive layout';
  await button(page,'Session activity').click();
  await role(page,'searchbox','Find task or session').fill(title('leaf'));
  await page.getByRole('button',{name:/Test exception/}).click();
  const panel=role(page,'region','Session rule activity');
  await panel.getByText(observation,{exact:true}).waitFor();
  await panel.getByText(evidenceText,{exact:true}).waitFor();
  await role(panel,'combobox','Filter rule scope').selectOption('task');
  await role(panel,'combobox','Filter rule project').selectOption(project);
  await role(panel,'combobox','Filter events').selectOption('reports');
  await panel.getByText(evidenceText,{exact:true}).waitFor();
  assert.equal(await panel.getByText(observation,{exact:true}).count(),0);
  await panel.getByText('Condition and scope',{exact:true}).click();
  await role(panel,'link','Defining task').waitFor();
  await fitsScreen(page);
  await button(panel,'Current rules').click();
  await panel.getByText('Checked here',{exact:true}).waitFor();
  await panel.getByText('Reported applied',{exact:true}).waitFor();
  await panel.getByText('Checked here',{exact:true}).click();
  await panel.getByText(evidenceText,{exact:true}).waitFor();
  await panel.getByText(observation,{exact:true}).waitFor();
  await fitsScreen(page);
  if (page.viewportSize().width<500) {
    await role(panel,'link','Open session').click();
    await button(page,'Session history').click();
    const history=role(page,'dialog','Session history');
    await history.getByText('Checked here',{exact:true}).waitFor();
    await button(history,'Timeline').click();
    await history.getByText(evidenceText,{exact:true}).waitFor();
    await fitsScreen(page);
  }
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
  const visible = await read(owner);
  assert.equal(visible.tasks.filter(t=>t.id.startsWith(key(''))).length,0);
  const tree = await read(owner,null,200,api+'?all=1');
  assert.equal(tree.tasks.filter(task => task.id.startsWith(key(''))).length, 47);
  assert.ok(tree.tasks.every(t => Object.keys(t).sort().join() === 'completed,id,parentId,title'));
  assert.ok(!JSON.stringify(tree).includes(foreign));
  const result = await read(owner, leaf);
  assert.ok(result.sources.every(s => Number.isSafeInteger(s.length) && s.length > 0));
  assert.deepEqual(result.sources.map(s => s.kind), ['published', 'generated', 'description']);
  assert.deepEqual(result.sources.map(s => s.id), [root, branch, leaf]);
  assert.ok(result.text.includes(goal) && result.text.includes(details));
  assert.doesNotMatch(JSON.stringify(result), /omit-source|Replaced root|Private branch goal|Foreign branch goal/);
  assert.deepEqual(await read(owner, blocked), { taskId: blocked, scope: 'disabled', sources: [], text: null });

  phase = 'desktop selection and keyboard navigation';
  const page = await open(browser, false);
  phase='viewport alignment and responsive project sidebar';
  await checkLayout(page);
  await checkGlobal(page,sql);
  phase='legacy references suppressed and direct Markdown preview retained';
  await read(owner,null,404,library+'?project_id='+project+'&rule_id='+mirror);
  await page.goto(host + '/rules?project_id=' + project + '&rule_id=' + defaults);
  const preview = role(page, 'article', 'Rule preview');
  await preview.getByText(defaultText, {exact:true}).waitFor();
  await preview.getByText('When working on this project.',{exact:false}).waitFor();
  assert.ok(!(await preview.textContent()).includes(repository));
  assert.equal(await preview.locator('input,textarea,button').count(),0);
  await button(page, 'Open project library').click();
  await page.waitForURL(host + '/rules?project_id=' + project);
  await help(page, button(page, 'About Rules views'), ['Project library', 'Task prompts']);
  const active = await projectRules(page);
  phase='tasks with no applied rules hidden by default, explicit access for authoring';
  await button(page, 'Task prompts').press('Enter');
  const showAll=role(page,'checkbox','Show all tasks');
  await showAll.waitFor();
  assert.ok(!(await showAll.isChecked()));
  assert.equal(await promptFor(page,'leaf').count(),0);
  assert.equal(await promptFor(page,'root').count(),0);
  await showAll.check();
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
  await checkPreview(prompt(page), result.text);
  assert.equal(await prompt(page).locator('strong').count(), 0);
  await checkCopy(page, 'Copy prompt', result.text);
  await prompt(page).press('Escape');
  assert.ok(await promptFor(page, 'leaf').evaluate(element => element === document.activeElement));
  await linkedPrompt(page, result.text, sql);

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
  await button(page, 'Refresh library').click();
  await button(page, 'Reload task and prompt').waitFor();
  assert.equal(await prompt(page).count(), 0);
  assert.equal(await button(page, 'Copy prompt').count(), 0);
  await button(page, 'Reload task and prompt').click();
  await page.getByText('Approved connections only · policy rev 7', { exact: false }).click();
  await page.getByText('This preview follows the nearest configured sharing policy.', { exact: false }).waitFor();
  const restricted = await read(owner, leaf);
  assert.deepEqual(restricted.sources.map(s => s.id), [branch, leaf]);
  assert.ok(!restricted.text.includes(goal));
  await checkPreview(prompt(page), restricted.text);
  await checkCopy(page, 'Copy prompt', restricted.text);
  assert.equal(await page.getByText('Preview ready', { exact: true }).count(), 0);
  await button(page, 'Path and budget example').click();
  await page.getByText('Preview ready', { exact: true }).waitFor();
  await revisionChecks(page, active);
  phase = 'project settings shortcut and active publication alongside a draft';
  await page.goto(host + '/settings#projects');
  await button(page,'Project definitions').click();
  await role(page,'searchbox','Filter project definitions').fill(title('project'));
  const shortcut = role(page,'link','Rules for ' + title('project'));
  assert.equal(await shortcut.getAttribute('href'), '/rules?project_id=' + project);
  await shortcut.click();
  await page.waitForURL(host + '/rules?project_id=' + project);
  await button(page,'Drafts & preview').click();
  const projectPrompt = role(page, 'region', 'Project prompt');
  await button(projectPrompt, 'Add project prompt').click();
  const create = role(page, 'dialog', 'New project prompt');
  const instruction = 'Review the current project settings.';
  const condition = 'For every new task.';
  await role(create, 'textbox', 'Applies when').fill(condition);
  await role(create, 'textbox', 'Action (Markdown)').fill(instruction);
  await role(create, 'textbox', 'Rationale').fill('Project default');
  await change(page, button(create,'Save draft'));
  await button(projectPrompt, 'Publish').click();
  const publish = role(page,'dialog','Publish project prompt');
  await role(publish, 'textbox', 'Rationale').fill('Use these defaults.');
  await change(page, button(publish,'Confirm publish'));
  await projectPrompt.getByText(condition, {exact:false}).waitFor();
  await projectPrompt.getByText(instruction, {exact:true}).waitFor();
  await button(projectPrompt, 'Edit project prompt').click();
  const edit = role(page,'dialog','Edit draft');
  await role(edit, 'textbox', 'Action (Markdown)').fill('Unpublished instructions.');
  await role(edit, 'textbox', 'Rationale').fill('Review the alternative.');
  await change(page, button(edit,'Save draft'));
  await projectPrompt.getByText(instruction, {exact:true}).waitFor();
  assert.ok(!(await projectPrompt.innerText()).includes('Unpublished instructions.'));
  assert.ok(!(await resolved(page).innerText()).includes('Unpublished instructions.'));
  await button(projectPrompt,'Retire').click();
  const retire = role(page,'dialog','Retire project prompt');
  await role(retire, 'textbox', 'Rationale').fill('End this check.');
  await change(page, button(retire,'Confirm retirement'));
  await projectPrompt.getByText('Retired · revision 4', {exact:true}).waitFor();
  assert.ok(!(await resolved(page).innerText()).includes(instruction));
  phase = 'paginated Markdown rule table, page size and complete multi-page export';
  await checkPagination(page,sql,{host,project});
  await page.context().close();

  phase = 'phone prompt and return focus';
  const phone = await open(browser, true);
  await phone.setViewportSize({width: 320, height: 680});
  await fitsScreen(phone);
  await button(phone, 'Choose project').tap();
  await projectOption(phone).tap();
  await phone.waitForURL(host + '/rules?project_id=' + project);
  await button(phone,'History for '+title('default')).tap();
  await role(phone,'region','Access history').waitFor();
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await button(phone,'Properties for '+title('default')).tap();
  await role(phone,'region','Rule properties').waitFor();
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await button(phone,'Drafts & preview').tap();
  await entry(phone, 'default').locator('summary').waitFor();
  assert.equal(await button(phone, 'Choose project').getAttribute('aria-expanded'), 'false');
  await help(phone, button(phone, 'About path preview'), ['Specific files', 'docs/setup.md'], 'tap');
  await expand(phone, 'default');
  await distinguishDrafts(phone);
  phase = 'phone draft editing';
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await button(instructions(phone), 'New project rule').tap();
  const mobileEditor = role(phone, 'dialog', 'New project rule');
  await mobileEditor.waitFor();
  assert.ok(await mobileEditor.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button(mobileEditor, 'Cancel').tap();
  await button(phone, 'Task prompts').tap();
  await role(phone,'checkbox','Show all tasks').check();
  await promptFor(phone, 'leaf').tap();
  await prompt(phone).waitFor();
  await checkPreview(prompt(phone), restricted.text);
  await help(phone, button(phone, 'How agents load context'), ['L1', 'L2', 'L3', 'same root'], 'tap');
  await checkPreview(prompt(phone), restricted.text);
  phase = 'dark phone source details within policy and viewport';
  assert.ok(await phone.evaluate(() => document.documentElement.classList.contains('dark')));
  const briefs = prompt(phone).locator('[data-prompt-section="brief"]');
  assert.equal(await briefs.count(), 2);
  await help(phone, briefs.first().getByRole('button'), ['Inherited task', branch, 'Generated summary'], 'tap',
    async text => { assert.ok(!text.includes(root) && !text.includes(title('root'))); });
  await help(phone, briefs.last().getByRole('button'), [title('branch'), title('leaf'), leaf], 'tap',
    async text => { assert.ok(!text.includes(root) && !text.includes(title('root'))); });
  await checkPreview(prompt(phone), restricted.text);
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await button(phone, 'Close prompt').tap();
  assert.ok(await promptFor(phone, 'leaf').evaluate(element => element === document.activeElement));
  await phone.goto(host + '/rules?task_id=' + encodeURIComponent(leaf));
  await checkPreview(prompt(phone), restricted.text);
  await checkCopy(phone, 'Copy prompt', restricted.text);
  assert.equal(await phone.locator('[data-prompt-section="git"],[data-prompt-section="shared"]').count(),0);
  assert.equal(await button(phone,'Copy to draft').count(),0);
  await fitsScreen(phone);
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
    console.log('Verified private Rules, per-account delivery, conditional Markdown, export, pagination, grouping, draft lifecycle, project links, full prompt copies, hidden tabs, keyboard and mobile.');
  } finally {
    try {
      await browser?.close();
      await sql`DELETE FROM events WHERE session_id=${recording} AND action='context.usage'`;
      await sql`DELETE FROM sessions WHERE id=${recording} AND owner_user_id='reviewer'`;
      await sql`DELETE FROM projects WHERE id=${project} AND owner_user_id='reviewer'`;
      if (globalRule) await sql`DELETE FROM rule_nodes WHERE id=${globalRule} AND owner_id='reviewer' AND project_id IS NULL`;
      await sql`DELETE FROM rule_bodies b WHERE owner_id='reviewer'
        AND digest IN (${mirrorHash},${sharedHash},${defaultHash},${alternatives[0].digest},${alternatives[1].digest})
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
