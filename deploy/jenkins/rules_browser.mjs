import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  host, browserScenario, reviewerIdentity, signedPage, privateRead, fitsScreen, fitsHorizontally, expectResponse, role, button, hash, help,
  waitForTexts, assertAbsent, assertFields, pluginPost, dismissWithEscape, accountRequest, failCheck,
  expectVisibleAfter, text as exact, region, touchTargets,
} from './browser_fixture.mjs';
import { checkGrouping, checkLayout, checkPagination, checkDownloads, checkGlobalCopy, checkProjectCopy,
  standardRules, testScope, openDrafts, refreshedCounts } from './rules_library_browser.mjs';

const summaryField=standardRules ? 'Summary' : 'Rule title';
const conditionField=standardRules ? 'Condition' : 'Applies when';

// Only run in the same disposable app and isolated network as Approval CI.
const api = host + '/api/v1/rules/tasks';
const library = host + '/api/v1/rules/library';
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
const mirrorHash = hash(mirrorText);
const sharedText = 'Follow the shared standards for ' + suffix + '.';
const sharedHash = hash(sharedText);
const defaultText = 'Keep the checkout offline for ' + suffix + '.';
const defaultHash = hash(defaultText);
const draftTitle = title('duplicate');
const rationale = 'Review the alternative wording.';
const alternatives = ['First', 'Second'].map(which => {
  const text = which + ' private alternative ' + suffix;
  return { text, condition: 'When editing the '+which.toLowerCase()+' page.', digest: hash(text) };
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
  const url = endpoint + (id ? '?task_id=' + encodeURIComponent(id) : '');
  const reply = await privateRead(url, cookie, status, 7000);
  return reply.json();
}

async function seed(tx) {
  phase = 'synthetic task publications';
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
}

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
  await expectVisibleAfter(button(page, action).click(), exact(page, action === 'Copy Rules only' ? 'Rules copied' : 'Copied'));
  assert.deepEqual(await page.evaluate(() => navigator.clipboard.writes), [original]);
}

async function open(browser, phone) {
  const page = await signedPage(browser, errors, reviewerIdentity(phone),
    phone ? { mobile: true, width: 390, height: 844, colorScheme: 'dark' } : {});
  await page.goto(host + '/rules');
  await expectVisibleAfter(button(page, 'Project library').click(), exact(page, 'Delivery on'));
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
  const response = await expectResponse(page, 'PUT', library, status, () => action.click());
  assert.match(response.headers()['cache-control'] || '', /\bno-store\b/i);
  if (status === 200) {
    await page.getByRole('dialog').waitFor({state: 'hidden'});
    return response.json();
  }
}

async function changePublication(page, row, action, reason, subject = 'rule') {
  await button(row, action).click();
  const dialog = role(page, 'dialog', action + ' ' + subject);
  await role(dialog, 'textbox', 'Rationale').fill(reason);
  return change(page, button(dialog, action === 'Publish' ? 'Confirm publish' : 'Confirm retirement'));
}

