import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  host, browserScenario, signedPage, fixturePage, waitForResponse, expectResponse, failCheck,
  role, button, region, text, help, waitForTexts, assertAbsent, assertFields, fitsHorizontally,
  expectVisibleAfter, expectHiddenAfter,
} from './browser_fixture.mjs';

const {PCP_UI_SESSION: session, PCP_UI_CSRF: csrf} = process.env;
const tag = randomUUID();
const id = 'tsk_checklist_'+tag;
const closed = id+'_closed';
const project = 'prj_checklist_'+tag;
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

const field = page => role(page,'textbox','Description');
const rules = page => role(page,'link','View task rules');
const files = page => role(page,'link','View task files');
const filePath = '/artifacts?task_id='+encodeURIComponent(id);
const panel = page => role(page,'region','Task description');

function open(browser, phone) {
  return signedPage(browser, errorNames, { session, csrf }, phone ? { mobile: true, colorScheme: 'dark' } : { height: 800 });
}

async function counts(page,open,finished) {
  const status = role(panel(page),'status','Action items');
  await waitForTexts(status, open+' open', finished+' finished');
  assert.equal(await field(page).getAttribute('aria-describedby'),await status.getAttribute('id'));
}

async function full(page,value) {
  await button(panel(page),'Collapse description').waitFor();
  assert.equal(await field(page).inputValue(),value);
  await page.waitForFunction(() => {
    const el = document.querySelector('section[aria-label="Task description"] textarea');
    return el && el.clientHeight>120 && el.scrollHeight<=el.clientHeight+1 && el.scrollWidth<=el.clientWidth+1;
  });
  await fitsHorizontally(panel(page));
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

async function concurrentEdits(browser,sql) {
  phase = 'two editors start with the same description';
  const first = await open(browser,false);
  const second = await fixturePage(first.context(), errorNames);
  await Promise.all([first.goto(task),second.goto(task)]);
  await Promise.all([full(first,updated),full(second,updated)]);
  const endpoint = host+'/api/v1/tasks/'+id;
  const writes = [];
  for (const page of [first,second]) page.on('request',request => {
    if (request.url()===endpoint && request.method()==='PATCH') writes.push(request.postDataJSON());
  });
  const merge = page => button(panel(page),'Save merged description');
  async function save(page,value,base,conflicting,reviewed=false) {
    await field(page).fill(value);
    const result = waitForResponse(page, 'PATCH', endpoint);
    if (reviewed) await merge(page).click();
    else await field(page).press('Tab');
    const response = await result;
    assert.deepEqual(response.request().postDataJSON(),{description:value,expected_description:base});
    assert.equal(response.status(),conflicting ? 409 : 200);
    if (conflicting) {
      const data = await response.json();
      assertFields(data, { code: 'TASK_DESCRIPTION_CONFLICT', current_description: conflicting });
      await panel(page).getByRole('alert').filter({hasText:'autosave is paused'}).waitFor();
      await page.waitForFunction(text =>
        document.querySelector('pre[aria-label="Saved description"]')?.textContent === text, conflicting);
      assert.ok(await merge(page).isDisabled());
    } else {
      await page.getByText('Description updated.',{exact:true}).waitFor();
      await panel(page).getByRole('alert').waitFor({state:'hidden'});
    }
    await panel(page).locator('textarea[aria-busy="false"]').waitFor();
    await full(page,value);
    const [stored] = await sql`SELECT description,completed FROM tasks WHERE id=${id} AND owner_user_id='reviewer'`;
    assertFields(stored, { description: conflicting ?? value, completed: false });
  }

  phase = 'a stale tab keeps its draft and displays the latest saved checklist';
  const remote = updated+'\n[x] First tab';
  const local = updated+'\n[ ] Second tab';
  await save(first,remote,updated);
  await save(second,local,updated,remote);
  const combined = remote+'\n[ ] Second tab';
  await field(second).fill(combined);
  await field(second).press('Tab');
  assert.equal(writes.length,2);

  phase = 'another write during reconciliation requires a second review';
  const newer = remote+'\n[x] First tab again';
  await save(first,newer,remote);
  await save(second,combined,remote,newer,true);
  const resolved = newer+'\n[ ] Second tab';
  await save(second,resolved,newer,undefined,true);
  assert.equal(writes.length,5);

  phase = 'discarding a stale draft accepts the saved text without writing it';
  await save(first,newer+'\n[ ] Discard me',newer,resolved);
  await expectHiddenAfter(button(panel(first),'Discard draft and use saved description').click(), panel(first).getByRole('alert'));
  await full(first,resolved);
  await field(first).press('Tab');
  assert.equal(writes.length,6);
  await first.context().close();
}

async function verifySessionPages(page) {
  phase = 'keyboard navigation between linked sessions preserves column widths';
  const table = role(region(page,'Scrollable task sessions'),'table','Task sessions');
  const pages = role(page,'navigation','Task session pages');
  const handle = role(table,'separator','Resize Name column');
  await role(page,'heading','Sessions (51)').waitFor();
  await role(table,'rowheader','Session 51').waitFor();
  assert.equal(await table.getByRole('rowheader').count(),25);
  await pagingTargets(pages,false,button(page,'Copy task ID'));
  const wider = Number(await handle.getAttribute('aria-valuenow')) + 8;
  await expectVisibleAfter(handle.press('ArrowRight'), handle.and(page.locator('[aria-valuenow="'+wider+'"]')));
  for (const [action,first] of [['Next',26],['Last',1],['Previous',26],['First',51]]) {
    await expectVisibleAfter(button(pages,action+' page').press('Enter'), role(table,'rowheader','Session '+first));
    assert.equal(await table.getByRole('rowheader').count(),first === 1 ? 1 : 25);
    assert.equal(await handle.getAttribute('aria-valuenow'),String(wider));
  }
  await handle.press('Home');
}

async function touchTargets(...controls) {
  for (const control of controls) {
    const box = await control.boundingBox();
    assert.ok(box && box.height >= 44 && box.width >= 44, String(control));
  }
}

async function pagingTargets(pages, phone, ...adjacent) {
  const controls = ['First','Previous','Next','Last'].map(name => button(pages,name+' page'));
  await fitsHorizontally(pages);
  if (phone) return touchTargets(...controls,...adjacent);
  for (const control of [...controls,...adjacent]) {
    const box = await control.boundingBox();
    assert.ok(box && box.height > 0 && box.height < 44, 'Expected compact desktop control '+control);
  }
}

async function verifySessionCards(scope, phone) {
  phase = 'linked session cards in the ' + (phone ? '320px phone page' : 'desktop task drawer');
  const list = role(scope,'list','Task sessions');
  const cards = list.getByRole('listitem');
  const first = cards.first();
  await role(first,'heading','Session 51').waitFor();
  await assertAbsent(role(scope,'table','Task sessions'), region(scope,'Scrollable task sessions'));
  assert.equal(await cards.count(),25);
  const view = role(first,'link','View session');
  const access = button(first,'Temporary access link');
  const unlink = button(first,'Unlink session');
  const toggle = first.locator('summary');
  assert.equal(await view.getAttribute('href'),'/dashboard?session='+closed+'_51');
  assert.equal(await view.getAttribute('target'),'_blank');
  await touchTargets(view,access,unlink,toggle);
  const pages = role(scope,'navigation','Task session pages');
  const copy = button(scope,'Copy task ID');
  await pagingTargets(pages,phone,copy);
  if (phone) {
    await copy.tap();
    await scope.waitForFunction(expected => window.copiedLink === expected,closed);
  }
  const show = () => phone ? toggle.tap() : toggle.press('Enter');
  const identifier = text(first,closed+'_51');
  await expectVisibleAfter(show(),identifier,text(first,'Hosted machine'),text(first,'Last sync'));
  await fitsHorizontally(list);
  await fitsHorizontally(first);
  await expectHiddenAfter(show(),identifier);
  if (phone) {
    await waitForTexts(first,'Project mismatch','Sync: failed');
    await button(first,'About Sync error').waitFor();
    const chat = cards.nth(1);
    await text(chat,'ChatGPT Web').waitFor();
    const resume = role(chat,'link','Resume in ChatGPT');
    assert.equal(await resume.getAttribute('href'),'https://chatgpt.com/c/'+tag);
    assert.equal(await resume.getAttribute('rel'),'noopener noreferrer');
    await assertAbsent(text(chat,'Sync: never'), text(chat,'Last sync'));
    await fitsHorizontally(chat);
    const session = closed+'_51';
    const link = host+'/api/v1/sessions/'+session+'/access-code';
    const remove = host+'/api/v1/tasks/'+closed+'/sessions/'+session;
    // Exercise the actual handlers without issuing a credential or removing the fixture.
    await scope.route(link,route=>route.fulfill({json:{url:host+'/fixture-link'}}));
    await scope.route(remove,route=>route.fulfill({json:{success:true}}));
    await expectResponse(scope,'POST',link,200,()=>access.tap());
    await scope.waitForFunction(url=>window.copiedLink===url,host+'/fixture-link');
    await expectResponse(scope,'DELETE',remove,200,()=>unlink.tap());
    await text(scope,'Session unlinked.').waitFor();
  }
  const last = button(pages,'Last page');
  await expectVisibleAfter(phone ? last.tap() : last.press('Enter'), role(first,'heading','Session 1'));
  assert.equal(await cards.count(),1);
  await fitsHorizontally(list);
}

async function verifyProjectAssignment(page) {
  phase = 'task detail keeps the project selection until the server confirms it';
  const section = role(page,'heading','Projects').locator('..');
  const endpoint = host+'/api/v1/tasks/'+closed+'/projects';
  const save = () => expectResponse(page,'PATCH',endpoint,200,() => button(section,'Save').click());
  const failed = page.getByText('The server did not confirm the selected projects.',{exact:false});
  const saved = text(page,'Projects updated.');
  await button(section,'Edit').click();
  const selected = role(section,'checkbox',project);
  await selected.check();
  await role(section,'combobox','Primary project').selectOption(project);
  for (const json of [{success:true}, {success:true,project_ids:['other']}]) {
    await page.route(endpoint, route => route.fulfill({json}), {times:1});
    await expectVisibleAfter(save(), failed);
    await assertAbsent(saved);
    assert.ok(await selected.isChecked());
  }
  const response = await save();
  assert.deepEqual(response.request().postDataJSON(),{project_ids:[project],primary_project_id:project});
  await button(section,'Edit').waitFor();
  await saved.waitFor();
  await text(section,project).waitFor();
  await assertAbsent(failed);
}

async function dragRight(page,handle) {
  await handle.scrollIntoViewIfNeeded();
  const bounds = await handle.boundingBox();
  const x = bounds.x+bounds.width/2, y = bounds.y+bounds.height/2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+32,y);
  await page.mouse.up();
}

