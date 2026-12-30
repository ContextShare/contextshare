import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import postgres from 'postgres';

// Only use the disposable database, loopback app and browser cookies created by approval_test.sh.
const host = 'http://127.0.0.1:3000';
const endpoint = host + '/api/v1/stats/forest';
const { PCP_TEST_DATABASE_URL: database, PCP_UI_SESSION: owner, PCP_OTHER_SESSION: other,
  PCP_UI_CSRF, PCP_PHONE_SESSION, PCP_PHONE_CSRF, PCP_UI_BASE, GIT_COMMIT } = process.env;
const token = randomUUID();
const key = name => 'tsk_forest_' + token + '_' + name;
const title = name => 'Forest ' + name + ' ' + token.slice(0, 8);
const project = 'prj_' + token;
const label = title('project');
const secret = 'omit-' + token;
const [root, branch, leaf, blocked, bridge, outside, foreign] =
  ['root', 'branch', 'leaf', 'blocked', 'bridge', 'outside', 'foreign'].map(key);
const [source, destination, archived, group, first, second] = Array.from({length: 6}, () => 'ses_' + randomUUID());
const leafActivity = '2026-01-02T12:00:00.000Z';
const link = randomUUID();
const errors = [];
let phase = 'isolated runtime identity';

async function seed(sql) {
  await sql.begin(async tx => {
    await tx`INSERT INTO tasks (id,title,parent_id,owner_user_id,completed,description) VALUES
      (${root},${title('root')},NULL,'reviewer',false,${secret}),
      (${branch},${title('branch')},${root},'reviewer',true,${secret}),
      (${leaf},${title('leaf')},${branch},'reviewer',true,NULL),
      (${blocked},${title('blocked')},${root},'reviewer',false,NULL),
      (${bridge},${title('bridge')},NULL,'reviewer',false,NULL),
      (${outside},${title('outside')},NULL,'reviewer',false,NULL),
      (${foreign},${title('foreign')},NULL,'other',false,NULL)`;
    await tx`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
      VALUES (${project},${'name:' + project},${label},'reviewer')`;
    await tx`INSERT INTO task_projects(task_id,project_id)
      SELECT id,${project} FROM tasks WHERE id IN (${root},${branch},${leaf},${blocked},${bridge})`;
    const body = tx.json({goal: secret, constraints: 'Synthetic fixture only', acceptance: 'Ready', sources: []});
    await tx`INSERT INTO task_published_briefs(task_id,revision,publisher,body) VALUES
      (${root},1,'reviewer',${body}),(${root},2,'reviewer',${body})`;
    await tx`INSERT INTO task_context_policies(task_id,owner_user_id,enabled)
      VALUES (${blocked},'reviewer',false)`;
    await tx`INSERT INTO sessions(id,title,task_id,owner_user_id,archived,class) VALUES
      (${source},${secret},${branch},'reviewer',false,'trusted'),
      (${destination},${secret},${leaf},'reviewer',false,'trusted'),
      (${archived},${secret},${leaf},'reviewer',true,'trusted'),
      (${group},${secret},${leaf},'reviewer',false,'group'),
      (${first},${secret},${root},'reviewer',false,'trusted'),
      (${second},${secret},${bridge},'reviewer',false,'trusted')`;
    // The newest eligible recording is on a completed descendant. Newer
    // archived and group recordings must not affect the activity timestamp.
    await tx`UPDATE sessions SET created_at='2026-01-01T00:00:00Z',
      last_message_at=CASE WHEN id=${destination} THEN ${leafActivity}::timestamptz
        WHEN id IN (${archived},${group}) THEN '2026-01-03T00:00:00Z'::timestamptz END
      WHERE id IN (${source},${destination},${archived},${group},${first},${second})`;
    await tx`INSERT INTO session_continuations(destination_id,source_id,parent_id,owner_user_id,platform)
      VALUES (${destination},${source},${branch},'reviewer','codex')`;
    const [a, b] = [first, second].sort();
    await tx`INSERT INTO session_links(id,session_a,session_b,label) VALUES (${link},${a},${b},${secret})`;
  });
}

async function cleanup(sql) {
  await sql.begin(async tx => {
    await tx`DELETE FROM session_links WHERE id=${link}`;
    await tx`DELETE FROM session_continuations WHERE destination_id=${destination}`;
    await tx`DELETE FROM sessions WHERE id IN (${source},${destination},${archived},${group},${first},${second})`;
    await tx`DELETE FROM tasks WHERE id IN (${root},${bridge},${outside},${foreign})`;
    await tx`DELETE FROM projects WHERE id=${project}`;
  });
}

async function read(cookie, status = 200, query = '') {
  const response = await fetch(endpoint + query, {redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: cookie ? {cookie: '__Host-pcp_session=' + cookie} : {}});
  assert.equal(response.status, status);
  assert.match(response.headers.get('cache-control') || '', /\bno-store\b/i);
  const body = await response.text();
  for (const value of [secret, source, destination, archived, group, first, second, link]) {
    assert.ok(!body.includes(value));
  }
  return JSON.parse(body);
}