async function addRule(page, task) {
  const label = task ? 'New task rule' : 'New project rule';
  const name = task ? 'addition' : 'cart';
  await button(instructions(page), label).click();
  const dialog = role(page, 'dialog', label);
  await role(dialog, 'textbox', summaryField).fill(title(name));
  const save = button(dialog, 'Save draft');
  const text = role(dialog, 'textbox', 'Action (Markdown)');
  await text.fill(task ? taskText : projectText);
  assert.ok(await save.isDisabled());
  await role(dialog, 'textbox', 'Rationale').fill('Review the synthetic rule.');
  assert.ok(await save.isDisabled());
  await role(dialog, 'textbox', conditionField).fill('When the task updates this project.');
  if (standardRules) {
    assert.ok(await save.isDisabled());
    const scope=role(dialog,'textbox','Scope of change');
    assert.equal(await scope.getAttribute('maxlength'),'300');
    await scope.fill('  ');
    assert.ok(await save.isDisabled());
    await scope.fill(testScope);
  }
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
  const active = await changePublication(page, row, 'Publish', 'Approved for fixture checks.');
  assertFields(active, { revision: 2, id: draft.id }, 'published');
  await entry(page, name).locator('summary').filter({ hasText: /rev 2 .*published/ }).waitFor();
  return active;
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
    await expectVisibleAfter(summary.click(), exact(row, text));
    assert.ok(!(await row.textContent()).includes(digest.slice(0,12)));
    await button(row, 'Edit draft').click();
    const dialog = role(page, 'dialog', 'Edit draft');
    await dialog.getByText(rationale, {exact:false}).waitFor();
    await dialog.getByText(/Save before switching tabs/).waitFor();
    assert.equal(await role(dialog,'textbox',conditionField).inputValue(),condition);
    if (standardRules) assert.ok((await role(dialog,'textbox','Scope of change').inputValue()).length>0);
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
  await waitForTexts(table, defaultText, 'When working on this project.');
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
  await dismissWithEscape(page, history);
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
  await expectVisibleAfter(paths(page, 'unknown'), exact(instructions(page), 'Rule preview blocked'));
  await assertAbsent(resolved(page), button(page, 'Copy project rules'), button(page, 'Path changes'));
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
    await assertAbsent(prompt(page), button(page, 'Copy prompt'), instructions(page), page.getByRole('dialog'));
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
  await role(dialog, 'textbox', summaryField).fill(title('stale-draft'));
  await role(dialog, 'textbox', 'Action (Markdown)').fill('An obsolete draft.');
  await role(dialog, 'textbox', 'Rationale').fill('This change must be rejected.');
  await role(dialog, 'textbox', conditionField).fill('When editing this task.');
  if (standardRules) await role(dialog,'textbox','Scope of change').fill(testScope);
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
  const response = await accountRequest(library, reviewerIdentity(false), 'POST', { projectId: project, taskId: leaf, paths: [] });
  assert.equal(response.status,200);
  const report=await response.json();
  const {assessment}=report.rules.find(row=>row.active?.title===title('addition'));
  assert.equal(assessment.applies,null);
  const submitted = await pluginPost(process.env.PCP_TEST_PLUGIN, 'rules',
    { session_id: recording, task_id: leaf, run_id: writer, key: assessment.key, applies: true });
  assert.equal(submitted.status,200);
  await button(page,'Refresh library').click();
  const row=await expand(page,'addition');
  await row.getByText('Applies to this task',{exact:true}).waitFor();
  await row.getByText('Temporary session exception',{exact:true}).click();
  await role(row,'combobox','Session').selectOption(recording);
  const approve=button(row,'Approve skipping for this session');
  assert.ok(await approve.isDisabled());
  await role(row,'textbox','Reason for the exception').fill('Isolated browser exception');
  const exception = exact(entry(page,'addition'), '1 session exception');
  await expectVisibleAfter(change(page,approve), exception);
  const decision=await expand(page,'addition');
  await decision.getByText(/Isolated browser exception/).waitFor();
  await change(page,button(decision,'Revoke exception'));
  await (await expand(page,'addition')).getByText('Applies to this task',{exact:true}).waitFor();
  assert.equal(await exception.count(),0);
  const [evidence]=await sql`SELECT revoked_at IS NOT NULL AS ended,approved_by,applies
    FROM rule_session_overrides WHERE session_id=${recording}`;
  assert.deepEqual(evidence,{ended:true,approved_by:'reviewer',applies:false});
  phase = 'separate rule decision, retrieval, plugin receipt and helpful vote';
  const plugin = (path, body) => pluginPost(process.env.PCP_TEST_PLUGIN, path, body);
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
  assertFields(selected, { checked: false, applied: null, reads: 1 }, 'before report');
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

async function checkPromptModes(page, interaction) {
  const guidance = ['Compare with No changed files', 'Copy still includes the full text'];
  const diff = button(page, 'Path changes');
  await help(page, button(page, 'About prompt views'), guidance, interaction);
  assert.equal(await diff.getAttribute('aria-pressed'), 'false');
  if (interaction === 'focus') await help(page, diff, guidance, 'hover');
}

async function linkedPrompt(page, original, sql) {
  phase = 'private task link and exact root-to-leaf prompt copy';
  await promptFor(page, 'root').click();
  await role(page, 'combobox', 'Project for task').selectOption(project);
  await help(page, button(page, 'About project selection'), ['linked project', 'requires confirmation']);
  await button(page, 'Link project').click();
  await expectVisibleAfter(change(page, button(page, 'Confirm link')), button(page, 'Unlink project'));
  await expectVisibleAfter(promptFor(page, 'leaf').click(), exact(page, 'Inherited from ' + title('root') + '.'));
  taskRule = await addRule(page, true);
  for (const name of ['PCP global rules', 'Project rules', 'Task rules']) await role(page, 'region', name).waitFor();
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
  if (standardRules) {
    phase='copy authorized task and project rules as independent drafts';
    await checkProjectCopy(page,sql,{host,project,taskTitle:title('addition'),projectTitle:title('cart'),taskText,projectText,change,taskRule,leaf});
    console.log('Verified project and task copies, independent drafts, scope confirmation and duplicate destination labels.');
  }
  await read(other,null,404,library+'?activity=export&project_id='+project);
  phase = 'activity sorting by triggers, repeated bytes and helpful votes';
  const activity=role(page,'region','Rule activity');
  const sortRules = role(activity,'combobox','Sort rules');
  await button(activity,'Sort by triggered').press('Enter');
  await activity.locator('th[aria-label="Triggered"][aria-sort="descending"]').waitFor();
  assert.equal(await sortRules.inputValue(), 'applies');
  await expectVisibleAfter(sortRules.selectOption('cost'), exact(activity,'0 B repeated').first());
  await expectVisibleAfter(sortRules.selectOption('useful'), exact(activity,'1/1 helpful'));
  phase = 'rule check and application history';
  await button(activity,'History for '+title('addition')).press('Enter');
  const log=role(activity,'region','Access history');
  await waitForTexts(log, '1 of 1 rated helpful', 'In prompt', 'Selected for task',
    'Checked · Applies', 'Reported applied', observation, evidenceText);
  assert.equal(await log.getByRole('time').count(),4);
  assert.equal(await role(log,'link','Test exception').first().getAttribute('href'),'/dashboard?session='+recording);
  phase = 'project defaults and task properties';
  await expectVisibleAfter(picker.selectOption(''), button(activity,'History for '+title('default')));
  assert.equal(await button(activity,'History for '+title('addition')).count(),0);
  await expectVisibleAfter(picker.selectOption(leaf), exact(activity,'Applies'));
  await button(activity,'Properties for '+title('addition')).click();
  await role(page,'region','Rule properties').getByText('Applies to this task',{exact:true}).waitFor();
  phase = 'draft preview for project defaults and a selected task';
  await picker.selectOption('');
  await button(page,'Drafts & preview').click();
  assert.equal(await picker.locator('option').first().textContent(), 'New task defaults');
  await assertAbsent(picker.locator('option[value="' + blocked + '"]'), picker.locator('option[value="' + foreign + '"]'));
  await entry(page, 'default').getByText('Requires decision', {exact:true}).waitFor();
  await entry(page, 'cart').getByText('No matching files', {exact:true}).waitFor();
  await assertAbsent(entry(page, 'mirror'), entry(page, 'addition'));
  await picker.selectOption(leaf);
  const summary = entry(page, 'addition').locator('summary');
  await waitForTexts(summary, 'Applies to task', standardRules ? 'Action · '+taskText : taskText);
  if (standardRules) await waitForTexts(summary, 'Summary · '+title('addition'),
    'Condition · When the task updates this project.', 'Scope of change · '+testScope);
  await entry(page, 'default').getByText('Pending decision', {exact:true}).waitFor();
  await picker.locator('option[value="'+branch+'"]').waitFor({state:'attached'});
  await expectVisibleAfter(picker.selectOption(branch), button(instructions(page), 'New task rule'));
  assert.equal(await entry(page, 'addition').count(), 0);
  await expectVisibleAfter(picker.selectOption(''), button(instructions(page), 'New project rule'));
  assert.equal(await prompt(page).count(), 0);
  phase = 'applied-only tasks and file-specific prompt review';
  await expectVisibleAfter(button(page, 'Task prompts').click(), promptFor(page, 'leaf'));
  await assertAbsent(promptFor(page,'root'), promptFor(page,'branch'), promptFor(page,'private'));
  await expectVisibleAfter(role(page,'checkbox','Show all tasks').check(), promptFor(page,'root'));
  await expectVisibleAfter(promptFor(page, 'leaf').click(), exact(entry(page, 'addition'),'Applies to task'));
  await expectVisibleAfter(paths(page, 'unknown'), exact(page,'Rule preview blocked'));
  assert.equal(await button(page, 'Copy prompt').count(), 0);
  await checkPreview(previewFor(page, 'Task text without project rules'), original);
  await assertAbsent(button(page, 'Copy Rules only'), page.locator('[data-prompt-section="git"]'));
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
  await checkPromptModes(page, 'focus');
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
  await expectVisibleAfter(change(page, button(page, 'Confirm unlink')), button(page, 'Link project'));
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
  await expectVisibleAfter(button(history,'Older version').press('Enter'), current.getByText(/Revision 1 · draft/));
  await expectVisibleAfter(button(history,'Apply').click(), history.getByText(/Apply this revision as a new draft/));
  const restored = await change(page,button(history,'Confirm apply'));
  assertFields(restored, { id: active.id, revision: 3 }, 'restored');
  await row.locator('summary').filter({hasText: 'Draft revision 3'}).waitFor();
  assert.equal(await resolved(page).textContent(), unconditional + '\n\n' + projectText);
  await expand(page, 'cart');
  await button(row, 'Edit draft').click();
  const draft=role(page,'dialog','Edit draft');
  assert.equal(await role(draft,'textbox','Action (Markdown)').inputValue(),projectText);
  assert.equal(await role(draft,'textbox',conditionField).inputValue(),'When the task updates this project.');
  if (standardRules) {
    assert.equal(await role(draft,'textbox',summaryField).inputValue(),title('cart'));
    assert.equal(await role(draft,'textbox','Scope of change').inputValue(),testScope);
  }
  assert.equal(await role(draft,'textbox','Path conditions').inputValue(),'src/**');
  await button(draft,'Cancel').click();
  const retired = await changePublication(page, row, 'Retire', 'End fixture publication.');
  assert.equal(retired.revision, 4);
  await row.locator('summary').filter({hasText: 'retired'}).waitFor();
  assert.equal(await resolved(page).textContent(), unconditional);
  await expectVisibleAfter(button(page, 'Path changes').click(), exact(page,'These paths add no instructions.'));
  await button(page, 'All rules').click();
  assert.equal(await resolved(page).textContent(), unconditional);

  phase = 'concurrent revision from a second personal session';
  await expand(page, 'cart');
  await button(row, 'Create draft').click();
  const pending = role(page, 'dialog', 'Edit draft');
  await role(pending, 'textbox', 'Rationale').fill('Old revision');
  const newer = await accountRequest(library, reviewerIdentity(true), 'PUT', {
    action: 'save', projectId: project, taskId: null, revision: 4, id: active.id,
    title: title('cart'), text: 'Concurrent changes retained.', condition: 'When reviewing concurrent work.',
    ...(standardRules ? {changeScope:testScope} : {}),
    paths: [], rationale: 'Separate browser session.',
  }, 7000);
  assert.equal(newer.status, 200);
  assert.equal((await newer.json()).revision, 5);
  await change(page, button(pending, 'Save draft'), 409);
  await page.getByText(/rule or its scope changed/).waitFor();
  await assertAbsent(page.getByRole('dialog'), resolved(page));
  await button(page, 'Reload rules').click();
  await projectOption(page).click();
  await button(page,'Drafts & preview').click();
  await expectVisibleAfter(expand(page, 'cart'), exact(row,'Concurrent changes retained.'));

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
  await assertAbsent(resolved(page), page.getByText(mirrorText, {exact: true}));
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await role(page, 'region', 'Your projects').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
}

async function checkGlobal(page,sql) {
  phase='private PCP global rule lifecycle on an unlinked task';
  await button(page,'PCP global').click();
  const settings=role(page,'region','PCP global settings');
  await button(settings,'New global rule').click();
  const dialog=role(page,'dialog','New global rule');
  await role(dialog,'textbox',summaryField).fill(title('global'));
  await role(dialog,'textbox',conditionField).fill('When working with a synthetic fixture.');
  if (standardRules) await role(dialog,'textbox','Scope of change').fill(testScope);
  await role(dialog,'textbox','Action (Markdown)').fill('Use an isolated fixture.');
  await role(dialog,'textbox','Rationale').fill('Review across unlinked tasks.');
  const draft=await change(page,button(dialog,'Save draft'));
  globalRule=draft.id;
  const row=await expand(page,'global');
  await changePublication(page, row, 'Publish', 'Use for every test task.');
  await settings.getByText(/Rules · 1 published/).waitFor();
  assert.equal((await read(other,null,200,library)).global.published,0);
  phase='owner task grouping configuration and reset';
  await checkGrouping(page,sql,{root,globalRule,change});
  if (standardRules) {
    phase='copy global rules into a project for review';
    await checkGlobalCopy(page,sql,{host,project,name:title('global'),change});
  }
  phase='global conditions for an explicitly opened task';
  await page.goto(host+'/rules?task_id='+leaf);
  await role(page,'region','PCP global rules').getByText(title('global'),{exact:false}).first().waitFor();
  assert.equal(await role(page,'combobox','Project for task').inputValue(),'pcp:global');
  assert.ok((await prompt(page).textContent()).includes('Use an isolated fixture.'));
  await button(page,'PCP global').click();
  await changePublication(page, await expand(page, 'global'), 'Retire', 'End the private fixture.');
  await settings.getByText(/Rules · 0 published/).waitFor();
}

async function checkSessionHistory(page) {
  phase='session checks, timeline filters, task links and responsive layout';
  await button(page,'Session activity').click();
  await role(page,'searchbox','Find task or session').fill(title('leaf'));
  if (refreshedCounts && page.viewportSize().width<500) {
    await touchTargets(role(page,'checkbox','Show all sessions').locator('..'));
  }
  await page.getByRole('button',{name:/Test exception/}).click();
  const panel=role(page,'region','Session rule activity');
  await waitForTexts(panel, observation, evidenceText);
  await help(page,button(panel,'About rule evidence'),['A receipt confirms delivery','Missing evidence stays unconfirmed'],
    page.viewportSize().width<500 ? 'tap' : 'focus');
  await role(panel,'combobox','Filter rule scope').selectOption('task');
  await role(panel,'combobox','Filter rule project').selectOption(project);
  await expectVisibleAfter(role(panel,'combobox','Filter events').selectOption('reports'), exact(panel,evidenceText));
  assert.equal(await panel.getByText(observation,{exact:true}).count(),0);
  await expectVisibleAfter(exact(panel,'Condition and scope').click(), role(panel,'link','Defining task'));
  await fitsScreen(page);
  await button(panel,'Current rules').click();
  await waitForTexts(panel, 'Checked here', 'Reported applied');
  await panel.getByText('Checked here',{exact:true}).click();
  await waitForTexts(panel, evidenceText, observation);
  await fitsScreen(page);
  if (page.viewportSize().width<500) {
    await role(panel,'link','Open session').click();
    const modes = role(page,'group','Recording mode');
    const selected = modes.locator('[aria-pressed="true"]');
    const before = await selected.innerText();
    await help(page, button(modes,'About Recording mode'), ['redact secrets','including credentials','read-only'], 'tap');
    assert.equal(await selected.innerText(), before);
    const opener=button(page,'Session history');
    const history=role(page,'dialog','Session history');
    await expectVisibleAfter(opener.click(), exact(history,'Checked here'));
    await expectVisibleAfter(button(history,'Timeline').click(), exact(history,evidenceText));
    await fitsScreen(page);

    phase='nested history Escape and focus restoration';
    const trigger=button(history,'Task description history');
    await trigger.press('Enter');
    const description=role(page,'dialog','Task description history');
    const focused=page.locator(':focus');
    await role(description,'region','Versions, newest first').and(focused).waitFor();
    await page.keyboard.press('Shift+Tab');
    await button(description,'Cancel').and(focused).waitFor();
    await dismissWithEscape(page,description);
    await trigger.and(focused).waitFor();
    await history.getByText(evidenceText,{exact:true}).waitFor();
    await dismissWithEscape(page,history);
    await opener.and(focused).waitFor();
  }
}

async function verify(browser, sql) {
  phase = 'account-specific delivery';
  for (const [user,enabled] of [[owner,true],[other,false]]) {
    const catalog = await read(user, null, 200, library);
    assert.equal(catalog.delivery, enabled);
    assert.ok(!JSON.stringify(catalog).includes(hash('reviewer')));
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
  const showAll=role(page,'checkbox','Show all tasks');
  await expectVisibleAfter(button(page, 'Task prompts').press('Enter'), showAll);
  assert.ok(!(await showAll.isChecked()));
  await assertAbsent(promptFor(page,'leaf'), promptFor(page,'root'));
  await expectVisibleAfter(showAll.check(), button(page, 'View prompt for ' + title('sibling') + ' 43'));
  await button(page, 'Collapse ' + title('root')).press('Enter');
  assert.equal(await promptFor(page, 'leaf').count(), 0);
  await button(page, 'Expand ' + title('root')).press('Enter');
  await expectVisibleAfter(promptFor(page, 'root').press('Enter'), prompt(page));
  assert.ok((await prompt(page).innerText()).includes(goal));
  assert.ok(!(await prompt(page).innerText()).includes('Generated context'));
  await expectVisibleAfter(promptFor(page, 'leaf').press('Enter'), page.getByText('Last line.', {exact:false}).first());
  await checkPreview(prompt(page), result.text);
  assert.equal(await prompt(page).locator('strong').count(), 0);
  await checkCopy(page, 'Copy prompt', result.text);
  await prompt(page).press('Escape');
  assert.ok(await promptFor(page, 'leaf').evaluate(element => element === document.activeElement));
  await linkedPrompt(page, result.text, sql);

  phase = 'filter and policy revalidation';
  const search = role(page, 'searchbox', 'Filter tasks');
  await expectVisibleAfter(search.fill(title('leaf')), promptFor(page, 'leaf'), button(page, 'Collapse ' + title('branch')));
  assert.equal(await promptFor(page, 'private').count(), 0);
  await search.fill('');
  await expectVisibleAfter(promptFor(page, 'private').click(), page.getByText('Task sharing is off.', {exact:false}));
  await assertAbsent(prompt(page), button(page, 'Copy prompt'));
  await expectVisibleAfter(promptFor(page, 'leaf').click(), prompt(page));
  await sql`INSERT INTO task_context_policies(task_id,owner_user_id,instance_ids,enabled,revision)
    VALUES (${branch},'reviewer','["fixture"]',true,7)`;
  await expectVisibleAfter(button(page, 'Refresh library').click(), button(page, 'Reload task and prompt'));
  await assertAbsent(prompt(page), button(page, 'Copy prompt'));
  await button(page, 'Reload task and prompt').click();
  await page.getByText('Approved connections only · policy rev 7', { exact: false }).click();
  await page.getByText('This preview follows the nearest configured sharing policy.', { exact: false }).waitFor();
  const restricted = await read(owner, leaf);
  assert.deepEqual(restricted.sources.map(s => s.id), [branch, leaf]);
  assert.ok(!restricted.text.includes(goal));
  await checkPreview(prompt(page), restricted.text);
  await checkCopy(page, 'Copy prompt', restricted.text);
  assert.equal(await page.getByText('Preview ready', { exact: true }).count(), 0);
  await help(page, button(page, 'About the example'), ['sample files', 'leaves your prompts unchanged']);
  await expectVisibleAfter(button(page, 'Path and budget example').click(), exact(page, 'Preview ready'));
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
  if (standardRules) {
    await role(create,'textbox',summaryField).fill(title('prompt'));
    await role(create,'textbox','Scope of change').fill(testScope);
  }
  await role(create, 'textbox', conditionField).fill(condition);
  await role(create, 'textbox', 'Action (Markdown)').fill(instruction);
  await role(create, 'textbox', 'Rationale').fill('Project default');
  await change(page, button(create,'Save draft'));
  await changePublication(page, projectPrompt, 'Publish', 'Use these defaults.', 'project prompt');
  await projectPrompt.getByText(condition, {exact:false}).waitFor();
  await projectPrompt.getByText(instruction, {exact:true}).waitFor();
  await button(projectPrompt, 'Edit project prompt').click();
  const edit = role(page,'dialog','Edit draft');
  if (standardRules) {
    assert.equal(await role(edit,'textbox',summaryField).inputValue(),title('prompt'));
    assert.equal(await role(edit,'textbox','Scope of change').inputValue(),testScope);
  }
  await role(edit, 'textbox', 'Action (Markdown)').fill('Unpublished instructions.');
  await role(edit, 'textbox', 'Rationale').fill('Review the alternative.');
  await expectVisibleAfter(change(page, button(edit,'Save draft')), exact(projectPrompt,instruction));
  assert.ok(!(await projectPrompt.innerText()).includes('Unpublished instructions.'));
  assert.ok(!(await resolved(page).innerText()).includes('Unpublished instructions.'));
  await changePublication(page, projectPrompt, 'Retire', 'End this check.', 'project prompt');
  await projectPrompt.getByText('Retired · revision 4', {exact:true}).waitFor();
  assert.ok(!(await resolved(page).innerText()).includes(instruction));
  phase = 'paginated Markdown rule table, page size and complete multi-page export';
  await checkPagination(page,sql,{host,project,change});
  await page.context().close();

  phase = '320px access history paging and touch targets';
  // The first 21 sibling tasks fill one history page and leave one older decision.
  await sql`INSERT INTO rule_task_projects(owner_id,task_id,project_id,repository)
    SELECT 'reviewer',${key('sibling-')}::text||n,${project},${repository} FROM generate_series(1,21) AS s(n)`;
  await sql`INSERT INTO rule_task_decisions(owner_id,task_id,node_id,revision,scope_hash,applies,decided_at)
    SELECT 'reviewer',${key('sibling-')}::text||n,${defaults},1,lpad(n::text,64,'0'),false,now()-n*interval '1 minute'
    FROM generate_series(1,21) AS s(n)`;
  const phone = await open(browser, true);
  await phone.setViewportSize({width: 320, height: 680});
  await fitsScreen(phone);
  await button(phone, 'Choose project').tap();
  await projectOption(phone).tap();
  await phone.waitForURL(host + '/rules?project_id=' + project);
  const history = region(phone,'Access history');
  const pager = role(history,'navigation','Access history pages');
  const newer = button(pager,'Newer'), older = button(pager,'Older');
  const newest = role(history,'link',title('sibling')+' 1'), oldest = role(history,'link',title('sibling')+' 21');
  await expectVisibleAfter(button(phone,'History for '+title('default')).tap(), newest, older);
  await touchTargets(newer,older);
  await fitsHorizontally(pager);
  assert.ok(await newer.isDisabled());
  await expectVisibleAfter(older.tap(), oldest, exact(pager,'Page 2'));
  assert.ok(await older.isDisabled());
  await assertAbsent(newest);
  await expectVisibleAfter(newer.tap(), newest, exact(pager,'Page 1'));
  await assertAbsent(oldest);
  await fitsScreen(phone);
  phase = 'phone prompt and return focus';
  await expectVisibleAfter(button(phone,'Properties for '+title('default')).tap(), region(phone,'Rule properties'));
  await fitsScreen(phone);
  await expectVisibleAfter(button(phone,'Drafts & preview').tap(), entry(phone, 'default').locator('summary'));
  assert.equal(await button(phone, 'Choose project').getAttribute('aria-expanded'), 'false');
  await help(phone, button(phone, 'About path preview'), ['Specific files', 'docs/setup.md'], 'tap');
  await expand(phone, 'default');
  await distinguishDrafts(phone);
  await paths(phone, 'files');
  await checkPromptModes(phone, 'tap');
  await paths(phone, 'defaults');
  await button(phone, 'Path changes').waitFor({state:'detached'});
  phase = 'phone draft editing';
  await fitsScreen(phone);
  const mobileEditor = role(phone, 'dialog', 'New project rule');
  await expectVisibleAfter(button(instructions(phone), 'New project rule').tap(), mobileEditor);
  assert.ok(await mobileEditor.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button(mobileEditor, 'Cancel').tap();
  await button(phone, 'Task prompts').tap();
  if (openDrafts) await touchTargets(button(phone,'Refresh tasks and prompt'),
    role(phone,'checkbox','Show all tasks').locator('..'));
  await role(phone,'checkbox','Show all tasks').check();
  await expectVisibleAfter(promptFor(phone, 'leaf').tap(), prompt(phone));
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
  await fitsScreen(phone);
  await button(phone, 'Close prompt').tap();
  assert.ok(await promptFor(phone, 'leaf').evaluate(element => element === document.activeElement));
  await phone.goto(host + '/rules?task_id=' + encodeURIComponent(leaf));
  await checkPreview(prompt(phone), restricted.text);
  await checkCopy(phone, 'Copy prompt', restricted.text);
  await assertAbsent(phone.locator('[data-prompt-section="git"],[data-prompt-section="shared"]'), button(phone, 'Copy to draft'));
  await fitsScreen(phone);
  assert.deepEqual(errors, []);
}

async function main() {
  assert.ok(owner && other && process.env.PCP_UI_CSRF && process.env.PCP_PHONE_CSRF && process.env.PCP_PHONE_SESSION);
  await browserScenario({
    healthTimeout: 5000, notices: true, seed, verify,
    async cleanup(sql) {
      await sql`DELETE FROM events WHERE session_id=${recording} AND action='context.usage'`;
      await sql`DELETE FROM sessions WHERE id=${recording} AND owner_user_id='reviewer'`;
      await sql`DELETE FROM projects WHERE id=${project} AND owner_user_id='reviewer'`;
      if (globalRule) await sql`DELETE FROM rule_nodes WHERE id=${globalRule} AND owner_id='reviewer' AND project_id IS NULL`;
      await sql`DELETE FROM rule_bodies b WHERE owner_id='reviewer'
        AND digest IN (${mirrorHash},${sharedHash},${defaultHash},${alternatives[0].digest},${alternatives[1].digest})
        AND NOT EXISTS (SELECT 1 FROM rule_revisions r WHERE r.owner_id=b.owner_id AND r.digest=b.digest)`;
      await sql`DELETE FROM tasks WHERE id IN (${root}, ${foreign})`;
    },
  });
  console.log('Verified private Rules, per-account delivery, conditional Markdown, export, pagination, grouping, draft lifecycle, project links, full prompt copies, hidden tabs, keyboard and mobile.');
}

main().catch(error => failCheck('Rules browser verification', phase, error.name, error.code));
