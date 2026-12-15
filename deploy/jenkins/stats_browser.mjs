import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

// This container shares the test app's loopback interface. Never use a
// configurable host, a developer profile or a production device here.
const host = 'http://127.0.0.1:3000';
const api = path => host + '/api/v1/' + path;
const stateDir = '/tmp/stats-fixture';
const token = process.env.PCP_TEST_PLUGIN;
const native_id = randomUUID(), run_id = randomUUID();
const cfg = { baseUrl: host, token, stateDir, configFile: stateDir + '/instance.json',
  instanceId: 'fixture', deviceId: 'ci-desktop', codexHome: stateDir + '/codex' };
const write = (path, value) => writeFile(path, JSON.stringify(value), { mode: 0o600 });
const hook = { session_id: native_id, transcript_path: cfg.codexHome + '/sessions/rollout-' + native_id + '.jsonl' };
const { syncTranscript } = await import(pathToFileURL(resolve('adapters/codex/lib/transcript.mjs')));
const cli = option => execFileSync(process.execPath,
  ['adapters/codex/bin/pcp-instance.mjs', 'stats', option, '--config', cfg.configFile],
  { timeout: 10000, env: { HOME: stateDir, PATH: process.env.PATH }, stdio: 'pipe' });
await mkdir(cfg.codexHome + '/sessions', { mode: 0o700, recursive: true });
await write(cfg.configFile, { baseUrl: host, token, stateDir });
await write(stateDir + '/settings.json', { instance_id: cfg.instanceId, device_id: cfg.deviceId,
  client_type: 'plugin', purpose: 'upload', session_id: null, config: { sync_enabled: true } });

const health = await (await fetch(api('health'), { redirect: 'error' })).json();
assert.equal(health.build.target, 'jenkins-ci');
assert.equal(health.build.commit, process.env.GIT_COMMIT);
const start = await fetch(api('plugin/lifecycle'), { method: 'POST', redirect: 'error',
  headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
  body: JSON.stringify({ native_id, run_id, action: 'start', title: 'Timing demo' }) });
assert.equal(start.status, 200);
const bound = await start.json();
const sid = bound.session_id;
const lease = { runId: run_id, baseUrl: host, status: 'active', instanceId: cfg.instanceId,
  remoteId: sid, externalKey: bound.external_key, expiresAt: bound.lease.expires_at };
const statsApi = api('sessions/' + sid + '/stats');
const usage = { input_tokens: 30, cached_input_tokens: 12, output_tokens: 8, reasoning_output_tokens: 3, total_tokens: 38 };
const record = (type, ms, payload) => ({ type, timestamp: new Date(Date.UTC(2026, 2, 3) + ms).toISOString(), payload });
const item = (ms, type, extra) => record('response_item', ms, { type, ...extra });
const marker = (ms, type, extra) => record('event_msg', ms, { type, turn_id: 'omit-turn-' + (ms < 5000 ? 1 : 2), ...extra });
const rows = [
  { type: 'session_meta', payload: { id: native_id } },
  marker(0, 'task_started'),
  item(10, 'message', { role: 'user', content: 'Show the first result.' }),
  item(100, 'function_call', { name: 'exec_command', call_id: 'omit-call', arguments: 'omit-arguments' }),
  item(850, 'function_call_output', { call_id: 'omit-call', output: 'omit-private-output' }),
  item(900, 'message', { role: 'assistant', content: 'Here is the first result.', usage }),
  marker(1000, 'task_complete'),
  marker(5000, 'task_started'),
  item(5010, 'message', { role: 'user', content: 'Show the second result.' }),
  item(5070, 'custom_tool_call', { name: 'apply_patch', call_id: 'omit-edit', input: 'omit-file-path' }),
  item(5110, 'custom_tool_call_output', { call_id: 'omit-edit', output: 'omit-output', status: 'failed' }),
  marker(5500, 'token_count', { info: { last_token_usage: usage, total_token_usage: { total_tokens: 76 } } }),
  item(5900, 'message', { role: 'assistant', content: 'Here is the second result.' }),
  marker(6000, 'task_complete'),
];
await writeFile(hook.transcript_path, rows.map(row => JSON.stringify(row)).join('\n') + '\n', { mode: 0o600 });