async function verifyBoardCards(page) {
  phase = '320px board controls and session disclosure keep the task drawer closed';
  const card = page.locator('[data-board-task="'+closed+'"]');
  const summary = card.locator('summary');
  const explanation = text(card,'Only sessions linked directly to this task are counted.');
  const handle = role(page,'separator','Resize Project column').first();
  const drawer = role(page,'complementary','Task detail panel');
  const priority = button(card,'Set priority');
  await expectVisibleAfter(page.goto(host+'/projects'),summary);
  await assertAbsent(handle,drawer);
  await touchTargets(summary,priority,button(card,'Mark complete'),button(card,name+' restricted'),
    button(card,'Copy task ID'),button(card,'Rename task'),button(card,'Due'),button(card,project));
  assert.match(await summary.innerText(),/51 sessions/);
  await expectVisibleAfter(summary.tap(),explanation);
  await fitsHorizontally(card);
  await assertAbsent(drawer);
  await expectHiddenAfter(summary.press('Space'),explanation);

  phase = 'priority picker supports keyboard dismissal and tabbing out';
  const empty = button(card,'Empty');
  await expectVisibleAfter(priority.tap(),empty);
  await touchTargets(empty,button(card,'P3'));
  assert.equal(await empty.getAttribute('aria-pressed'),'true');
  await expectVisibleAfter(priority.press('Tab'),empty.and(page.locator(':focus')));
  await expectHiddenAfter(page.keyboard.press('Escape'),empty);
  await priority.and(page.locator(':focus')).waitFor();
  await expectVisibleAfter(priority.press('Enter'),empty);
  await expectHiddenAfter(priority.press('Shift+Tab'),empty);
  await button(card,'Due').and(page.locator(':focus')).waitFor();
  await assertAbsent(drawer);

  phase = 'board cards give way to desktop column controls at 1024px';
  await expectVisibleAfter(page.setViewportSize({width:1024,height:740}),handle);
  await summary.waitFor({state:'hidden'});
  await expectVisibleAfter(page.setViewportSize({width:320,height:740}),summary);
  await assertAbsent(handle);
  await fitsHorizontally(card);
}