async function checkScope() {
  await read(null, 401);
  await read(owner, 400, '?user_id=other');
  const data = await read(owner), theirs = await read(other);
  assert.ok(!JSON.stringify(data).includes(foreign) && !JSON.stringify(data).includes(title('foreign')));
  assert.ok(theirs.tasks.some(task => task.id === foreign));
  for (const value of [root, branch, leaf, bridge, blocked, outside, project, label]) {
    assert.ok(!JSON.stringify(theirs).includes(value));
  }
  const child = data.tasks.find(task => task.id === leaf);
  assert.ok(Number.isFinite(Date.parse(child.updated_at)));
  assert.deepEqual(child, {id: leaf, title: title('leaf'), parent_id: branch, completed: true, session_count: 1,
    round_count: null, health: 'unmeasured', projects: [{id: project, name: label}], updated_at: child.updated_at,
    last_activity_at: leafActivity});
  assert.equal(data.tasks.find(task => task.id === blocked).last_activity_at, null);
  const refs = data.references.filter(ref => ref.from.startsWith(key('')) || ref.to.startsWith(key('')));
  const [from, to] = [root, bridge].sort();
  const expected = [
    {from: root, to: branch, type: 'inherited_brief', revision: 2},
    {from: root, to: leaf, type: 'inherited_brief', revision: 2},
    {from: branch, to: leaf, type: 'inherited_brief', revision: null},
    {from: branch, to: leaf, type: 'source_session', revision: null},
    {from, to, type: 'linked_session', revision: null},
  ];
  const order = (a, b) => (a.from + a.to).localeCompare(b.from + b.to);
  assert.deepEqual(refs.sort(order), expected.sort(order));
}

const role = (parent, kind, name) => parent.getByRole(kind, {name, exact: true});
const button = (parent, name) => role(parent, 'button', name);
const inspect = (parent, name) => button(parent, 'Inspect ' + title(name));
const forest = page => role(page, 'region', 'Task forest');
const graph = page => role(forest(page), 'group', 'Task dependency graph');
const details = page => role(page, 'region', 'Task details');
const node = id => 'button[data-task-id="' + id + '"]';
const edge = (type, from, to) => 'svg [data-edge="' + type + '"][data-from="' + from + '"][data-to="' + to + '"]';

async function checkInitialFocus(page, id) {
  await page.waitForFunction(selector => {
    const diagram = document.querySelector('[aria-label="Task dependency graph"]');
    const marker = diagram?.querySelector(selector)?.getBoundingClientRect();
    if (!marker) return false;
    const bounds = diagram.getBoundingClientRect();
    return marker.width >= 20 && Math.abs(marker.x + marker.width/2 - bounds.x - bounds.width/2) < 1 &&
      Math.abs(marker.y + marker.height/2 - bounds.y - bounds.height/2) < 1;
  }, node(id) + '[data-marker="point"]');
  assert.equal(await details(page).count(), 0);
}

async function open(browser, phone) {
  const context = await browser.newContext(phone
    ? {viewport: {width: 320, height: 740}, isMobile: true, hasTouch: true}
    : {viewport: {width: 1280, height: 850}});
  const cookie = {url: 'https://127.0.0.1:3000/', secure: true, sameSite: 'Lax'};
  await context.addCookies([
    {...cookie, name: '__Host-pcp_session', value: phone ? PCP_PHONE_SESSION : owner, httpOnly: true},
    {...cookie, name: '__Host-pcp_csrf', value: phone ? PCP_PHONE_CSRF : PCP_UI_CSRF},
  ]);
  const page = await context.newPage();
  page.on('pageerror', () => errors.push('page error'));
  page.setDefaultTimeout(15000);
  await page.bringToFront();
  await page.goto(host + '/stats');
  await graph(page).waitFor();
  await role(page, 'region', 'Session totals').waitFor();
  const analytics = role(page, 'heading', 'Session analytics');
  await analytics.waitFor();
  await role(page, 'group', 'Session activity window').waitFor();
  const panel = forest(page);
  for (const label of ['Task list', 'Graph']) assert.equal(await button(panel, label).count(), 0);
  const rect = await panel.boundingBox();
  assert.ok(rect.height > 100 && rect.y + rect.height <= (await analytics.boundingBox()).y + 1);
  assert.equal(await inspect(panel, 'foreign').count(), 0);
  await inspect(graph(page), 'outside').waitFor();
  await role(panel, 'combobox', 'Filter forest by project').selectOption({label});
  await graph(page).locator(node(outside)).waitFor({state: 'detached'});
  await inspect(graph(page), 'leaf').waitFor();
  await checkInitialFocus(page, leaf);
  return page;
}

async function noOverflow(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.ok(await forest(page).evaluate(element => {
    const rect = element.getBoundingClientRect();
    return rect.left >= -1 && rect.right <= innerWidth + 1 && element.scrollWidth <= element.clientWidth + 1;
  }));
}

async function checkLayout(diagram, reopened = false) {
  const area = await diagram.boundingBox();
  const boxes = [];
  for (const id of [root, branch, leaf, blocked, bridge]) {
    const box = await diagram.locator(node(id)).boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0);
    assert.ok(box.x >= area.x - 1 && box.y >= area.y - 1 &&
      box.x + box.width <= area.x + area.width + 1 && box.y + box.height <= area.y + area.height + 1);
    for (const previous of boxes) {
      assert.ok(previous.x + previous.width <= box.x + 1 || box.x + box.width <= previous.x + 1 ||
        previous.y + previous.height <= box.y + 1 || box.y + box.height <= previous.y + 1);
    }
    boxes.push(box);
  }
  const [baseline, parent, child, sibling, secondRoot] = boxes.map(box => box.y + box.height / 2);
  assert.ok(Math.abs(baseline - secondRoot) < 1);
  assert.ok(parent > baseline && sibling < baseline);
  assert.ok(reopened ? child < baseline : child > baseline);
}

