// Only the private network created by approval_test.sh. The node fixture
// seeds its own index. The actual browser only ever contacts PCP.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { chromium } from 'playwright-core';
import {
  host, api, verifyRuntime, signedPage, addWebSession, role, primaryNav as nav, selectedSettings, settingsNav,
  expectResponse, randomSecret, assertFields, accountRequest, expectVisibleAfter, waitForTexts, assertAbsent,
  button, region, text,
} from './browser_fixture.mjs';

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
const owner = process.env.PCP_UI_SESSION;
const csrf = process.env.PCP_UI_CSRF;
const sid = 'ses_' + randomUUID(), foreign = 'ses_' + randomUUID();
const word = 'maple' + randomUUID().replaceAll('-', '').slice(0, 10);
const phrase = word + ' and ' + word.toUpperCase();
const title = 'Field notes on red leaves';
const input = page => role(nav(page), 'combobox', 'Find on page');
const matchCount = page => role(nav(page), 'status', 'Page matches');
const errors = [];
let browser, sql;
let stage = 'identity';
let disabled = false;
async function apiRead(path, status, body, session = owner, proof = csrf, method = body ? 'POST' : 'GET') {
  const response = await accountRequest(api(path), { session, csrf: proof }, method, body, 12000);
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
  const page = await signedPage(browser, errors, { session, csrf: proof }, {
    mobile: phone, height: phone ? 720 : 820, timeout: 15000, failure: 'page failure',
  });
  page.on('request', req => {
    if (req.url().startsWith(target) || new URL(req.url()).port === '9200') errors.push('direct index request');
  });
  return page;
}
async function checkIndexOperations() {
  const uid = 'search-admin-' + randomUUID();
  const session = randomSecret(), proof = randomSecret();
  await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin)
    VALUES (${uid},'https://id.test',${uid},'Search administrator',true)`;
  try {
    await addWebSession(sql, uid, { session, csrf: proof }, 15);
    const status = await apiRead('search/status', 200, undefined, session, proof);
    // The third document has no live session. It belongs in index diagnostics
    // only, even for a user with access to all sessions.
    assert.deepEqual(status.indexed, {sessions: 2, messages: 3, ready: 1});
    const metrics = status.operations;
    assert.deepEqual(Object.keys(metrics).sort(), ['active_shards','deleted_documents','documents','health',
      'index_operations','search_queries','store_bytes','total_shards','unassigned_shards']);
    stage = 'admin shard health';
    assertFields(metrics, { health: 'green', active_shards: 1, total_shards: 1, unassigned_shards: 0 });
    stage = 'admin index counters';
    assertFields(metrics, { documents: 3, deleted_documents: 0 });
    assert.ok(Number.isSafeInteger(metrics.store_bytes) && metrics.store_bytes > 0);
    assert.ok(Number.isSafeInteger(metrics.search_queries) && metrics.search_queries > 0);
    assert.ok(Number.isSafeInteger(metrics.index_operations) && metrics.index_operations >= 3);
    assert.ok(!JSON.stringify(status).includes(index));
    stage = 'admin index operations on mobile';
    const page = await newPage(true, session, proof);
    await page.bringToFront();
    await page.goto(host + '/settings#diagnostics');
    const panel = region(page, 'Index operations');
    await waitForTexts(panel, 'Green', '1 / 1', 'Index storage', 'Deleted documents', 'Shard queries', 'Indexing operations');
    await assertAbsent(text(panel, 'Unknown'));
    assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
      el.getBoundingClientRect().right <= innerWidth), true);
    stage = 'admin access withdrawn';
    await sql`UPDATE users SET is_admin=false WHERE id=${uid}`;
    const updated = page.waitForResponse(r => r.url() === api('search/status') && r.ok());
    await button(page, 'Refresh index status').click();
    const ordinary = await (await updated).json();
    assertFields(ordinary, { operations: undefined, dashboards_url: undefined });
    await text(region(page, 'OpenSearch'), 'Responding').waitFor();
    await assertAbsent(panel);
    await page.context().close();
  } finally {
    // The web session cascades with its dedicated synthetic user.
    await sql`DELETE FROM users WHERE id=${uid} AND oidc_sub=${uid} AND oidc_issuer='https://id.test'`;
  }
}
async function openFind(page) {
  const settings = page.waitForResponse(r => r.url() === api('components') && r.ok());
  await page.goto(host + '/dashboard?session=' + sid);
  await settings;
  await text(page, phrase).first().waitFor();
  const field = input(page), count = matchCount(page);
  await expectVisibleAfter(field.fill(word), count.filter({hasText: '1 of 2'}));
  const results = region(nav(page), 'PCP results');
  const match = results.locator('a[href="/dashboard?session=' + sid + '"]');
  return { field, count, results, match };
}
async function checkFind(page, enhanced, mobile = false) {
  const { field, count, results, match } = await openFind(page);
  await page.waitForFunction(() => CSS.highlights.get('pcp-find')?.size === 2);
  const active = () => page.evaluate(() => Array.from(CSS.highlights.get('pcp-current') ?? [])[0]?.toString());
  assert.equal(await active(), word);
  await match.waitFor();
  assert.ok((await match.innerText()).includes(title));
  assert.equal(await role(results, 'link', 'Search all').getAttribute('href'), '/search?q=' + word);
  assert.equal(await text(results, 'OpenSearch').count(), enhanced ? 1 : 0);
  assert.ok(!(await results.innerText()).includes('Private'));
  const dialog = role(nav(page), 'dialog', 'Find results');
  assert.equal(await dialog.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && el.scrollWidth <= el.clientWidth + 1;
  }), true);
  const move = (label, key) => mobile ? button(dialog, label).tap() : field.press(key);
  await expectVisibleAfter(move('Next match', 'Enter'), count.filter({hasText: '2 of 2'}));
  await page.waitForFunction(expected => Array.from(CSS.highlights.get('pcp-current') ?? [])[0]?.toString() === expected,
    word.toUpperCase());
  await expectVisibleAfter(move('Previous match', 'Shift+Enter'), count.filter({hasText: '1 of 2'}));
  await move('Close find', 'Escape');
  await dialog.waitFor({state: 'detached'});
  await page.waitForFunction(() => !CSS.highlights.has('pcp-find') && !CSS.highlights.has('pcp-current'));
  assert.equal(await field.inputValue(), '');
  assert.equal(await field.evaluate(el => document.activeElement === el), true);
  assert.equal(new URL(page.url()).searchParams.get('session'), sid);
}

try {
  await verifyRuntime(10000);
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
  const report = region(page, 'OpenSearch');
  const settings = selectedSettings(page);
  const health = role(settings, 'link', 'Check index health');
  await expectVisibleAfter(page.goto(host + '/settings#search'), health);
  await assertAbsent(report);
  await health.click();
  await expectVisibleAfter(page.waitForURL(host + '/settings#diagnostics'), text(report, 'Unavailable'));
  const offline = await newPage(true);
  const { match } = await openFind(offline);
  await match.waitFor();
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
  await expectVisibleAfter(button(report, 'Refresh index status').click(),
    text(report, 'Responding'), text(report, 'Indexed messages'));
  await assertAbsent(report.getByRole('link'), region(report, 'Index operations'));
  stage = 'search queries without index diagnostics';
  let reports = 0;
  const countReports = req => { if (req.url() === api('search/status')) reports++; };
  page.on('request', countReports);
  await role(settingsNav(page), 'link', 'Search').click();
  await role(page, 'link', 'Open Search').click();
  await page.waitForURL(host + '/search');
  const search = role(page, 'combobox', 'Search PCP');
  await search.fill(word);
  await expectVisibleAfter(search.press('Enter'), role(page, 'link', title));
  assert.equal(new URL(page.url()).searchParams.get('q'), word);
  await assertAbsent(report);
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
    const quick = region(nav(page), 'PCP results');
    const selector = 'a[href="' + href + '"]';
    const hit = quick.locator(selector);
    await expectVisibleAfter(input(page).fill(approval.id), hit);
    assert.ok((await hit.innerText()).includes(approval.title));
    await role(quick, 'link', 'Search all').click();
    const result = region(page, 'Approvals').locator(selector);
    await expectVisibleAfter(page.waitForURL(host + '/search?q=' + approval.id), role(page, 'combobox', 'Search PCP'), result);
    await assertAbsent(nav(page).getByRole('combobox'));
    assert.equal(await role(page, 'navigation', 'Session matching').count(), enhanced ? 1 : 0);
    await role(page, 'navigation', 'Search scope').locator('a[href*="scope=approvals"]').click();
    await page.waitForURL(url => url.searchParams.get('scope') === 'approvals');
    await result.click();
    await expectVisibleAfter(page.waitForURL(host + href), role(page, 'heading', approval.title));
    await assertAbsent(page.getByRole('searchbox'));
    assert.equal(await nav(page).getByRole('combobox').count(), 1);
  }
  await checkApproval(true);
  stage = 'disable and restore';
  await page.goto(host + '/settings#components');
  const components = region(page, 'Components');
  const checkbox = role(components, 'checkbox', 'Search');
  await expectResponse(page, 'PATCH', api('components'), 200, () => checkbox.click());
  disabled = true;
  await components.getByRole('checkbox', {name: 'Search', exact: true, checked: false}).waitFor();
  const blocked = await apiRead('search/status', 503);
  assert.equal(blocked.code, 'SEARCH_DISABLED');
  await expectVisibleAfter(page.goto(host + '/settings#diagnostics'), role(settings, 'heading', 'Health & diagnostics'));
  await assertAbsent(report);
  const core = await apiRead('search', 200, {q: word, scope: 'sessions', mode: 'keyword'});
  assert.equal(core.counts.sessions, full.counts.sessions);
  assert.deepEqual(core.results.map(item => item.id), full.results.map(item => item.id));
  assert.ok(!JSON.stringify(core).includes('Private'));
  await apiRead('search/suggestions', 200, {q: word});
  await checkFind(page, false);
  await checkApproval(false);
  await assertAbsent(report);
  assert.deepEqual(errors, []);
  console.log('Verified shared approval search, core and OpenSearch coverage, administrator metrics, mobile page find and access checks.');
} catch {
  throw new Error('Search verification failed during ' + stage + '.');
} finally {
  if (disabled) await apiRead('components', 200, {id: 'contextsearch', enabled: true}, owner, csrf, 'PATCH');
  await browser?.close();
  await sql?.end({timeout: 3});
}