async function verifyBoardSorting(page) {
  const by = role(page,'combobox','Sort by');
  const direction = role(page,'combobox','Sort direction');
  await by.waitFor();
  assert.deepEqual(await by.locator('option').evaluateAll(options => options.map(option => option.value)),
    ['category','project','name','priority','progress','updated','created','started']);
  async function check(key,dir) {
    assert.equal(page.url(),host+'/projects?sort='+key+'&dir='+dir);
    assert.equal(await by.inputValue(),key);
    assert.equal(await direction.inputValue(),dir);
  }
  await check('started','asc');
  const description = 'Each branch uses its earliest visible activity';
  assert.equal(await page.getByText(description, {exact: false}).count(), 0);
  await help(page, button(page,'About First activity'), [description]);

  phase = 'keyboard and mouse resizing preserve board sort';
  const handle = role(page,'separator','Resize Project column').first();
  const initial = Number(await handle.getAttribute('aria-valuenow'));
  const width = n => handle.and(page.locator('[aria-valuenow="'+n+'"]'));
  await expectVisibleAfter(handle.press('ArrowRight'), width(initial+8));
  await expectVisibleAfter(dragRight(page,handle), width(initial+40));
  await check('started','asc');

  phase = 'board headings and sort selectors share the URL and request';
  async function change(key,dir,action) {
    await expectResponse(page,'GET',host+'/api/v1/tasks?sort='+key+'&dir='+dir,200,action);
    await check(key,dir);
  }
  const taskHeading = button(page,'Sort by task').first();
  await change('updated','desc',() => by.selectOption('updated'));
  await change('name','desc',() => taskHeading.click());
  await change('name','asc',() => taskHeading.press('Enter'));
  await change('priority','asc',() => button(page,'Sort by urgent').first().click());
  await change('priority','desc',() => direction.selectOption('desc'));
  await change('started','asc',() => by.selectOption('started'));
  await width(initial+40).waitFor();
  await expectVisibleAfter(handle.press('Home'), width(initial));
}

