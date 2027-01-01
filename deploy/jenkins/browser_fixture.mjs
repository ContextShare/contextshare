import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { chromium } from 'playwright-core';

// Only approval_test.sh's isolated runtime. Never follow a redirect to another host.
export const host = 'http://127.0.0.1:3000';
export const api = path => host + '/api/v1/' + path;
export async function verifyRuntime(timeout) {
  assert.ok(process.env.PCP_UI_BASE === host && process.env.GIT_COMMIT);
  const response = await fetch(host + '/api/v1/health', {
    redirect: 'error', ...(timeout !== undefined && { signal: AbortSignal.timeout(timeout) }),
  });
  const health = await response.json();
  assert.equal(health.build.target, 'jenkins-ci');
  assert.equal(health.build.commit, process.env.GIT_COMMIT);
  return health;
}

function databaseUrl() {
  const database = process.env.PCP_TEST_DATABASE_URL;
  // Assert only the boolean so invalid URLs cannot leak credentials into CI logs.
  assert.ok(/^postgresql:\/\/postgres:[0-9a-f]{64}@pcp-approval-\d+-\d+-db:5432\/pcp_test$/.test(database),
    'Browser verification requires the disposable Jenkins database.');
  return database;
}

export async function fixtureDatabase({ healthTimeout, connectTimeout = 5, notices = false }) {
  const database = databaseUrl();
  const health = await verifyRuntime(healthTimeout);
  const options = { max: 1 };
  if (connectTimeout !== null) options.connect_timeout = connectTimeout;
  if (!notices) options.onnotice = () => {};
  return { sql: postgres(database, options), health };
}

// Approval and Stats have already verified the runtime when adding late fixtures.
export async function fixtureTransaction(seed) {
  const sql = postgres(databaseUrl(), { max: 1, connect_timeout: 5 });
  try { await sql.begin(seed); }
  finally { await sql.end({ timeout: 3 }); }
}

// A failed seed rolls back. After a commit, remove the scenario's rows even
// if a scope check, Chromium startup or closing the browser fails.
export async function browserScenario({ healthTimeout = 7000, notices, seed, checkScope, verify, cleanup }) {
  const { sql, health } = await fixtureDatabase({ healthTimeout, notices });
  try {
    await sql.begin(seed);
    try {
      await checkScope?.();
      const browser = await chromium.launch({ headless: true });
      try { await verify(browser, sql, health); }
      finally { await browser.close(); }
    } finally { await cleanup(sql); }
  } finally { await sql.end({ timeout: 3 }); }
}

// Keep request URLs, credentials, SQL and form contents out of Jenkins logs.
// Each suite passes only the diagnostic fields it already discloses.
export function failCheck(suite, phase, ...diagnostics) {
  const [name, code] = diagnostics;
  const detail = diagnostics.length ? ' (' + name + (code ? ', ' + code : '') + ')' : '';
  console.error(suite + ' failed during ' + phase + detail + '.');
  process.exitCode = 1;
}

export const randomSecret = () => randomBytes(32).toString('hex');
export const hash = value => createHash('sha256').update(value).digest('hex');

export const reviewerIdentity = mobile => mobile
  ? { session: process.env.PCP_PHONE_SESSION, csrf: process.env.PCP_PHONE_CSRF }
  : { session: process.env.PCP_UI_SESSION, csrf: process.env.PCP_UI_CSRF };

export function addWebSession(sql, user, { session, csrf }, minutes) {
  return sql`INSERT INTO web_sessions(id_hash,user_id,csrf_hash,expires_at)
    VALUES (${hash(session)},${user},${hash(csrf)},now()+${minutes}::int * interval '1 minute')`;
}

// Keep authenticated reads on loopback. Missing cookies deliberately exercise anonymous access.
export async function privateRead(url, session, status = 200, timeout = 5000, cache = /\bno-store\b/i) {
  assert.ok(url.startsWith(api('')));
  const response = await fetch(url, {
    headers: session ? { cookie: '__Host-pcp_session=' + session } : {},
    redirect: 'error', signal: AbortSignal.timeout(timeout),
  });
  assert.equal(response.status, status);
  assert.match(response.headers.get('cache-control') || '', cache);
  return response;
}

