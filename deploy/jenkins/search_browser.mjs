// Only the private network created by approval_test.sh. The node fixture
// seeds its own index. The actual browser only ever contacts PCP.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { chromium } from 'playwright-core';

const host = 'http://127.0.0.1:3000';
const target = process.env.PCP_TEST_SEARCH_URL;
const id = /^http:\/\/(pcp-approval-\d+-\d+)-search:9200$/.exec(target ?? '')?.[1];
let database;
try { database = new URL(process.env.PCP_TEST_DATABASE_URL); } catch { /* fail closed below */ }
if (!id || target !== 'http://' + id + '-search:9200' || process.env.PCP_TEST_SEARCH_INDEX !== id + '-search' ||
    process.env.PCP_UI_BASE !== host ||
    !database || database.protocol !== 'postgresql:' || database.host !== id + '-db:5432' ||
    database.pathname !== '/pcp_test' || database.username !== 'postgres' || database.search || database.hash ||
    !process.env.GIT_COMMIT || !process.env.PCP_UI_SESSION || !process.env.PCP_UI_CSRF || !process.env.PCP_OTHER_SESSION) {
  throw new Error('Search verification requires matching disposable Jenkins fixtures.');
}
const index = id + '-search';
const api = path => host + '/api/v1/' + path;
const owner = process.env.PCP_UI_SESSION;
const csrf = process.env.PCP_UI_CSRF;
const sid = 'ses_' + randomUUID(), foreign = 'ses_' + randomUUID();
const word = 'maple' + randomUUID().replaceAll('-', '').slice(0, 10);
const phrase = word + ' and ' + word.toUpperCase();
const title = 'Field notes on red leaves';
const role = (root, kind, name) => root.getByRole(kind, {name, exact: true});
const nav = page => role(page, 'navigation', 'Primary');
const input = page => role(nav(page), 'combobox', 'Find on page');
const matchCount = page => role(nav(page), 'status', 'Page matches');
const errors = [];
let browser, sql;
let stage = 'identity';
let disabled = false;
async function apiRead(path, status, body, session = owner, proof = csrf, method = body ? 'POST' : 'GET') {
  const response = await fetch(api(path), {method, redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: {'content-type': 'application/json', ...(session && {cookie: '__Host-pcp_session=' + session}),
      ...(proof && {'X-PCP-CSRF': proof})},
    body: body ? JSON.stringify(body) : undefined});
  assert.equal(response.status, status, 'Unexpected response from ' + path);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  return response.json();
}
async function provision(path, body) {
  const response = await fetch(target + '/' + index + path, {method: 'PUT', redirect: 'error',
    signal: AbortSignal.timeout(15000), headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  assert.ok(response.ok, 'Fixture index could not be seeded');
}
async function newPage(phone = false, session = owner, proof = csrf) {
  const context = await browser.newContext(phone
    ? {viewport: {width: 320, height: 720}, isMobile: true, hasTouch: true}
    : {viewport: {width: 1280, height: 820}});
  const cookie = {url: 'https://127.0.0.1:3000/', secure: true, sameSite: 'Lax'};
  await context.addCookies([
    {...cookie, name: '__Host-pcp_session', value: session, httpOnly: true},
    {...cookie, name: '__Host-pcp_csrf', value: proof},
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', () => errors.push('page failure'));
  page.on('request', req => {
    if (req.url().startsWith(target) || new URL(req.url()).port === '9200') errors.push('direct index request');
  });
  return page;
}
async function checkIndexOperations() {
  const uid = 'search-admin-' + randomUUID();
  const session = randomBytes(32).toString('hex'), proof = randomBytes(32).toString('hex');
  const hash = value => createHash('sha256').update(value).digest('hex');
  await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin)
    VALUES (${uid},'https://id.test',${uid},'Search administrator',true)`;
  try {
    await sql`INSERT INTO web_sessions(id_hash,user_id,csrf_hash,expires_at)
      VALUES (${hash(session)},${uid},${hash(proof)},now()+interval '15 minutes')`;
    const status = await apiRead('search/status', 200, undefined, session, proof);
    // The third document has no live session. It belongs in index diagnostics
    // only, even for a user with access to all sessions.
    assert.deepEqual(status.indexed, {sessions: 2, messages: 3, ready: 1});
    const metrics = status.operations;
    assert.deepEqual(Object.keys(metrics).sort(), ['active_shards','deleted_documents','documents','health',
      'index_operations','search_queries','store_bytes','total_shards','unassigned_shards']);
    stage = 'admin shard health';
    assert.equal(metrics.health, 'green');
    assert.equal(metrics.active_shards, 1);
    assert.equal(metrics.total_shards, 1);
    assert.equal(metrics.unassigned_shards, 0);
    stage = 'admin index counters';
    assert.equal(metrics.documents, 3);
    assert.equal(metrics.deleted_documents, 0);
    assert.ok(Number.isSafeInteger(metrics.store_bytes) && metrics.store_bytes > 0);
    assert.ok(Number.isSafeInteger(metrics.search_queries) && metrics.search_queries > 0);
    assert.ok(Number.isSafeInteger(metrics.index_operations) && metrics.index_operations >= 3);
    assert.ok(!JSON.stringify(status).includes(index));
    stage = 'admin index operations on mobile';
    const page = await newPage(true, session, proof);
    await page.bringToFront();
    await page.goto(host + '/settings#diagnostics');
    const panel = role(page, 'region', 'Index operations');
    await panel.getByText('Green', {exact: true}).waitFor();
    for (const text of ['1 / 1', 'Index storage', 'Deleted documents', 'Shard queries', 'Indexing operations']) {
      await panel.getByText(text, {exact: true}).waitFor();
    }
    assert.equal(await panel.getByText('Unknown', {exact: true}).count(), 0);
    assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
      el.getBoundingClientRect().right <= innerWidth), true);
    stage = 'admin access withdrawn';
    await sql`UPDATE users SET is_admin=false WHERE id=${uid}`;
    const updated = page.waitForResponse(r => r.url() === api('search/status') && r.ok());
    await role(page, 'button', 'Refresh index status').click();
    const ordinary = await (await updated).json();
    assert.equal(ordinary.operations, undefined);
    assert.equal(ordinary.dashboards_url, undefined);
    await role(page, 'region', 'OpenSearch').getByText('Responding', {exact: true}).waitFor();
    assert.equal(await panel.count(), 0);
    await page.context().close();
  } finally {
    // The web session cascades with its dedicated synthetic user.
    await sql`DELETE FROM users WHERE id=${uid} AND oidc_sub=${uid} AND oidc_issuer='https://id.test'`;
  }
}
async function checkFind(page, enhanced, mobile = false) {
  const settings = page.waitForResponse(r => r.url() === api('components') && r.ok());
  await page.goto(host + '/dashboard?session=' + sid);
  await settings;
  await page.getByText(phrase, {exact: true}).first().waitFor();
  const field = input(page);
  await field.fill(word);
  const count = matchCount(page);
  await count.filter({hasText: '1 of 2'}).waitFor();
  await page.waitForFunction(() => CSS.highlights.get('pcp-find')?.size === 2);
  const active = () => page.evaluate(() => Array.from(CSS.highlights.get('pcp-current') ?? [])[0]?.toString());
  assert.equal(await active(), word);
  const results = role(nav(page), 'region', 'PCP results');
  const match = results.locator('a[href="/dashboard?session=' + sid + '"]');
  await match.waitFor();
  assert.ok((await match.innerText()).includes(title));
  assert.equal(await role(results, 'link', 'Search all').getAttribute('href'), '/search?q=' + word);
  assert.equal(await results.getByText('OpenSearch', {exact: true}).count(), enhanced ? 1 : 0);
  assert.ok(!(await results.innerText()).includes('Private'));
  const dialog = role(nav(page), 'dialog', 'Find results');
  assert.equal(await dialog.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && el.scrollWidth <= el.clientWidth + 1;
  }), true);
  if (mobile) await role(dialog, 'button', 'Next match').tap();
  else await field.press('Enter');
  await count.filter({hasText: '2 of 2'}).waitFor();
  await page.waitForFunction(expected => Array.from(CSS.highlights.get('pcp-current') ?? [])[0]?.toString() === expected,
    word.toUpperCase());
  if (mobile) await role(dialog, 'button', 'Previous match').tap();
  else await field.press('Shift+Enter');
  await count.filter({hasText: '1 of 2'}).waitFor();
  if (mobile) await role(dialog, 'button', 'Close find').tap();
  else await field.press('Escape');
  await dialog.waitFor({state: 'detached'});
  await page.waitForFunction(() => !CSS.highlights.has('pcp-find') && !CSS.highlights.has('pcp-current'));
  assert.equal(await field.inputValue(), '');
  assert.equal(await field.evaluate(el => document.activeElement === el), true);
  assert.equal(new URL(page.url()).searchParams.get('session'), sid);
}

try {
  const health = await (await fetch(api('health'), {redirect: 'error', signal: AbortSignal.timeout(10000)})).json();
  assert.equal(health.build.target, 'jenkins-ci');
  assert.equal(health.build.commit, process.env.GIT_COMMIT);
  sql = postgres(database.href, {max: 1, connect_timeout: 5, onnotice() {}});
  await sql`INSERT INTO sessions(id,title,owner_user_id,last_message_at) VALUES
    (${sid},${title},'reviewer',now()), (${foreign},'Private foreign title','other',now())`;
  await sql`INSERT INTO messages(id,session_id,role,content,ordinal,observed_at) VALUES
    (${randomUUID()},${sid},'user',${phrase},1,now()),
    (${randomUUID()},${sid},'assistant','Noted',2,now()),
    (${randomUUID()},${foreign},'assistant',${'Private content ' + word},1,now())`;

  stage = 'missing index and authorization';
  await apiRead('search/status', 401, undefined, null);
  await apiRead('search/status?session_id=' + foreign, 400);
  await apiRead('search/quick', 403, {q: word}, owner, 'wrong-csrf');
  await apiRead('search/quick', 400, {q: word, session_id: foreign});
  assert.equal((await apiRead('search/status', 200)).state, 'unavailable');
  const fallback = await apiRead('search/quick', 200, {q: word});
  assert.ok(fallback.results.some(hit => hit.id === sid && hit.title === title));
  browser = await chromium.launch({headless: true, args: ['--no-sandbox']});
  const page = await newPage();
  await page.goto(host + '/settings#search');
  const report = role(page, 'region', 'OpenSearch');
  const settings = role(page, 'region', 'Selected settings');
  await role(settings, 'link', 'Check index health').waitFor();
  assert.equal(await report.count(), 0);
  await role(settings, 'link', 'Check index health').click();
  await page.waitForURL(host + '/settings#diagnostics');
  await report.getByText('Unavailable', {exact: true}).waitFor();
  const offline = await newPage(true);
  const ready = offline.waitForResponse(r => r.url() === api('components') && r.ok());
  await offline.goto(host + '/dashboard?session=' + sid);
  await ready;
  await offline.getByText(phrase, {exact: true}).first().waitFor();
  await input(offline).fill(word);
  await matchCount(offline).filter({hasText: '1 of 2'}).waitFor();
  await role(nav(offline), 'region', 'PCP results').locator('a[href="/dashboard?session=' + sid + '"]').waitFor();
  await offline.context().close();
  await page.bringToFront();

  stage = 'real OpenSearch coverage';
  await provision('', {
    settings: {number_of_shards: 1, number_of_replicas: 0},
    mappings: {dynamic: 'strict', properties: {
      sid: {type: 'keyword'}, ready: {type: 'boolean'}, title: {type: 'text'}, summary: {type: 'text'},
      messages: {properties: {ordinal: {type: 'integer'}, role: {type: 'keyword'}, content: {type: 'text'}}},
    }},
  });
  for (const key of [sid, foreign, 'ses_' + randomUUID()]) {
    await provision('/_create/' + encodeURIComponent(key) + '?refresh=true', {
      sid: key, title: 'Private indexed title', ready: key === sid, summary: 'Private indexed summary',
      messages: [{ordinal: 1, role: 'user', content: word}, ...(key === sid ? [{ordinal: 2, role: 'assistant', content: 'Noted'}] : [])],
    });
  }
  const coverage = await apiRead('search/status', 200);
  assert.equal(coverage.state, 'available');
  assert.deepEqual(coverage.indexed, {sessions: 1, messages: 2, ready: 1});
  assert.deepEqual((await apiRead('search/status', 200, undefined, process.env.PCP_OTHER_SESSION)).indexed,
    {sessions: 1, messages: 1, ready: 0});
  assert.deepEqual(Object.keys(coverage).sort(), ['checked_at','indexed','limited','state','visible']);
  const indexed = await apiRead('search/quick', 200, {q: word});
  assert.ok(indexed.results.some(hit => hit.id === sid && hit.title === title));
  assert.ok(!JSON.stringify(indexed).includes('Private'));
  const full = await apiRead('search', 200, {q: word, scope: 'sessions', mode: 'keyword'});
  assert.equal(full.counts.sessions, 1);
  assert.deepEqual(full.results.map(row => row.id), [sid]);
  assert.ok(!JSON.stringify(full).includes('Private'));
  await role(report, 'button', 'Refresh index status').click();
  await report.getByText('Responding', {exact: true}).waitFor();
  await report.getByText('Indexed messages', {exact: true}).waitFor();
  assert.equal(await report.getByRole('link').count(), 0);
  assert.equal(await role(report, 'region', 'Index operations').count(), 0);
  stage = 'search queries without index diagnostics';
  let reports = 0;
  const countReports = req => { if (req.url() === api('search/status')) reports++; };
  page.on('request', countReports);
  await role(role(page, 'navigation', 'Settings'), 'link', 'Search').click();
  await role(page, 'link', 'Open Search').click();
  await page.waitForURL(host + '/search');
  const search = role(page, 'combobox', 'Search PCP');
  await search.fill(word);
  await search.press('Enter');
  await role(page, 'link', title).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('q'), word);
  assert.equal(await report.count(), 0);
  assert.equal(reports, 0);
  page.off('request', countReports);

  stage = 'isolated index administrator';
  await checkIndexOperations();
  await page.bringToFront();
  stage = 'page find, highlights and navigation';
  await checkFind(page, true);
  const phone = await newPage(true);
  await checkFind(phone, true, true);
  await phone.context().close();
  await page.bringToFront();

  // Reuse this job's real consumed request to prove that an approval
  // can be found, scoped and opened without a second field on the board.
  const [approval] = await sql`SELECT id, question->>'title' AS title FROM approval_questions
    WHERE state='consumed' AND owner_id='reviewer' ORDER BY updated_at DESC LIMIT 1`;
  assert.ok(approval);
  async function checkApproval(enhanced) {
    stage = 'shared approval search (' + (enhanced ? 'enhanced' : 'core') + ')';
    const href = '/approvals?id=' + approval.id;
    await input(page).fill(approval.id);
    const quick = role(nav(page), 'region', 'PCP results');
    const hit = quick.locator('a[href="' + href + '"]');
    await hit.waitFor();
    assert.ok((await hit.innerText()).includes(approval.title));
    await role(quick, 'link', 'Search all').click();
    await page.waitForURL(host + '/search?q=' + approval.id);
    await role(page, 'combobox', 'Search PCP').waitFor();
    const category = role(page, 'region', 'Approvals');
    await category.locator('a[href="' + href + '"]').waitFor();
    assert.equal(await nav(page).getByRole('combobox').count(), 0);
    assert.equal(await role(page, 'navigation', 'Session matching').count(), enhanced ? 1 : 0);
    await role(page, 'navigation', 'Search scope').locator('a[href*="scope=approvals"]').click();
    await page.waitForURL(url => url.searchParams.get('scope') === 'approvals');
    await category.locator('a[href="' + href + '"]').click();
    await page.waitForURL(host + href);
    await role(page, 'heading', approval.title).waitFor();
    assert.equal(await page.getByRole('searchbox').count(), 0);
    assert.equal(await nav(page).getByRole('combobox').count(), 1);
  }
  await checkApproval(true);
  stage = 'disable and restore';
  await page.goto(host + '/settings#components');
  const components = role(page, 'region', 'Components');
  const checkbox = role(components, 'checkbox', 'Search');
  const save = page.waitForResponse(r => r.url() === api('components') && r.request().method() === 'PATCH');
  await checkbox.click();
  assert.equal((await save).status(), 200);
  disabled = true;
  await components.getByRole('checkbox', {name: 'Search', exact: true, checked: false}).waitFor();
  const blocked = await apiRead('search/status', 503);
  assert.equal(blocked.code, 'SEARCH_DISABLED');
  await page.goto(host + '/settings#diagnostics');
  await role(settings, 'heading', 'Health & diagnostics').waitFor();
  assert.equal(await report.count(), 0);
  const core = await apiRead('search', 200, {q: word, scope: 'sessions', mode: 'keyword'});
  assert.equal(core.counts.sessions, full.counts.sessions);
  assert.deepEqual(core.results.map(item => item.id), full.results.map(item => item.id));
  assert.ok(!JSON.stringify(core).includes('Private'));
  await apiRead('search/suggestions', 200, {q: word});
  await checkFind(page, false);
  await checkApproval(false);
  assert.equal(await report.count(), 0);
  assert.deepEqual(errors, []);
  console.log('Verified shared approval search, core and OpenSearch coverage, administrator metrics, mobile page find and access checks.');
} catch {
  throw new Error('Search verification failed during ' + stage + '.');
} finally {
  if (disabled) await apiRead('components', 200, {id: 'contextsearch', enabled: true}, owner, csrf, 'PATCH');
  await browser?.close();
  await sql?.end({timeout: 3});
}
