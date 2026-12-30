// This fixture can run only beside this build's disposable standalone container.
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, scryptSync } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import postgres from 'postgres';

const { DATABASE_URL, PCP_INSTANCE_SECRET, GIT_COMMIT } = process.env;
const target = new URL(DATABASE_URL);
assert.equal(target.protocol, 'postgresql:');
assert.match(target.host, /^pcp-standalone-\d+-\d+-db:5432$/);
assert.equal(target.pathname, '/pcp_test');
assert.ok(!target.search && !target.hash && GIT_COMMIT && PCP_INSTANCE_SECRET);
const base = 'http://127.0.0.1:3000';
const api = base + '/api/v1/';
const random = () => randomBytes(32).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const session = random(), csrf = random();
const account = {cookie: '__Host-pcp_session=' + session, 'X-PCP-CSRF': csrf};

async function request(path, status, body, headers = account, method = body ? 'POST' : 'GET') {
  const response = await fetch(api + path, {
    method, headers: {...headers, 'content-type': 'application/json'},
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(12000),
  });
  assert.equal(response.status, status, method + ' ' + path + ' returned HTTP ' + response.status);
  return response.json();
}

for (let attempt = 0; attempt < 45; attempt++) {
  const health = await request('health', 200, undefined, {}).catch(() => null);
  if (health) {
    assert.equal(health.status, 'ok');
    assert.equal(health.build.target, 'jenkins-ci');
    assert.equal(health.build.commit, GIT_COMMIT);
    break;
  }
  if (attempt === 44) throw new Error('Core app did not become ready');
  await delay(1000);
}
const sql = postgres(target.href, {max: 1, onnotice() {}});

async function messaging() {
  // Simulate signed chat ingress and a reply. No broker worker, model or external channel runs.
  async function credential(kind, prefixes) {
    const token = 'pcps_' + random(), salt = random();
    const digest = 'scrypt:' + scryptSync(token, salt, 32).toString('hex');
    await sql`INSERT INTO service_credentials(id,name,kind,token_hash,salt,token_prefix,principal_prefixes_json)
      VALUES(${kind},${kind},${kind},${digest},${salt},${token.slice(0, 16)},${sql.json(prefixes)})`;
    return 'Bearer ' + token;
  }
  await credential('channel', ['telegram:']);
  const authorization = await credential('broker', []);
  await sql`UPDATE service_credentials SET delegate_credential_id='channel' WHERE id='broker'`;
  await sql`INSERT INTO identities(principal,user_id,link_method) VALUES('astrbot:qq:200001','standalone','claim')`;
  const ingress = await credential('ingress', ['astrbot:']);
  const signingKey = createHmac('sha256', PCP_INSTANCE_SECRET)
    .update('pcp-astrbot-ingress-signing:v1:ingress').digest();
  for (const sender of ['200001','200002']) {
    const turn = {
      stamp: {v: 1, platform: 'qq', platform_id: 'ci', chat: 'private', sender_id: sender,
        message_id: 'ci-' + sender, ts: Math.floor(Date.now()/1000), nonce: random()},
      message: {text: 'Standalone chat probe'},
    };
    const headers = {authorization, 'x-pcp-ingress-authorization': ingress,
      'x-pcp-signature': 'v1=' + createHmac('sha256', signingKey).update(JSON.stringify(turn)).digest('hex')};
    const route = 'service/broker/turns';
    const prepared = await request(route, 200, turn, headers);
    assert.equal(prepared.agent, 'relay');
    assert.equal((await request(route, 401, turn, headers)).code, 'REPLAYED_STAMP');
    const reply = 'Synthetic reply received';
    const completed = await request(route + '/complete', 200,
      {turn_id: prepared.turn_id, status: 'ok', reply}, {authorization});
    assert.equal(completed.recorded, true);
    const rows = await sql`SELECT m.role,m.content FROM messages m JOIN turn_grants g
      ON g.home_session_id=m.session_id WHERE g.id=${prepared.turn_id} AND g.revoked_at IS NOT NULL ORDER BY m.ordinal`;
    assert.deepEqual([...rows], [{role: 'user', content: turn.message.text}, {role: 'assistant', content: reply}]);
  }
}

async function checkDisabled() {
  const {components} = await request('components', 200);
  assert.deepEqual(components.map(item => item.id).sort(),
    ['contextapproval', 'contextartifacts', 'contextrules', 'contextsearch', 'contextstats']);
  for (const {id, available, enabled} of components) {
    assert.equal(available, false, id);
    assert.equal(enabled, false, id);
    const blocked = await request('components', 409, {id, enabled: true}, account, 'PATCH');
    assert.equal(blocked.code, 'COMPONENT_DISABLED');
  }
  for (const route of ['/approvals', '/artifacts', '/rules', '/stats', '/search', '/api/v1/task-bridges',
    '/api/v1/approvals', '/api/v1/plugin/approvals', '/api/v1/stats', '/api/v1/plugin/session-stats',
    '/api/v1/artifacts', '/api/v1/rules/tasks', '/api/v1/search/status']) {
    const response = await fetch(base + route, {headers:account, redirect:'manual'});
    assert.equal(response.status, 404, route);
    await response.body?.cancel();
  }
  const core = await request('search', 200, {q: 'probe'});
  assert.equal(core.enhanced, false);
  assert.equal(core.counts.approvals, undefined);
}