const owner = process.env.PCP_UI_SESSION;
async function read(cookie, status = 200) {
  const response = await fetch(statsApi, { headers: cookie ? { cookie: '__Host-pcp_session=' + cookie } : {},
    redirect: 'error', signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, status);
  assert.match(response.headers.get('cache-control') || '', /\bno-store\b/i);
  const body = await response.text();
  assert.doesNotMatch(body, /omit-|first result|second result|message_key|native_id|fingerprint/i);
  return JSON.parse(body);
}
let uploads = 0;
async function request(url, options) {
  if (String(url) === api('plugin/session-stats')) {
    uploads++;
    assert.doesNotMatch(options.body, /omit-|first result|second result/);
  }
  const reply = await fetch(url, options);
  if (!reply.ok) console.error('Stats fixture HTTP', new URL(url).pathname, reply.status);
  return reply;
}
const sync = () => syncTranscript(cfg, hook, request, lease);
assert.equal((await sync()).stats_version, 1);
assert.equal(uploads, 0);
assert.deepEqual((await read(owner)).events, []);
cli('on');
await sync();
await sync();
assert.equal(uploads, 1, 'Opting in on the active fixture should deliver one idempotent batch');
const { events, next } = await read(owner);
assert.equal(next, null);
assert.equal(events.length, 9);
const command = events.find(e => e.tool === 'exec_command');
assert.equal(command.end_ms - command.start_ms, 750);
assert.equal(events.find(e => e.tool === 'apply_patch').state, 'failed');
assert.equal(events.filter(e => e.kind === 'round').length, 2);
assert.equal(events.reduce((sum, e) => sum + (e.usage?.total ?? 0), 0), 76);
await read(null, 401);
await read(process.env.PCP_OTHER_SESSION, 403);
cli('off');
const end = await fetch(api('plugin/lifecycle'), { method: 'POST', redirect: 'error',
  headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
  body: JSON.stringify({ native_id, run_id, action: 'end' }) });
assert.equal(end.status, 200);
console.log('Verified active-run opt-in, packaged sync, exact counters, privacy, isolation and repeat delivery.');

const browser = await chromium.launch({ headless: true });
const errors = [];
const role = (parent, type, name) => parent.getByRole(type, { name, exact: true });
const button = (parent, name) => role(parent, 'button', name);
const dashboard = host + '/dashboard?session=' + sid;
async function newPage(phone) {
  const context = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 850 } });
  const cookie = { url: 'https://127.0.0.1:3000/', secure: true, sameSite: 'Lax' };
  await context.addCookies([
    { ...cookie, name: '__Host-pcp_session', value: phone ? process.env.PCP_PHONE_SESSION : owner, httpOnly: true },
    { ...cookie, name: '__Host-pcp_csrf', value: phone ? process.env.PCP_PHONE_CSRF : process.env.PCP_UI_CSRF },
  ]);
  await context.addInitScript(dark => localStorage.setItem('pcp_theme', dark ? 'dark' : 'light'), phone);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', err => errors.push(err.name));
  return page;
}

async function timeline(page, phone) {
  let reads = 0;
  page.on('request', req => { if (req.url() === statsApi) reads++; });
  await page.goto(dashboard);
  const toggle = button(page, 'Session stats');
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(reads, 0, 'Collapsed dock must not fetch measurements');
  if (phone) await toggle.tap(); else await toggle.press('Enter');
  const panel = role(page, 'region', 'Session stats panel');
  const table = role(panel, 'table', 'Session timeline');
  await table.waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await table.locator('button[data-stats-kind]').count(), 9);
  assert.ok(await table.locator('[data-timing=span]').count() >= 4);
  const summary = panel.locator('summary');
  assert.match(await summary.innerText(), /Tokens\s*76/);
  assert.match(await summary.innerText(), /2 turns/);
  assert.match(await summary.innerText(), /Active\s*2 s/);
  assert.match(await summary.innerText(), /Elapsed\s*6 s/);
  await summary.click();
  assert.match(await panel.locator('details').innerText(), /Cached\s*24/);
  assert.match(await panel.locator('details').innerText(), /Reasoning\s*6/);
  await summary.click();
  assert.ok(await panel.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.width > 200 && r.height > 100 && r.left >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 &&
      document.documentElement.scrollWidth <= innerWidth + 1;
  }), 'The bottom dock must fit the viewport');
  const handle = role(panel, 'separator', 'Resize session stats');
  const old = await handle.getAttribute('aria-valuenow');
  await handle.press('ArrowUp');
  assert.notEqual(await handle.getAttribute('aria-valuenow'), old);
  await handle.press('ArrowDown');
  await role(panel, 'combobox', 'Event kind').selectOption('tool');
  assert.equal(await table.locator('button[data-stats-kind]').count(), 2);
  await role(panel, 'combobox', 'Turn').selectOption('1');
  const query = role(panel, 'searchbox', 'Filter session stats');
  await query.fill('exec_command');
  const tool = table.locator('button[data-stats-kind=tool]');
  await tool.waitFor();
  assert.match(await tool.innerText(), /exec_command/);
  const ordinal = await tool.getAttribute('data-message-ordinal');
  if (phone) await tool.tap(); else await tool.press('Enter');
  const selected = page.locator('article[data-stats-selected=true]');
  const detail = role(selected, 'region', 'Selected operation');
  await detail.waitFor();
  assert.equal(await selected.getAttribute('aria-label'), 'Message #' + ordinal);
  assert.match(await selected.innerText(), /Show the first result/);
  assert.match(await detail.innerText(), /exec_command/);
  assert.match(await detail.innerText(), /750 ms/);
  assert.equal(await tool.getAttribute('aria-pressed'), 'true');
  await button(panel, 'Reset stats filters').click();
  await role(panel, 'combobox', 'Turn').selectOption('2');
  await table.locator('button[data-stats-kind=tool]').click();
  await detail.getByText(/apply_patch/).first().waitFor();
  assert.match(await selected.innerText(), /Show the second result/);
  assert.match((await detail.innerText()).toLowerCase(), /failed/);
  const received = page.waitForResponse(res => res.url() === statsApi && res.status() === 200);
  await button(panel, 'Refresh session stats').click();
  await received;
  await table.waitFor();
  await button(panel, 'Close session stats').click();
  await panel.waitFor({ state: 'hidden' });
  const anchor = button(page, 'Show stats for message #' + ordinal);
  await anchor.click();
  const message = table.locator('button[data-stats-kind=message][aria-pressed=true]');
  await message.waitFor();
  assert.equal(await message.getAttribute('data-message-ordinal'), ordinal);
  await message.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.doesNotMatch(await page.locator('body').innerText(), /omit-/);
  console.log('Verified ' + (phone ? 'dark phone' : 'desktop') + ' waterfall, elapsed and active time, filters, jumps in both directions and refresh.');
}