async function verifyBoardPages(page, sorted, phone) {
  phase = 'independent active and archived task pages on '+(phone ? 'phone' : 'desktop');
  const source = sorted.tasks.find(t => t.id === id);
  const tasks = Array.from({length:62}, (_,i) => ({
    ...source, id: 'tsk_paging_'+i, title: 'Paging fixture '+(i+1), parent_id: null, completed: i>=31,
  }));
  const list = host+'/api/v1/tasks?sort=started&dir=asc';
  await page.route(list, route => route.fulfill({json:{...sorted,tasks}}));
  const activePages = role(page,'navigation','Active task pages');
  const archived = page.locator('details').filter({hasText:'Archived (31)'});
  const archivedPages = role(archived,'navigation','Archived task pages');
  const summary = archived.locator(':scope > summary');
  const fixture = n => button(n > 31 ? archived : page,'Paging fixture '+n);
  const activate = control => phone ? control.tap() : control.click();
  await expectVisibleAfter(phone ? page.goto(host+'/projects?sort=started&dir=asc') : page.reload(), fixture(1));
  await pagingTargets(activePages,phone,summary);
  await expectVisibleAfter(activate(button(activePages,'Next page')), fixture(31));
  await expectVisibleAfter(activate(summary), fixture(32));
  await pagingTargets(archivedPages,phone);
  await expectVisibleAfter(activate(button(archivedPages,'Next page')), fixture(62));
  assert.equal(await fixture(31).count(),1);
  await expectVisibleAfter(activate(button(activePages,'Previous page')), fixture(1));
  assert.equal(await fixture(62).count(),1);
  await page.unroute(list);
}