async function dashboard(browser, width, id, title) {
  const context = await browser.newContext({viewport: {width, height: 830}});
  const cookie = {url: 'https://127.0.0.1:3000/', secure: true, sameSite: 'Lax'};
  await context.addCookies([
    {...cookie, name: '__Host-pcp_session', value: session, httpOnly: true},
    {...cookie, name: '__Host-pcp_csrf', value: csrf},
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', req => { if (req.url().startsWith(api + 'search/status')) errors.push('Index request'); });
  const loaded = page.waitForResponse(r => r.url() === api + 'components' && r.ok());
  await page.goto(base + '/dashboard?session=' + id);
  await loaded;
  await page.locator('header h2').filter({hasText: title}).waitFor();
  const nav = page.getByRole('navigation', {name: 'Primary'});
  for (const name of ['Sessions', 'Projects']) await nav.getByRole('link', {name, exact: true}).waitFor();
  await nav.getByRole('button', {name: 'Jump to a page', exact: true}).click();
  const menu = nav.getByRole('group', {name: 'Page switcher'});
  await menu.waitFor();
  assert.deepEqual((await menu.getByRole('link').evaluateAll(items => items.map(link => link.pathname))).sort(),
    ['/dashboard', '/projects', '/settings']);
  assert.equal(await nav.locator('a[href="/settings#installed-plugins"]').count(), 0);
  await page.keyboard.press('Escape');
  await nav.getByRole('combobox', {name: 'Find on page'}).fill(title);
  await nav.getByRole('status', {name: 'Page matches'}).filter({hasText: /1 of \d+/}).waitFor();
  await nav.getByRole('region', {name: 'PCP results'}).locator('a[href*="session=' + id + '"]').first().waitFor();
  await page.goto(base + '/');
  await page.getByRole('link', {name: 'Open taskboard', exact: true}).waitFor();
  const views = page.getByRole('group', {name: 'Sample views'});
  assert.deepEqual(await views.getByRole('button').allTextContents(), ['Tasks', 'Sessions']);
  const workspace = page.getByRole('region', {name: 'Explore the workspace'});
  assert.deepEqual(await workspace.getByRole('link').evaluateAll(items => items.map(link => link.getAttribute('href'))),
    ['/dashboard', '/settings#projects', '/settings#general']);
  await views.getByRole('button', {name: 'Sessions'}).click();
  await page.getByText(/The cart rounds each item/).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.deepEqual(errors, []);
  await context.close();
}

try {
  await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name)
    VALUES('standalone','https://id.test','core','Core tester')`;
  await sql`INSERT INTO web_sessions(id_hash,user_id,csrf_hash,expires_at)
    VALUES(${hash(session)},'standalone',${hash(csrf)},now()+interval '1 hour')`;
  console.log('Verifying core session creation, task binding and task editing');
  const title = 'Standalone navigation probe';
  const {id} = await request('sessions', 200, {title});
  const topic = await request('topics', 200, {title: 'Core topic'});
  const grouped = await request('topics/' + topic.id + '/sessions', 200, {title: 'Grouped session'});
  const {sessions} = await request('sessions', 200);
  for (const sid of [id, grouped.id]) {
    const row = sessions.find(s => s.id === sid);
    assert.match(row.task_id, /^tsk_/);
    const [task] = await sql`SELECT owner_user_id FROM tasks WHERE id=${row.task_id}`;
    assert.equal(row.owner_user_id, 'standalone');
    assert.equal(task.owner_user_id, row.owner_user_id);
  }
  const row = sessions.find(s => s.id === id);
  const path = 'tasks/' + row.task_id;
  const detail = await request(path, 200);
  assert.deepEqual(detail.sessions.map(s => s.id), [id]);
  const description = 'Standalone task saved';
  await request(path, 200, {description, expected_description: detail.task.description}, account, 'PATCH');
  assert.equal((await request(path, 200)).task.description, description);
  console.log('Verifying core Messaging, replay protection and grant closure');
  await messaging();
  console.log('Verifying the plain build contains no optional pages or endpoints');
  await checkDisabled();
  console.log('Verifying desktop and phone navigation and page find without OpenSearch');
  const browser = await chromium.launch({args: ['--no-sandbox']});
  try {
    for (const width of [1280, 360]) await dashboard(browser, width, id, title);
  } finally {
    await browser.close();
  }
} finally {
  await sql.end();
}