async function preferences(page) {
  await page.goto(host + '/profile');
  const recent = role(page, 'region', 'Session timelines');
  const open = recent.locator('a[href="/dashboard?session=' + sid + '&stats=1"]');
  await open.waitFor();
  assert.equal((await open.innerText()).trim(), 'View timeline');
  assert.equal(await role(recent, 'link', 'View all sessions').getAttribute('href'), '/dashboard');
  await open.click();
  await page.waitForURL(dashboard + '&stats=1');
  await role(page, 'table', 'Session timeline').waitFor();
  await button(page, 'Close session stats').click();
  await role(page, 'region', 'Session stats panel').waitFor({state: 'hidden'});
  console.log('Verified the personal Stats list opens the exact session with its timing panel already expanded.');
  await page.goto(host + '/settings#components');
  const settings = role(page, 'region', 'Components');
  const nav = role(page, 'navigation', 'Primary');
  const trigger = button(nav, 'Components');
  const menu = role(nav, 'group', 'Components');
  const checkbox = role(settings, 'checkbox', 'Stats');
  await checkbox.waitFor();
  assert.equal(await settings.getByRole('checkbox').count(), 5);
  assert.equal(await settings.getByRole('checkbox', { checked: true }).count(), 5);
  async function toggle(enabled) {
    const saved = page.waitForResponse(r => r.url() === api('components') && r.request().method() === 'PATCH');
    await checkbox.click();
    assert.equal((await saved).status(), 200);
    await settings.getByRole('checkbox', { name: 'Stats', exact: true, checked: enabled }).waitFor();
  }
  await toggle(false);
  assert.deepEqual(await read(owner), { events: [], next: null, disabled: true });
  await trigger.click();
  const enable = role(menu, 'link', 'Enable Stats in Settings');
  await enable.waitFor();
  assert.equal(await enable.getAttribute('href'), '/settings#components');
  assert.equal(await menu.getByRole('listitem').count(), 5);
  assert.equal(await menu.locator('a[href="/profile"]').count(), 0);
  await page.keyboard.press('Escape');
  await page.reload();
  await settings.getByRole('checkbox', { name: 'Stats', exact: true, checked: false }).waitFor();
  await toggle(true);
  assert.equal((await read(owner)).events.length, events.length);
  await trigger.click();
  await role(menu, 'link', 'Conditional Rules').click();
  await page.waitForURL('**/rules');
  await role(page, 'heading', 'Conditional Rules').waitFor();
  await page.getByText('Preview ready', { exact: true }).waitFor();
  await role(page, 'spinbutton', 'Byte budget').fill('0');
  await page.getByText('Preview blocked', { exact: true }).waitFor();
  await button(page, 'Reset example').click();
  await page.getByText('Preview ready', { exact: true }).waitFor();
  console.log('Verified the five-entry menu, saved opt-out and recovery, and a blocked and valid rule preview.');
}

try {
  const desktop = await newPage(false);
  await timeline(desktop, false);
  const phone = await newPage(true);
  await timeline(phone, true);
  await phone.context().close();
  await preferences(desktop);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