async function verifyChecklist(browser,sql) {
  const page = await open(browser,false);
  let writes = 0;
  const launchRequests = [];
  const privateReads = [];
  page.on('request',request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/v1/artifacts/tasks')) privateReads.push(url.pathname);
    if (url.port === '17643' || url.pathname.endsWith('/launch') || url.pathname.endsWith('/task-launch'))
      launchRequests.push(url.pathname);
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {value:{writeText:async value => {window.copiedTask = value;}}});
  });
  page.on('request',request => {
    if (request.url()===host+'/api/v1/tasks/'+id && request.method()==='PATCH') writes++;
  });
  phase = 'checklist disclosure and Rules eligibility';
  await page.goto(task);
  await full(page,description);
  assert.equal(await page.locator('a[href^="codex:"]').count(),0);
  await button(page,'Copy task ID').click();
  assert.equal(await page.evaluate(() => window.copiedTask),id);
  await counts(page,3,2);
  assert.equal(await rules(page).getAttribute('href'),rulePath);
  assert.equal(await files(page).getAttribute('href'),filePath);
  assert.equal(await files(page).getAttribute('target'),'_blank');
  assert.deepEqual(privateReads,[]);
  const [folder] = await Promise.all([page.waitForEvent('popup'),files(page).click()]);
  await folder.waitForURL(host+filePath);
  await button(folder,'New file').waitFor();
  await folder.getByText('No attachments on this task.',{exact:true}).waitFor();
  await folder.close();
  await toggle(page);
  await full(page,description);
  assert.equal(writes,0);

  phase = 'editing and saving just the description on blur';
  await field(page).fill(updated);
  await counts(page,2,3);
  assert.equal(writes,0);
  const patch = await expectResponse(page, 'PATCH', host + '/api/v1/tasks/' + id, 200, () => field(page).press('Tab'));
  assert.deepEqual(patch.request().postDataJSON(),{description:updated,expected_description:description});
  await page.getByText('Description updated.',{exact:true}).waitFor();
  await panel(page).locator('textarea[aria-busy="false"]').waitFor();
  await full(page,updated);
  await field(page).focus();
  await field(page).press('Tab');
  assert.equal(writes,1);
  const [saved] = await sql`SELECT description,completed FROM tasks WHERE id=${id} AND owner_user_id='reviewer'`;
  assertFields(saved, { description: updated, completed: false });

  phase = 'corresponding effective task prompt';
  await rules(page).click();
  await page.waitForURL(host+rulePath);
  await page.getByRole('button',{name:'View prompt for '+name,exact:true,pressed:true}).waitFor();
  const prompt = page.locator('[role="region"][aria-label="Full ContextShare task prompt"]');
  const brief = prompt.locator('[data-prompt-section="brief"]');
  await brief.waitFor();
  assert.equal(await brief.count(),1);
  assert.ok((await brief.textContent()).includes('Review first item'));
  assert.equal(await brief.locator('[data-markdown="plain"]').count(),0);
  await button(page,'Copy prompt').click();
  assert.ok((await page.evaluate(() => window.copiedTask)).includes(updated));

  phase = 'board drawer and task switching';
  await page.goto(host+'/projects');
  const drawer = role(page,'complementary','Task detail panel');
  await expectVisibleAfter(button(page,name).click(), drawer);
  await full(page,updated);
  await counts(drawer,2,3);
  assert.equal(await rules(drawer).getAttribute('href'),rulePath);
  assert.equal(await files(drawer).getAttribute('href'),filePath);
  assert.deepEqual(launchRequests,[]);
  await expectHiddenAfter(button(drawer,'Close task detail').click(), drawer);
  await expectVisibleAfter(button(page,name+' restricted').click(), drawer);
  await verifySessionCards(drawer,false);
  await expectHiddenAfter(button(drawer,'Close task detail').click(), drawer);

  phase = 'chronological Projects bookmark';
  const chronological = page.waitForResponse(r => r.url() === host+'/api/v1/tasks?sort=started&dir=asc');
  await page.goto(host+'/projects?sort=started&dir=asc');
  const sorted = await (await chronological).json();
  assert.ok(sorted.tasks.find(t => t.id === id)?.first_activity_at);
  await verifyBoardSorting(page);

  await verifyBoardPages(page,sorted,false);

  phase = 'restricted task with no rule access';
  const denied = page.waitForResponse(r => r.request().method()==='HEAD' &&
    r.url()===host+'/api/v1/rules/library?task_id='+closed);
  await expectVisibleAfter(page.goto(host+'/tasks/'+closed), field(page));
  assert.equal((await denied).status(),404);
  await assertAbsent(rules(page), role(panel(page),'status','Action items'), button(page,'Collapse description'));
  await verifySessionPages(page);
  await verifyProjectAssignment(page);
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
    const artifacts = json.components.find(c => c.id==='contextartifacts');
    artifacts.preferred = artifacts.enabled = false;
    settings++;
    await route.fulfill({response,json});
  });
  await phone.goto(task);
  await full(phone,updated);
  await toggle(phone,true);
  await full(phone,updated);
  await counts(phone,2,3);
  assert.ok(settings>0);
  await assertAbsent(rules(phone), files(phone));
  assert.equal(heads,0);
  await phone.addInitScript(() => {
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.copiedLink=value;}}});
  });
  await phone.route(host+'/api/v1/tasks/'+closed+'?session_page=1',async route=>{
    const response = await route.fetch();
    const json = await response.json();
    Object.assign(json.sessions[0],{health:'drift',hosted_machine:'device'.repeat(24),
      sync_state:'failed',sync_last_error:'Writer disconnected'});
    Object.assign(json.sessions[1],{agent_name:'chatgpt-web',resume_url:'https://chatgpt.com/c/'+tag,
      context_title:'Session'.repeat(30)});
    await route.fulfill({response,json});
  });
  await phone.goto(host+'/tasks/'+closed);
  await verifySessionCards(phone,true);
  await verifyBoardCards(phone);
  await verifyBoardPages(phone,sorted,true);
  await phone.context().close();
  await concurrentEdits(browser,sql);
  phase = 'lazy task description history and paging';
  for (let i=1;i<=7;i++) await sql`UPDATE tasks SET description=${'Revision '+i} WHERE id=${id}`;
  const historyPage = await open(browser,true);
  const descriptionTrigger = button(historyPage,'Task description history');
  const history = role(historyPage,'dialog','Task description history');
  const preview = role(history,'region','Version preview');
  const deck = role(history,'region','Versions, newest first');
  const versions = role(historyPage,'dialog','Task version history');
  const taskTrigger = button(historyPage,'Task version history');
  const revision = n => text(preview, 'Revision '+n);
  const openDescription = expected => expectVisibleAfter(descriptionTrigger.tap(), text(preview, expected));
  let requests = 0;
  historyPage.on('request',r=>{ if (r.url().includes('/versions?field=description')) requests++; });
  await historyPage.goto(task);
  assert.equal(await files(historyPage).getAttribute('href'),filePath);
  await descriptionTrigger.waitFor();
  assert.equal(requests,0);
  assert.equal(await descriptionTrigger.getAttribute('aria-haspopup'),'dialog');
  await openDescription('Revision 7');
  assert.equal(requests,1);
  assert.equal(await button(history,'Newer version').isDisabled(),true);
  assert.equal(await button(history,'Apply this description').count(),0);
  const backgrounds = [];
  for (const colorScheme of ['light','dark']) {
    await historyPage.emulateMedia({colorScheme});
    await historyPage.waitForFunction(dark=>document.documentElement.classList.contains('dark')===dark,colorScheme==='dark');
    const shade = await history.evaluate(el=>getComputedStyle(el,'::backdrop').backgroundColor);
    assert.ok(shade.endsWith(', 0.5)'));
    backgrounds.push(shade);
  }
  assert.notEqual(...backgrounds);
  assert.ok(await history.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1));
  const time = history.locator('footer time');
  const initialTime = await time.getAttribute('datetime');
  await history.getByRole('button',{name:/^Show version 2 ·/}).hover();
  assert.notEqual(await time.getAttribute('datetime'),initialTime);
  await expectVisibleAfter(deck.press('ArrowDown'), revision(6));
  await expectVisibleAfter(deck.press('ArrowUp'), revision(7));
  for (let n=6;n>=2;n--) await expectVisibleAfter(button(history,'Older version').tap(), revision(n));
  assert.equal(requests,2);
  await expectVisibleAfter(button(history,'Newer version').tap(), revision(3));
  await expectHiddenAfter(button(history,'Cancel').tap(), history);
  phase = 'description copies stay unsaved until requested and restores require confirmation';
  const detail = host+'/api/v1/tasks/'+id;
  const edits = [];
  historyPage.on('request',request=>{
    if (request.url()===detail && request.method()==='PATCH') edits.push(request.postDataJSON());
  });
  await openDescription('Revision 7');
  await expectVisibleAfter(button(history,'Older version').tap(), revision(6));
  await button(history,'Apply this description').tap();
  await button(history,'Keep reviewing').tap();
  assert.equal(await field(historyPage).inputValue(),'Revision 7');
  await expectHiddenAfter(button(history,'Edit this description').tap(), history);
  assert.equal(await field(historyPage).inputValue(),'Revision 6');
  await historyPage.waitForFunction(()=>document.activeElement===document.querySelector('textarea[aria-label="Description"]'));
  await field(historyPage).fill('Working draft');
  await field(historyPage).press('Tab');
  assert.equal(await descriptionTrigger.isDisabled(),true);
  await button(historyPage,'Discard description draft').tap();
  assert.equal(await field(historyPage).inputValue(),'Revision 7');
  assert.equal(edits.length,0);
  await openDescription('Revision 7');
  await button(history,'Older version').tap();
  await button(history,'Edit this description').tap();
  await field(historyPage).fill('Saved draft');
  const saveDescription = button(historyPage,'Save as new description');
  await expectVisibleAfter(saveDescription.tap(), text(historyPage,'Description updated.'));
  await saveDescription.waitFor({state:'hidden'});
  assert.deepEqual(edits,[{description:'Saved draft',expected_description:'Revision 7'}]);
  await openDescription('Saved draft');
  await expectVisibleAfter(button(history,'Older version').tap(), revision(7));
  const restored = waitForResponse(historyPage, 'PATCH', detail);
  await button(history,'Apply this description').tap();
  await button(history,'Confirm apply').tap();
  assert.equal((await restored).status(),200);
  await history.waitFor({state:'hidden'});
  await historyPage.waitForFunction(()=>document.querySelector('textarea[aria-label="Description"]')?.value==='Revision 7');
  assert.deepEqual(edits[1],{description:'Revision 7',expected_description:'Saved draft'});

  phase = 'shared task version history on a narrow screen';
  await expectVisibleAfter(taskTrigger.tap(), versions, region(versions,'Version preview'), text(versions,'Current'));
  assert.equal(await button(versions,'Apply task version').count(),0);
  await button(versions,'Older version').tap();
  const dialog = role(historyPage,'dialog','Edit task version');
  await expectVisibleAfter(button(versions,'Edit task version').tap(), dialog);
  assert.equal(await field(dialog).inputValue(),'Saved draft');
  await role(dialog,'textbox','Title').fill('New title');
  await role(dialog,'combobox','Priority').selectOption('0');
  await role(dialog,'checkbox','Completed').check();
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  const submit = button(dialog,'Save new task version');
  async function postVersion(trigger, status) {
    await expectResponse(historyPage, 'POST', detail + '/versions', status, () => trigger.tap());
  }
  phase = 'concurrent changes force a fresh review without losing the task draft';
  await sql`UPDATE tasks SET title='Another tab' WHERE id=${id}`;
  await postVersion(submit, 409);
  await expectVisibleAfter(button(dialog,'Review latest task').tap(), text(dialog,'Current · Another tab'));
  assert.equal(await role(dialog,'textbox','Title').inputValue(),'New title');
  await expectHiddenAfter(postVersion(submit, 200), dialog);
  await role(historyPage,'heading','New title').waitFor();
  phase = 'confirmed restore replays only the reviewed task fields and appends a revision';
  const rows = ()=>sql`SELECT id,action FROM task_versions WHERE task_id=${id} ORDER BY created_at DESC,id DESC`;
  const before = await rows();
  await taskTrigger.tap();
  await expectVisibleAfter(button(versions,'Older version').tap(), text(versions,'Saved · Another tab'));
  await button(versions,'Apply task version').tap();
  await button(versions,'Keep reviewing').tap();
  assert.equal((await sql`SELECT title FROM tasks WHERE id=${id}`)[0].title,'New title');
  await button(versions,'Apply task version').tap();
  await expectHiddenAfter(postVersion(button(versions, 'Confirm apply'), 200), versions);
  await role(historyPage,'heading','Another tab').waitFor();
  const [current] = await sql`SELECT title,description,priority,completed FROM tasks WHERE id=${id}`;
  assert.deepEqual(current,{title:'Another tab',description:'Revision 7',priority:null,completed:false});
  const after = await rows();
  assert.equal(after[0].action,'task.reverted');
  assert.deepEqual(Array.from(after.slice(1)),Array.from(before));
  phase = 'lazy component widgets';
  const widgets = role(historyPage,'region','Task components');
  await widgets.waitFor();
  for (const [label,expected] of [
    ['Approval history','No approvals for this task.'],
    ['Inherited rules','No rules project is linked to this task or its parents.'],
  ]) {
    const control = widgets.locator('summary').filter({hasText:label});
    await expectVisibleAfter(control.tap(), text(widgets,expected));
    await control.tap();
  }
  phase = 'task index opens in Health and diagnostics';
  const indexLink = role(widgets,'link','Check task index in Settings');
  assert.equal(await indexLink.getAttribute('href'),'/settings?task_id='+id+'#diagnostics');
  assert.equal(await role(widgets,'region','Task search index').count(),0);
  const diagnosticsTab = historyPage.context().waitForEvent('page',{timeout:12000});
  await indexLink.tap();
  const diagnostics = await diagnosticsTab;
  await diagnostics.waitForURL(host+'/settings?task_id='+id+'#diagnostics');
  await role(diagnostics,'region','Task search index').getByText('No linked sessions are visible for this task.',{exact:true}).waitFor();
  await diagnostics.close();
  await historyPage.bringToFront();
  phase = 'another sign-in cannot act on an earlier task review';
  await taskTrigger.tap();
  await button(versions,'Edit task version').tap();
  await role(dialog,'textbox','Title').fill('Must stay local');
  let attempts = 0;
  historyPage.on('request',request=>{
    if (request.url()===detail+'/versions' && request.method()==='POST') attempts++;
  });
  await historyPage.context().addCookies([{
    name:'__Host-pcp_csrf',url:'https://127.0.0.1:3000/',secure:true,sameSite:'Lax',value:randomUUID(),
  }]);
  await expectVisibleAfter(submit.tap(), dialog.getByRole('alert'));
  assert.equal(attempts,0);
  await button(dialog,'Cancel').tap();
  await historyPage.context().close();
  phase = 'task history readers without write permission have no edit or restore controls';
  const linked = 'ses_history_'+tag;
  await sql`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES (${linked},'Other workspace','other',${id})`;
  try {
    const reader = await open(browser,false);
    await reader.goto(task);
    for (const label of ['Task description history','Task version history']) {
      const window = role(reader,'dialog',label);
      await button(reader,label).press('Enter');
      await button(window,'Older version').press('Enter');
      await role(window,'region','Version preview').locator('pre,dl').waitFor();
      assert.equal(await window.getByRole('button',{name:/^(Edit |Restore |Apply)/}).count(),0);
      await expectHiddenAfter(button(window,'Cancel').click(), window);
    }
    await reader.context().close();
  } finally {
    await sql`DELETE FROM sessions WHERE id=${linked} AND owner_user_id='other'`;
  }
  assert.deepEqual(errorNames,[]);
}