async function checkGraph(page) {
  const panel = forest(page), diagram = graph(page);
  const shared = role(panel, 'checkbox', 'Shared context');
  await shared.check();
  await button(panel, 'Fit forest').click();
  await diagram.locator(node(root) + '[data-completed="false"]').waitFor();
  await diagram.locator(node(leaf) + '[data-completed="true"]').waitFor();
  await checkLayout(diagram);
  for (const name of ['root','bridge']) {
    const item = inspect(diagram,name);
    assert.equal(await item.getAttribute('data-marker'),'root');
    assert.ok((await item.innerText()).includes(title(name)));
  }
  for (const name of ['branch','leaf','blocked']) {
    const item = inspect(diagram,name);
    assert.equal(await item.getAttribute('data-marker'),'point');
    assert.equal(await item.getAttribute('aria-expanded'),'false');
    assert.equal((await item.textContent()).trim(),'');
    const rect = await item.boundingBox();
    assert.ok(Math.abs(rect.width-rect.height)<1 && rect.width<32);
  }
  const color = element => getComputedStyle(element).backgroundColor;
  assert.notEqual(await inspect(diagram, 'leaf').evaluate(color), await inspect(diagram, 'blocked').evaluate(color));
  for (const [a,b] of [[root,branch], [branch,leaf], [root,blocked]]) {
    const parent = diagram.locator(edge('parent', a, b));
    assert.ok(await parent.evaluate(path => path.getTotalLength() > 0 && getComputedStyle(path).stroke !== 'none' &&
      getComputedStyle(path).strokeDasharray === 'none'));
  }
  const inherited = diagram.locator(edge('context', root, leaf));
  assert.ok(await inherited.evaluate(path => {
    const style = getComputedStyle(path);
    const opacity = Number(style.opacity) * Number(style.strokeOpacity);
    return path.getTotalLength() > 0 && style.stroke !== 'none' && style.strokeDasharray !== 'none' && style.markerEnd !== 'none' &&
      opacity > 0 && opacity < 1;
  }));
  assert.equal(await diagram.locator(edge('context', root, blocked)).count(), 0);
  await shared.uncheck();
  await diagram.locator('svg [data-edge="context"]').first().waitFor({state: 'detached'});
  assert.equal(await diagram.locator(edge('parent', root, branch)).count(), 1);
  await shared.check();
  await inherited.waitFor({state: 'attached'});
  const [from, to] = [root, bridge].sort();
  const neutral = diagram.locator(edge('context', from, to));
  assert.ok(await neutral.evaluate(path => getComputedStyle(path).markerEnd === 'none' && path.getTotalLength() > 0));
  const pair = edge('context', branch, leaf);
  const inheritedText = diagram.locator(pair + '[data-reference="inherited_brief"]');
  const continued = diagram.locator(pair + '[data-reference="source_session"]');
  await continued.waitFor({state:'attached'});
  await inheritedText.waitFor({state:'attached'});
  assert.notEqual(await inheritedText.getAttribute('d'), await continued.getAttribute('d'));
  await noOverflow(page);
}

async function checkPreview(page) {
  const diagram = graph(page);
  await diagram.scrollIntoViewIfNeeded();
  const marker = inspect(diagram,'leaf');
  const hint = diagram.getByRole('tooltip');
  await marker.hover();
  await hint.waitFor();
  assert.equal(await hint.getAttribute('id'),await marker.getAttribute('aria-describedby'));
  const text = await hint.textContent();
  for (const term of [title('leaf'),'Completed','Level 2','1 session']) assert.ok(text.includes(term));
  assert.match(text,/unmeasured/i);
  assert.ok(!text.includes(secret));
  assert.equal(await details(page).count(),0);
  const area = await diagram.boundingBox(), popup = await hint.boundingBox();
  assert.ok(popup.x>=area.x && popup.x+popup.width<=area.x+area.width &&
    popup.y>=area.y && popup.y+popup.height<=area.y+area.height);
  await page.keyboard.press('Escape');
  await hint.waitFor({state:'hidden'});
  await marker.click();
  const card = button(diagram,'Collapse '+title('leaf'));
  await card.waitFor();
  assert.equal(await card.getAttribute('data-marker'),'expanded');
  assert.equal(await card.getAttribute('aria-expanded'),'true');
  assert.ok((await card.innerText()).includes(title('leaf')));
  await role(details(page),'heading',title('leaf')).waitFor();
  await card.click();
  await details(page).waitFor({state:'detached'});
  await marker.waitFor();
  assert.equal(await marker.getAttribute('data-marker'),'point');
  await button(forest(page),'Fit forest').click();
}