// Keep both browser credentials and plugin tokens on the disposable API.
function jsonRequest(url, method, headers, body, timeout) {
  assert.ok(url.startsWith(api('')));
  return fetch(url, {
    method, redirect: 'error', ...(timeout !== undefined && { signal: AbortSignal.timeout(timeout) }),
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

// Negative access checks may deliberately omit a cookie or supply an invalid proof.
export function accountRequest(url, { session, csrf }, method, body, timeout) {
  return jsonRequest(url, method, {
    ...(session && { cookie: '__Host-pcp_session=' + session }),
    ...(csrf && { 'X-PCP-CSRF': csrf }),
  }, body, timeout);
}

export function pluginPost(token, path, body, timeout) {
  return jsonRequest(api('plugin/' + path), 'POST', { authorization: 'Bearer ' + token }, body, timeout);
}

// Approval and notification scenarios both exercise a live approval writer.
export function approvalWriter(token) {
  return async (path, body) => {
    const response = await pluginPost(token, path, body, 7500);
    assert.equal(response.status, 200, path + ' failed with HTTP ' + response.status);
    return response.json();
  };
}

// Each test selects its own synthetic identity, context and error collection.
export function signIn(context, { session, csrf }) {
  const cookie = { url: 'https://127.0.0.1:3000/', secure: true, sameSite: 'Lax' };
  return context.addCookies([
    { ...cookie, name: '__Host-pcp_session', value: session, httpOnly: true },
    { ...cookie, name: '__Host-pcp_csrf', value: csrf },
  ]);
}

export async function fixturePage(context, errors, timeout = 12000, failure) {
  const page = await context.newPage();
  page.setDefaultTimeout(timeout);
  page.on('pageerror', error => errors.push(failure ?? error.name));
  return page;
}

// A separate context per identity, including when one account uses two devices.
export async function signedPage(browser, errors, identity, {
  mobile = false, width = mobile ? 320 : 1280, height = mobile ? 740 : 850, timeout, failure, ...options
} = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile, ...options });
  await signIn(context, identity);
  return fixturePage(context, errors, timeout, failure);
}

export async function fitsScreen(page, tolerance = 1, message = 'Horizontal overflow') {
  assert.ok(await page.evaluate(extra => document.documentElement.scrollWidth <= innerWidth + extra, tolerance), message);
}

export async function fitsHorizontally(locator) {
  assert.ok(await locator.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left >= -1 && box.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
  }), 'Panel or contents exceed the available width');
}

export const dismissWithEscape = (page, locator) => expectHiddenAfter(page.keyboard.press('Escape'), locator);

export const waitForResponse = (page, method, url) =>
  page.waitForResponse(response => response.request().method() === method && response.url() === url);

export async function expectResponse(page, method, url, status, action) {
  const [response] = await Promise.all([waitForResponse(page, method, url), action()]);
  assert.equal(response.status(), status,
    `${method} ${new URL(url).pathname} returned ${response.status()}, expected ${status}`);
  return response;
}

export const role = (scope, kind, name) => scope.getByRole(kind, { name, exact: true });
export const button = (scope, name) => role(scope, 'button', name);
export const region = (scope, name) => role(scope, 'region', name);
export const text = (scope, name) => scope.getByText(name, { exact: true });
export const primaryNav = page => role(page, 'navigation', 'Primary');
export const settingsNav = page => role(page, 'navigation', 'Settings');
export const selectedSettings = page => region(page, 'Selected settings');

// Locators resolve lazily. Finish the gesture before checking each resulting
// state, in order, with the page's own timeout and Playwright diagnostics.
export async function expectVisibleAfter(action, first, ...others) {
  await action;
  for (const locator of [first, ...others]) await locator.waitFor();
}

export async function expectHiddenAfter(action, locator) {
  await action;
  await locator.waitFor({ state: 'hidden' });
}

// Check only the listed fields, retaining strict equality for null and undefined.
export function assertFields(actual, expected, label) {
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(actual[key], value, label ? label + '.' + key : key);
  }
}

// Keep checks in the order of the user workflow. Absence must hold immediately.
export async function waitForTexts(scope, ...labels) {
  for (const label of labels) await text(scope, label).waitFor();
}

export async function assertTextMatches(locator, ...patterns) {
  for (const pattern of patterns) assert.match(await locator.innerText(), pattern);
}

export async function assertAbsent(...locators) {
  for (const [index, locator] of locators.entries()) {
    assert.equal(await locator.count(), 0, 'Unexpected match for locator ' + (index + 1));
  }
}

export async function pagingTargets(pages, phone, ...adjacent) {
  const controls = ['First','Previous','Next','Last'].map(name => button(pages,name+' page'));
  await fitsHorizontally(pages);
  if (phone) return touchTargets(...controls,...adjacent);
  for (const control of [...controls,...adjacent]) {
    const box = await control.boundingBox();
    assert.ok(box && box.height > 0 && box.height < 44, 'Expected compact desktop control '+control);
  }
}

export async function touchTargets(...controls) {
  for (const control of controls) {
    const box = await control.boundingBox();
    assert.ok(box && box.height >= 44 && box.width >= 44, String(control));
  }
}

// The host ships before Stats 0.6.13. Only the previous publication may
// use inline mobile values. A missing disclosure must fail on newer builds.
export async function inspectStatsMetric(row, phone, metric, label, value, evidence, inspect) {
  const version = process.env.PCP_STATS_COMPONENT_VERSION;
  assert.match(version ?? '', /^\d+\.\d+\.\d+$/, 'Missing or invalid Stats version in the runtime manifest');
  const cell = row.locator('[data-metric="' + metric + '"]');
  if (!phone || version === '0.6.12') {
    await text(cell, value).waitFor();
    await assertAbsent(cell.locator('details'));
    await inspect?.(cell);
    return;
  }

  const summary = cell.locator('details > summary');
  const opened = cell.locator('details[open]');
  const hint = cell.getByText(evidence[0]);
  const visibleLinks = cell.locator('a:visible');
  await text(summary, value).waitFor();
  assert.ok((await summary.innerText()).includes(label), 'Missing metric label ' + label);
  await touchTargets(summary);
  await assertAbsent(opened, visibleLinks);
  assert.equal(await hint.isVisible(), false);
  await expectVisibleAfter(summary.tap(), opened, hint);
  await assertTextMatches(opened, ...evidence.slice(1));
  await fitsHorizontally(opened);
  await inspect?.(opened);
  await expectHiddenAfter(summary.tap(), hint);
  await assertAbsent(opened, visibleLinks);
}

export async function help(page, trigger, expected, interaction = 'focus', within) {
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