async function checkBriefHistory(browser,sql) {
  phase = 'published brief visibility, paging and reviewed copies';
  const page = await open(browser,true);
  const endpoint = host+'/api/v1/tasks/'+id+'/brief';
  const trigger = button(page,'Task brief history');
  const dialog = role(page,'dialog','Task brief history');
  const preview = role(dialog,'region','Version preview');
  const head = page.waitForResponse(r=>r.url()===endpoint);
  await page.goto(task);
  assert.deepEqual(await (await head).json(),{revision:0,body:null});
  assert.equal(await trigger.count(),0);
  const insert = async n=>sql`INSERT INTO task_published_briefs(task_id,revision,publisher,body)
    VALUES (${id},${n},'reviewer',${sql.json({goal:'Goal '+n,constraints:'Limit '+n,acceptance:'Result '+n,sources:[]})})`;
  for (let n=1;n<=7;n++) await insert(n);
  let pages = 0;
  page.on('request',r=>{if (r.url().startsWith(endpoint+'?history=1')) pages++;});
  await expectVisibleAfter(page.reload(), trigger);
  assert.equal(pages,0);
  const goal = n => text(preview,'Goal '+n);
  await expectVisibleAfter(trigger.tap(), goal(7));
  assert.equal(await button(dialog,'Apply this brief').count(),0);
  for (let n=6;n>=2;n--) await expectVisibleAfter(button(dialog,'Older version').tap(), goal(n));
  assert.equal(pages,2);
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await button(dialog,'Apply this brief').tap();
  await button(dialog,'Keep reviewing').tap();
  const apply = async status=>{
    await button(dialog,'Apply this brief').tap();
    await expectResponse(page, 'PUT', endpoint, status, () => button(dialog,'Confirm apply').tap());
  };
  await insert(8);
  await expectVisibleAfter(apply(409), dialog.getByText(/published brief changed/));
  await button(dialog,'Cancel').tap();
  await expectVisibleAfter(trigger.tap(), goal(8));
  await expectVisibleAfter(button(dialog,'Older version').tap(), goal(7));
  await expectHiddenAfter(apply(200), dialog);
  await page.getByText('Brief saved as a new version.',{exact:true}).waitFor();
  const rows=await sql`SELECT revision,body FROM task_published_briefs WHERE task_id=${id} ORDER BY revision`;
  assert.equal(rows.length,9);
  assert.equal(rows[7].body.goal,'Goal 8');
  assert.deepEqual(rows[8].body,rows[6].body);
  assert.deepEqual(errorNames,[]);
  await page.context().close();
}