async function checkZoom(page) {
  const panel = forest(page);
  const selector = node(branch);
  const {width: fitted, x: origin} = await graph(page).locator(selector).boundingBox();
  await button(panel, 'Zoom in').click();
  await page.waitForFunction(({selector, fitted}) => document.querySelector(selector)?.getBoundingClientRect().width > fitted + 0.5,
    {selector, fitted});
  const larger = (await graph(page).locator(selector).boundingBox()).width;
  await button(panel, 'Zoom out').click();
  await page.waitForFunction(({selector, larger}) => document.querySelector(selector)?.getBoundingClientRect().width < larger - 0.5,
    {selector, larger});
  phase = 'drag and refit';
  await graph(page).scrollIntoViewIfNeeded();
  const point = await graph(page).evaluate(el => {
    const box = el.getBoundingClientRect();
    for (let y = box.y + 18; y < box.bottom - 24; y += 30) {
      for (let x = box.x + 18; x < box.right - 60; x += 30) {
        const hit = document.elementFromPoint(x, y);
        if (hit && el.contains(hit) && !hit.closest('button, a, input, select')) return {x, y};
      }
    }
  });
  assert.ok(point);
  const before = (await graph(page).locator(selector).boundingBox()).x;
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 40, point.y + 12, {steps: 6});
  await page.mouse.up();
  await page.waitForFunction(({selector, before}) =>
    Math.abs(document.querySelector(selector)?.getBoundingClientRect().x - before) > 8, {selector, before});
  await button(panel, 'Fit forest').click();
  await page.waitForFunction(({selector, fitted, origin}) => {
    const rect = document.querySelector(selector)?.getBoundingClientRect();
    return rect && Math.abs(rect.width - fitted) < 1 && Math.abs(rect.x - origin) < 1;
  }, {selector, fitted, origin});
}

async function checkDetails(page, name, phone = false) {
  const card = details(page);
  const prompt = role(card, 'link', 'View task prompt');
  await prompt.waitFor();
  await page.waitForFunction(() => document.querySelector('[data-forest-details]')?.contains(document.activeElement));
  await role(card, 'heading', title(name)).waitFor();
  const marker = graph(page).locator(node(key(name)));
  assert.equal(await marker.getAttribute('aria-expanded'),'true');
  assert.equal(await marker.getAttribute('data-marker'),name==='root' ? 'root' : 'expanded');
  assert.ok((await marker.textContent()).includes(title(name)));
  assert.equal(await graph(page).locator('[data-marker="expanded"]').count(),name==='root' ? 0 : 1);
  if (name === 'leaf') {
    await button(card, 'Inherited brief · rev 2 · from ' + title('root')).waitFor();
    await button(card, 'Inherited description · from ' + title('branch')).waitFor();
    await button(card, 'Source session · from ' + title('branch')).waitFor();
  }
  if (name === 'root') await button(card, 'Linked sessions ' + title('bridge')).waitFor();
  assert.equal(await prompt.getAttribute('href'), '/rules?task_id=' + key(name));
  await noOverflow(page);
  const close = button(card, 'Close task details');
  if (phone) await close.tap();
  else await close.press('Enter');
  await prompt.waitFor({state: 'hidden'});
  await page.waitForFunction(id => document.activeElement?.getAttribute('data-task-id') === id, key(name));
  if (name!=='root') assert.equal(await inspect(graph(page),name).getAttribute('data-marker'),'point');
}

// Only synthetic fixtures use this check. Report indexes and geometry so
// Jenkins can diagnose an overlap without logging any task or request data.
async function checkClearance(diagram, tasks, references) {
  const result = await diagram.evaluate((element,ids) => {
    const elements = [...element.querySelectorAll('[data-task-id]')];
    const boxes = elements.map(n => n.getBoundingClientRect());
    const lines = [...element.querySelectorAll('path[data-edge]')];
    const index = i => ids.indexOf(elements[i].dataset.taskId);
    const box = i => [index(i), ...['x','y','width','height'].map(k=>Math.round(boxes[i][k]))];
    for (let i=0; i<boxes.length; i++) {
      const a = boxes[i];
      for (let j=0; j<i; j++) {
        const b = boxes[j];
        if (a.left < b.right-1 && b.left < a.right-1 && a.top < b.bottom-1 && b.top < a.bottom-1) {
          return {overlap:{markers:[box(j),box(i)]}};
        }
      }
    }
    for (const line of lines) {
      const matrix = line.getScreenCTM(), length = line.getTotalLength();
      const edge = {kind:line.dataset.edge==='parent' ? 'parent' : 'context',
        from:ids.indexOf(line.dataset.from),to:ids.indexOf(line.dataset.to)};
      if (!(length>0 && matrix)) return {overlap:{emptyWire:edge}};
      for (let i=1; i<length; i+=3) {
        const {x,y} = line.getPointAtLength(i).matrixTransform(matrix);
        const hit = boxes.findIndex(b=>x>b.left+1 && x<b.right-1 && y>b.top+1 && y<b.bottom-1);
        if (hit!==-1) return {overlap:{edge,point:[Math.round(x),Math.round(y)],marker:box(hit)}};
      }
    }
    return {nodes:boxes.length,lines:lines.length};
  },tasks.map(t=>t.id));
  if (result.overlap) console.error('Task graph failed its clearance check in the forest browser fixture. ' +
    'Overlapping markers or invalid wire geometry ' + JSON.stringify(result.overlap));
  assert.deepEqual(result,{nodes:tasks.length,lines:tasks.filter(t=>t.parent_id).length+references.length});
}

async function checkRouting(page) {
  // A row of three followed by a row of two puts roots over the gap
  // between children. A long wire must avoid every intermediate card.
  const tasks = [], references = [];
  const add = (id,parent_id,completed=false) => tasks.push({id,parent_id,title:id,completed,
    session_count:1,round_count:null,health:'unmeasured',projects:[],updated_at:'2026-01-01T00:00:00.000Z'});
  add('a',null);
  for (const part of ['a2','a3','a4']) add(part,'a');
  add('a5','a4');
  add('a6','a',true);
  add('a7','a',true);
  add('a8','a7',true);
  add('a9','a6');
  add('b',null);
  add('b1','b');
  add('b2','b',true);
  for (const t of tasks) {
    if (t.parent_id) references.push({from:t.parent_id,to:t.id,type:'inherited_brief',revision:2});
  }
  for (const to of ['a5','a8','a9']) references.push({from:'a',to,type:'inherited_brief',revision:2});
  references.push({from:'a3',to:'b1',type:'linked_session',revision:null});
  await page.route(endpoint, route => route.fulfill({json:{tasks,references}}));
  await page.goto(host+'/stats');
  const diagram = graph(page);
  await diagram.locator(node('a8')).waitFor();
  await button(forest(page),'Fit forest').click();
  await checkClearance(diagram,tasks,references);
  await diagram.locator(node('a7')).click();
  await role(details(page),'heading','a7').waitFor();
  await checkClearance(diagram,tasks,references);
  await page.unroute(endpoint);
}

async function checkDense(page) {
  // Stress the renderer without adding rows to the fixture database.
  const tasks = [], references = [];
  for (let i = 0; i < 23; i++) {
    const base = 'tsk_overview_' + String(i).padStart(2,'0');
    const add = (id,parent_id,completed) => tasks.push({id,parent_id,title:id,completed,projects:[],
      session_count:0,round_count:null,health:'unmeasured',updated_at:'2026-01-01T00:00:00.000Z'});
    add(base,null,false);
    for (const status of ['doing','done']) {
      let parent = base;
      for (let level = 1; level <= 10; level++) {
        const id = base + '_' + status + level;
        add(id,parent,status==='done');
        references.push({from:base,to:id,type:'inherited_brief',revision:1});
        parent = id;
      }
    }
  }
  await page.route(endpoint, route => route.fulfill({json:{tasks,references}}));
  await page.goto(host+'/stats');
  const diagram = graph(page);
  await diagram.waitFor();
  const navigator = role(forest(page),'slider','Browse root tasks');
  await navigator.press('Home');
  assert.equal(await navigator.getAttribute('aria-valuenow'),'1');
  assert.ok(await button(forest(page),'Previous root task').isDisabled());
  await button(forest(page),'Next root task').click();
  assert.equal(await navigator.getAttribute('aria-valuenow'),'2');
  await navigator.press('End');
  assert.equal(await navigator.getAttribute('aria-valuenow'),'23');
  assert.ok(await button(forest(page),'Next root task').isDisabled());
  await navigator.click();
  assert.equal(await navigator.getAttribute('aria-valuenow'),'12');
  await diagram.locator(node('tsk_overview_11')).waitFor();
  await button(forest(page), 'Fit forest').click();
  const canvas = diagram.locator('canvas');
  await canvas.waitFor();
  await diagram.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => {
    const canvas = document.querySelector('[aria-label="Task dependency graph"] canvas');
    return canvas && canvas.width > 300 &&
      canvas.getContext('2d').getImageData(Math.floor(canvas.width/2),Math.floor(canvas.height/2),1,1).data[3] > 0;
  });
  assert.ok((await diagram.locator('[data-task-id]').count()) <= 2);
  const box = await diagram.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await diagram.getByRole('tooltip').filter({hasText:'tsk_overview_11'}).waitFor();
  assert.equal(await details(page).count(),0);
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  await role(details(page),'heading','tsk_overview_11').waitFor();
  await canvas.waitFor({state:'detached'});
  const focus = diagram.locator(node('tsk_overview_11'));
  await focus.waitFor();
  const rect = await focus.boundingBox();
  assert.ok(rect.width > 150);
  assert.equal(await focus.getAttribute('aria-pressed'), 'true');
  await noOverflow(page);
}

function mobileTree() {
  const tasks = [];
  const add = (name,parent,round_count,health,completed=false) => tasks.push({
    id:key(name),title:title(name),parent_id:parent && key(parent),completed,round_count,health,
    projects:[],session_count:round_count===null ? 0 : 1,
    updated_at:name==='grandchild' ? '2026-02-01T00:00:00.000Z' : '2026-01-01T00:00:00.000Z',
  });
  add('phone',null,null,'unmeasured');
  const rounds = [10,90,5,85,20,80,25,75,30,45,45,null];
  rounds.forEach((n,i) => add('point'+String(i).padStart(2,'0'),'phone',n,
    n===null ? 'unmeasured' : i===1 ? 'failed' : 'working'));
  add('child','point01',12,'turn_complete');
  add('grandchild','child',50,'interrupted');
  add('finished','phone',90,'failed',true);
  add('archived','phone',10,'working',true);
  const references = [
    {from:key('phone'),to:key('child'),type:'inherited_brief',revision:1},
    {from:key('point00'),to:key('finished'),type:'linked_session',revision:null},
  ];
  return {tasks,references};
}