async function checkLiveDrawer(browser,phone) {
  const page = await open(browser,phone);
  let live = true;
  await page.route(host+'/api/v1/presence',route=>{
    const at = Date.now();
    return route.fulfill({json:{
      asOf:at, sessions:{}, connection:{}, sync:{}, leases:[], sessionSeenAt:{},
      tasks:live ? {[id]:'live'} : {}, taskSeenAt:live ? {[id]:at} : {},
      cutoffSeconds:30, refreshSeconds:1,
    }});
  });
  await page.goto(host+'/projects');
  await button(page,'Live activity '+name).click();
  const drawer = role(page,'complementary','Task detail panel');
  await field(drawer).waitFor();
  for (const [scheme,expected] of [['dark','rgb(6, 78, 59)'],['light','rgb(209, 250, 229)']]) {
    phase = 'live drawer background, '+scheme+(phone?' phone':' desktop');
    await page.emulateMedia({colorScheme:scheme});
    await page.waitForFunction(dark=>document.documentElement.classList.contains('dark')===dark,scheme==='dark');
    // The live attribute alone can't catch a later dark background utility.
    const fills = await drawer.evaluate(el=>{
      const rect = el.getBoundingClientRect();
      return [0.03,0.5,0.95].map(fraction=>{
        let layer = document.elementFromPoint(rect.left+6,rect.top+fraction*rect.height);
        while (layer && layer!==el && getComputedStyle(layer).backgroundColor==='rgba(0, 0, 0, 0)') {
          layer = layer.parentElement;
        }
        return layer && getComputedStyle(layer).backgroundColor;
      });
    });
    assert.deepEqual(fills,[expected,expected,expected]);
  }
  live = false;
  await page.locator('aside[aria-label="Task detail panel"]:not([data-presence])').waitFor();
  assert.equal(await drawer.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(248, 250, 252)');
  phase = 'cancel inline rename without dismissing the drawer, '+(phone?'phone':'desktop');
  let renames = 0;
  await page.route(host+'/api/v1/tasks/'+id,route=>{
    if (route.request().method()!=='PATCH') return route.fallback();
    renames++;
    return route.fulfill({status:403,json:{error:'Unexpected rename'}});
  });
  const title = button(drawer,name);
  if (phone) await title.tap();
  else await title.press('Enter');
  const edit = role(drawer,'textbox','Task title');
  await edit.and(page.locator(':focus')).waitFor();
  await edit.fill('Discard this draft');
  await edit.press('Escape');
  await title.waitFor();
  assert.equal(await edit.count(),0);
  if (!phone) {
    phase = 'resize the task drawer from the keyboard';
    const handle = role(drawer,'separator','Resize task detail panel');
    const initial = Number(await handle.getAttribute('aria-valuenow'));
    assert.equal(initial,480);
    await handle.press('ArrowLeft');
    assert.equal(Number(await handle.getAttribute('aria-valuenow')),initial+16);
    await handle.press('Home');
    assert.equal(Number(await handle.getAttribute('aria-valuenow')),initial);
  }
  await page.keyboard.press('Escape');
  await drawer.waitFor({state:'detached'});
  assert.equal(renames,0);
  if (!phone) {
    phase = 'dashboard separator and saved panel widths';
    await page.goto(host+'/dashboard');
    const timer = role(page,'timer','Time until ContextShare sign-in expires');
    await timer.filter({hasText:/^\d+:\d\d:\d\d$/}).waitFor();
    const handle = role(page,'separator','Resize session sidebar');
    await handle.press('ArrowRight');
    assert.equal(await handle.getAttribute('aria-valuenow'),'336');
    await expectVisibleAfter(dragRight(page,handle), handle.and(page.locator('[aria-valuenow="368"]')));
    await page.waitForFunction(() => localStorage.getItem('pcp_sidebar_w') === '368');
    await page.goto(host+'/settings#general');
    const slider = role(page,'slider','Session sidebar');
    await page.waitForFunction(() => document.querySelector('input[aria-label="Session sidebar"]')?.value === '368');
    assert.equal(await role(page,'slider','Task details').inputValue(),'480');
    await slider.press('ArrowRight');
    await page.goto(host+'/dashboard');
    await handle.and(page.locator('[aria-valuenow="369"]')).waitFor();
    await handle.press('Home');
    assert.equal(await handle.getAttribute('aria-valuenow'),'320');
  }
  await page.context().close();
}

async function seed(tx) {
  phase = 'owned synthetic task fixtures';
  await tx`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
    VALUES (${project},${project},${project},'reviewer')`;
  await tx`INSERT INTO tasks(id,title,description,owner_user_id,completed) VALUES
    (${id},${name},${description},'reviewer',false),
    (${closed},${name+' restricted'},'No shared instructions.','reviewer',false)`;
  await tx`INSERT INTO task_context_policies(task_id,owner_user_id,enabled)
    VALUES (${closed},'reviewer',false)`;
  await tx`INSERT INTO sessions(id,title,task_id,owner_user_id,last_message_at)
    SELECT ${closed}::text || '_' || n, 'Session ' || n, ${closed}, 'reviewer', date '2026-01-01' + n
    FROM generate_series(1,51) n`;
}

async function main() {
  assert.ok(session && csrf);
  await browserScenario({
    seed,
    async verify(browser, sql) {
      await checkLiveDrawer(browser, false);
      await checkLiveDrawer(browser, true);
      await verifyChecklist(browser, sql);
      await checkBriefHistory(browser, sql);
    },
    async cleanup(sql) {
      await sql`DELETE FROM sessions WHERE task_id=${closed} AND owner_user_id='reviewer'
        AND starts_with(id, ${closed + '_'})`;
      await sql`DELETE FROM tasks WHERE id IN (${id},${closed}) AND owner_user_id='reviewer'`;
      await sql`DELETE FROM projects WHERE id=${project} AND owner_user_id='reviewer'`;
    },
  });
  console.log('Verified checklist counts, expansion, concurrent edits, version history, reviewed restores, task-specific Rules, drawer and phone access.');
}

main().catch(error => {
  const line = error.stack?.match(/\/checks\/run\.mjs:(\d+):\d+/)?.[1];
  failCheck('Task checklist verification', phase, error.name, line && 'line ' + line);
});