async function phonePositions(diagram,tasks) {
  // Measure at the actual fit scale. Verify the center of every point is a
  // usable target even where an adjacent marker has an enlarged touch area.
  await diagram.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  const points = await diagram.evaluate((el,ids) => {
    const markers = [...el.querySelectorAll('[data-task-id]')];
    const center = id => {
      const button = markers.find(n=>n.dataset.taskId===id);
      const b = button.getBoundingClientRect();
      const x = b.x+b.width/2, y = b.y+b.height/2;
      return {x,y,scale:b.width/button.offsetWidth,
        hit:document.elementFromPoint(x,y)?.closest('[data-task-id]')===button};
    };
    const origin = center(ids[0]);
    return ids.map(id => {
      const {x,y,hit} = center(id);
      return {x:Math.round((x-origin.x)/origin.scale),y:Math.round((y-origin.y)/origin.scale),hit};
    });
  },tasks.map(t=>t.id));
  const missed = points.findIndex(p=>!p.hit);
  if (missed>=0) console.error('Unable to reach a fitted point in the phone forest. A marker obscured target ' + missed);
  assert.equal(missed,-1);
  return points;
}

async function checkPhoneGestures(page,width) {
  phase = width+'px touch drag on the forest';
  const diagram = graph(page), selector = node(key('phone'));
  const rootMarker = diagram.locator(selector);
  const start = await diagram.evaluate(el => {
    const b = el.getBoundingClientRect();
    const trace = {down:0, moves:0, end:0, cancel:0, capture:0};
    el.gestures = trace;
    for (const [name,key] of Object.entries({pointerdown:'down',pointermove:'moves',pointerup:'end',
      pointercancel:'cancel',lostpointercapture:'capture'})) {
      el.addEventListener(name,()=>{trace[key]++},true);
    }
    const clear = (x,y) => {
      const hit = document.elementFromPoint(x,y);
      return hit && el.contains(hit) && !hit.closest('button');
    };
    for (let y=Math.ceil(b.top)+55; y<b.bottom-55; y+=20) {
      for (let x=Math.ceil(b.left)+70; x<b.right-70; x+=20) {
        if (clear(x-35,y) && clear(x+35,y)) return {x,y};
      }
    }
  });
  assert.ok(start);
  const {x,y} = start;
  const cd = await page.context().newCDPSession(page);
  const send = (type,...xs) => cd.send('Input.dispatchTouchEvent',{type,touchPoints:xs.map((x,id)=>({x,y,id:id+1}))});
  try {
    const before = await rootMarker.boundingBox();
    const started = await diagram.evaluate(el=>el.getBoundingClientRect().top);
    await send('touchStart',x-35);
    for (let i=1; i<=6; i++) await send('touchMove',x-35+6*i);
    await send('touchEnd');
    await page.waitForFunction(({selector,before}) =>
      document.querySelector(selector).getBoundingClientRect().x > before.x+15, {selector,before});
    // A drag may also begin on a task. It must never open its details.
    phase = width+'px drag from a task without activation';
    const onMarker = await rootMarker.boundingBox();
    const midX = onMarker.x+onMarker.width/2;
    const midY = onMarker.y+onMarker.height/2;
    const drag = (type,x) => cd.send('Input.dispatchTouchEvent',{type,touchPoints:x===null?[]:[{x,y:midY,id:1}]});
    await drag('touchStart',midX);
    for (let i=1; i<=6; i++) await drag('touchMove',midX-6*i);
    await drag('touchEnd',null);
    await page.waitForFunction(({selector,onMarker}) =>
      document.querySelector(selector).getBoundingClientRect().x < onMarker.x-15, {selector,onMarker});
    assert.equal(await details(page).count(),0);
    phase = width+'px two-finger pinch zoom';
    await button(forest(page),'Fit forest').tap();
    await diagram.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    const after = await diagram.evaluate(el=>el.getBoundingClientRect().top);
    assert.ok(Math.abs(started-after)<2);
    await send('touchStart',x-35,x+35);
    for (let i=1; i<=6; i++) await send('touchMove',x-35-i*4,x+35+i*4);
    await send('touchEnd');
    await page.waitForFunction(({selector,before}) =>
      document.querySelector(selector).getBoundingClientRect().width > before.width*1.2, {selector,before});
    assert.equal(await details(page).count(),0);
  } catch (error) {
    const trace = await diagram.evaluate((el,selector)=>{
      const area = el.getBoundingClientRect(), root = el.querySelector(selector).getBoundingClientRect();
      return {top:area.top,left:area.left,width:area.width,rootX:root.x,rootWidth:root.width,
        scale:visualViewport.scale,events:el.gestures};
    },selector);
    console.error('Unable to validate the forest gesture. Touch positions and pointer counts ' +
      JSON.stringify({x,y,trace,timeout:error.name==='TimeoutError'}));
    throw error;
  } finally {
    await cd.detach();
  }
}

async function checkExpandedCard(page,name) {
  await page.waitForFunction(selector => {
    const area = document.querySelector('[aria-label="Task dependency graph"]').getBoundingClientRect();
    const card = document.querySelector(selector)?.getBoundingClientRect();
    return card && card.width > 150 && card.left >= area.left-1 && card.right <= area.right+1 &&
      card.top >= area.top-1 && card.bottom <= area.bottom+1;
  },node(key(name))+'[data-marker="expanded"]');
}

async function checkMobileTree(page,width) {
  phase = width+'px initial root and direct children without session activity';
  const {tasks,references} = mobileTree();
  let ordered = tasks.map(t => t.health === 'working' ? {...t,health:'turn_complete'} : t);
  await page.setViewportSize({width,height:780});
  await page.route(endpoint,route=>route.fulfill({json:{tasks:ordered,references}}));
  await page.goto(host+'/stats');
  const diagram = graph(page);
  const fit = () => button(forest(page),'Fit forest').tap();
  const long = inspect(diagram,'point01');
  await long.waitFor();
  await page.waitForFunction(() => {
    const graph = document.querySelector('[aria-label="Task dependency graph"]');
    const area = graph.getBoundingClientRect();
    const inside = b => b.left >= area.left-1 && b.right <= area.right+1 &&
      b.top >= area.top-1 && b.bottom <= area.bottom+1;
    const root = graph.querySelector('[data-marker="root"]').getBoundingClientRect();
    const points = [...graph.querySelectorAll('[data-marker="point"]')].map(el=>el.getBoundingClientRect()).filter(inside);
    return inside(root) && root.width > 150 &&
      points.filter(b=>b.bottom<root.top).length>=4 && points.some(b=>b.top>root.bottom);
  });
  phase = width+'px initial centering on the most recently active live descendant';
  const recent = tasks.find(t => t.id === key('grandchild'));
  recent.health = 'working';
  recent.last_activity_at = leafActivity;
  ordered = tasks;
  await page.goto(host+'/stats');
  await checkInitialFocus(page, recent.id);
  await fit();
  await noOverflow(page);
  phase = width+'px branch length, generation padding and sibling spacing';
  const positions = await phonePositions(diagram,tasks);
  const position = name => positions[tasks.findIndex(t=>t.id===key(name))];
  const unit = -position('point00').y / 1.1;
  assert.ok(unit>0 && Math.abs(-position('point01').y/unit-1.9)<.03);
  assert.ok(-position('child').y >= 3*unit-2 && -position('grandchild').y >= 5*unit-2);
  assert.ok(position('finished').y > position('archived').y && position('archived').y > 0);
  const columns = positions.slice(1,13).map(p=>p.x);
  // The old row occupied 11 intervals of 148 pixels before fit.
  const span = Math.max(...columns)-Math.min(...columns);
  assert.ok(span < 11*148/2);
  await checkClearance(diagram,tasks,references);
  phase = width+'px health coloring and unmeasured task';
  const color = name => inspect(diagram,name).evaluate(el=>getComputedStyle(el).backgroundColor);
  assert.equal(await long.getAttribute('data-rounds'),'90');
  assert.equal(await long.getAttribute('data-health'),'failed');
  assert.match(await long.getAttribute('aria-description'),/failed.*90 rounds/i);
  assert.equal(await inspect(diagram,'point11').getAttribute('data-health'),'unmeasured');
  assert.match(await inspect(diagram,'point11').getAttribute('aria-description'),/rounds unmeasured/i);
  assert.notEqual(await color('point01'),await color('point00'));
  assert.equal(await color('finished'),await color('archived'));
  assert.match(await inspect(diagram,'finished').getAttribute('aria-description'),/completed.*failed.*90 rounds/i);
  phase = width+'px fitted touch expansion with nearby points';
  await long.tap();
  await role(details(page),'heading',title('point01')).waitFor();
  const text = await details(page).innerText();
  assert.match(text,/90 rounds/i);
  assert.match(text,/failed/i);
  await checkExpandedCard(page,'point01');
  await checkClearance(diagram,tasks,references);
  await checkDetails(page,'point01',true);
  phase = width+'px geometry after collapse and reordered refresh';
  await fit();
  assert.deepEqual(await phonePositions(diagram,tasks),positions);
  ordered = [...tasks].reverse();
  const refreshed = page.waitForResponse(r=>r.url()===endpoint && r.ok());
  await button(forest(page),'Refresh forest').tap();
  await refreshed;
  await page.locator('[aria-labelledby="task-forest"][aria-busy="false"]').waitFor();
  assert.deepEqual(await phonePositions(diagram,tasks),positions);
  await checkPhoneGestures(page,width);
  phase = width+'px refit after pinch zoom';
  await fit();
  assert.deepEqual(await phonePositions(diagram,tasks),positions);
  await noOverflow(page);
  phase = width+'px search for a deep task after maximum zoom';
  for (let i=0;i<8;i++) await button(forest(page),'Zoom in').tap();
  const find = role(forest(page),'searchbox','Find a task');
  await find.fill(title('grandchild'));
  await button(forest(page),'Go to '+title('grandchild')).waitFor();
  await find.press('Enter');
  await checkExpandedCard(page,'grandchild');
  await checkDetails(page,'grandchild',true);
  await page.unroute(endpoint);
  console.log('Verified the '+width+'px forest. The 12 unfinished siblings span '+span+'px before scaling, previously 1628px.');
}

async function verify(browser, sql) {
  phase = 'desktop forest and analytics order';
  const page = await open(browser, false);
  const panel = forest(page);
  phase = 'graph layout and shared context visibility';
  await checkGraph(page);
  phase = 'root labels, hover hint and point expansion';
  await checkPreview(page);
  phase = 'zoom controls';
  await checkZoom(page);
  phase = 'task details and keyboard reopening';
  await inspect(graph(page), 'root').press('ArrowUp');
  await page.waitForFunction(id => document.activeElement?.getAttribute('data-task-id') === id, blocked);
  await graph(page).getByRole('tooltip').filter({hasText:title('blocked')}).waitFor();
  await page.keyboard.press('Enter');
  await checkDetails(page, 'blocked');
  phase = 'task search keyboard navigation';
  const find = role(panel, 'searchbox', 'Find a task');
  const matches = panel.locator('[data-task-result]');
  const focused = element => document.activeElement === element;
  await find.fill('Forest');
  await matches.nth(1).waitFor();
  await find.press('ArrowDown');
  assert.ok(await matches.first().evaluate(focused));
  await page.keyboard.press('ArrowDown');
  assert.ok(await matches.nth(1).evaluate(focused));
  await page.keyboard.press('ArrowUp');
  assert.ok(await matches.first().evaluate(focused));
  await page.keyboard.press('ArrowUp');
  assert.ok(await find.evaluate(focused));
  await find.press('Escape');
  await matches.first().waitFor({state:'detached'});
  await find.fill(title('leaf'));
  await button(panel, 'Go to ' + title('leaf')).waitFor();
  await find.press('ArrowDown');
  assert.ok(await button(panel, 'Go to ' + title('leaf')).evaluate(focused));
  await page.keyboard.press('Enter');
  await checkDetails(page, 'leaf');
  await inspect(graph(page), 'branch').waitFor();
  phase = 'follow shared context to source task';
  await button(panel, 'Fit forest').click();
  await inspect(graph(page), 'leaf').click();
  await button(details(page), 'Inherited brief · rev 2 · from ' + title('root')).click();
  await role(details(page), 'heading', title('root')).waitFor();
  phase = 'task prompt navigation';
  const openPrompt = role(details(page), 'link', 'View task prompt');
  assert.equal(await openPrompt.getAttribute('href'), '/rules?task_id=' + root);
  await openPrompt.click();
  await page.waitForURL(host + '/rules?task_id=' + root);
  await page.getByRole('button', {name: 'View prompt for ' + title('root'), exact: true, pressed: true}).waitFor();
  assert.equal(await button(page, 'View prompt for ' + title('branch')).count(), 0);
  const preview = page.locator('[role="region"][aria-label="Full ContextShare task prompt"]');
  assert.ok((await preview.locator('[data-prompt-section="brief"] [data-markdown="rendered"]').textContent()).includes(secret));
  phase = 'crossing columns and reopened descendants avoid obscuring task cards';
  await checkRouting(page);
  phase = '483-task overview, tree navigation, center marker and focus restoration';
  await checkDense(page);
  console.log('Verified root labels, expandable points, previews, clear wires, 483-task overview, root navigation, zoom and focus.');
  await page.context().close();

  phase = '320px forest and project filter';
  const phone = await open(browser, true);
  await checkGraph(phone);
  phase = '320px touch selection';
  await inspect(graph(phone), 'leaf').tap();
  await checkDetails(phone, 'leaf', true);
  await button(forest(phone), 'Fit forest').tap();
  await inspect(graph(phone), 'root').tap();
  await checkDetails(phone, 'root', true);
  await graph(phone).locator(node(leaf) + '[data-completed="true"]').waitFor();

  phase = 'refresh on focus after task completion changes';
  await sql`UPDATE tasks SET completed=false,completed_at=NULL,updated_at=clock_timestamp() WHERE id=${leaf}`;
  const refreshed = phone.waitForResponse(r => r.url() === endpoint && r.ok());
  await phone.evaluate(() => window.dispatchEvent(new Event('focus')));
  await refreshed;
  await graph(phone).locator(node(leaf) + '[data-completed="false"]').waitFor();
  await button(forest(phone), 'Fit forest').tap();
  await checkLayout(graph(phone), true);
  await inspect(graph(phone), 'leaf').tap();
  await checkDetails(phone, 'leaf', true);
  for (const width of [320,390]) await checkMobileTree(phone,width);
  console.log('Verified 320px and 390px forests with measured branches, health, clear wires, stable refresh, tap, pan and pinch.');
  await phone.context().close();
}

async function main() {
  assert.match(database ?? '', /^postgresql:\/\/postgres:[0-9a-f]{64}@pcp-approval-\d+-\d+-db:5432\/pcp_test$/);
  assert.ok(owner && other && PCP_UI_CSRF && PCP_PHONE_SESSION && PCP_PHONE_CSRF && GIT_COMMIT && PCP_UI_BASE === host);
  const health = await (await fetch(host + '/api/v1/health', {redirect: 'error', signal: AbortSignal.timeout(7000)})).json();
  assert.equal(health.build.target, 'jenkins-ci');
  assert.equal(health.build.commit, GIT_COMMIT);
  const sql = postgres(database, {max: 1, connect_timeout: 5, onnotice() {}});
  let browser, seeded = false;
  try {
    phase = 'synthetic task fixtures';
    await seed(sql);
    seeded = true;
    phase = 'owner scope and reference provenance';
    await checkScope();
    browser = await chromium.launch({headless: true});
    await verify(browser, sql);
    assert.deepEqual(errors, []);
    console.log('Verified owner-only task forest, project filtering, graph layout, shared context, refresh and mobile navigation.');
  } finally {
    try { await browser?.close(); }
    finally {
      try { if (seeded) await cleanup(sql); }
      finally { await sql.end({timeout: 3}); }
    }
  }
}

// Avoid serializing browser request state, credentials, SQL or test content.
main().catch(() => {
  console.error('Task forest verification failed during ' + phase + '.');
  process.exitCode = 1;
});
