// The worker is Linux. Only platform detection is injected. Use the unpacked
// release for registration, sync and presence, and the shipped UI and server.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const host = 'http://127.0.0.1:3000';
const api = path => host + '/api/v1/' + path;
const health = await (await fetch(api('health'), { redirect: 'error' })).json();
assert.equal(health.build.target, 'jenkins-ci');
assert.equal(health.build.commit, process.env.GIT_COMMIT);
const load = name => import(pathToFileURL(resolve('adapters/codex/lib/' + name + '.mjs')));
const { trackActivity, refreshActivity } = await load('bound-presence');
const { runLifecycle } = await load('lifecycle');
const { track } = await load('transcript');
const platform = { platform: 'win32' };
const id = randomUUID();
const stateDir = '/tmp/windows-activity';
const cfg = { baseUrl: host, token: process.env.PCP_TEST_PLUGIN, stateDir, instanceId: 'fixture',
  deviceId: 'ci-desktop', codexHome: stateDir + '/codex' };
const settings = { instance_id: cfg.instanceId, device_id: cfg.deviceId, client_type: 'plugin',
  purpose: 'upload', session_id: null, config: { sync_enabled: true } };
const title = 'Windows activity fixture';
const prompt = { hook_event_name: 'UserPromptSubmit', session_id: id, task_title: title,
  turn_id: randomUUID(), transcript_path: cfg.codexHome + '/sessions/rollout-' + id + '.jsonl' };
await mkdir(cfg.codexHome + '/sessions', { mode: 0o700, recursive: true });
await writeFile(stateDir + '/settings.json', JSON.stringify(settings), { mode: 0o600 });
const timestamp = new Date().toISOString();
await writeFile(prompt.transcript_path, [
  { type: 'session_meta', payload: { id } },
  { timestamp, type: 'event_msg', payload: { type: 'task_started', turn_id: prompt.turn_id } },
  { timestamp, type: 'response_item', payload: { type: 'message', role: 'user', content: 'Check the activity indicator.' } },
].map(item => JSON.stringify(item)).join('\n') + '\n', { mode: 0o600 });

async function report(hook) {
  const path = await track(cfg, hook);
  await trackActivity(cfg, hook, path, undefined, platform);
  const run = await runLifecycle(cfg, { ...hook, transcript_path: path });
  await refreshActivity(cfg, id, settings, fetch, platform);
  return run;
}

async function lights(cookie) {
  const response = await fetch(api('presence'), {
    headers: { cookie: '__Host-pcp_session=' + cookie }, redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control') ?? '', /\bno-store\b/);
  return response.json();
}

const run = await report(prompt);
assert.equal(run.status, 'active');
assert.ok(run.remoteId && run.taskId && !run.owner);
const active = await lights(process.env.PCP_UI_SESSION);
assert.equal(active.cutoffSeconds, 30);
assert.equal(active.refreshSeconds, 5);
assert.equal(active.connection[run.remoteId], 'working');
assert.ok(active.leases.some(lease => lease.id === run.remoteId && lease.until === active.sessionSeenAt[run.remoteId] + 30000));
assert.equal(active.sessions[run.remoteId], 'live');
assert.equal(active.tasks[run.taskId], 'live');
const other = await lights(process.env.PCP_OTHER_SESSION);
assert.ok(!other.leases.some(lease => lease.id === run.remoteId));
assert.ok(!other.connection[run.remoteId] && !other.tasks[run.taskId] && !other.sessionSeenAt[run.remoteId]);

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  page.setDefaultTimeout(15000);
  const cookie = { url: 'https://127.0.0.1:3000/', secure: true, sameSite: 'Lax' };
  await page.context().addCookies([
    { ...cookie, name: '__Host-pcp_session', value: process.env.PCP_UI_SESSION, httpOnly: true },
    { ...cookie, name: '__Host-pcp_csrf', value: process.env.PCP_UI_CSRF },
  ]);
  await page.goto(host + '/dashboard?session=' + run.remoteId);
  const header = page.locator('header').filter({ hasText: title });
  const row = page.locator('aside button[aria-current=true]').filter({ hasText: title });
  const indicator = container => container.getByRole('img', { name: 'Live activity', exact: true });
  // The independent Session health panel can show the same label.
  const connection = header.getByRole('heading', { level: 2 });
  await connection.getByText('Working', { exact: true }).waitFor();
  if (!await row.isVisible()) await page.getByRole('button', { name: /^Uncategorized/ }).click();
  for (const container of [header, row]) {
    await indicator(container).waitFor();
    assert.equal(await container.getAttribute('data-presence'), 'live');
  }
  // Simulate a snapshot arriving 500 ms before lease expiry. During the next
  // ten seconds the page must expire on its own without a poll or a reload.
  const aging = { ...active, asOf: active.sessionSeenAt[run.remoteId] + 29500, refreshSeconds: 10 };
  await page.route('**/api/v1/presence', route => route.fulfill({ json: aging }), { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  await connection.getByText('Inactive', { exact: true }).waitFor({ timeout: 8000 });
  for (const container of [header, row]) {
    assert.equal(await indicator(container).count(), 0);
    assert.equal(await container.getAttribute('data-presence'), null);
  }
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  await connection.getByText('Working', { exact: true }).waitFor();
  const stopped = await report({ ...prompt, hook_event_name: 'Stop' });
  assert.equal(stopped.runId, run.runId);
  const idle = await lights(process.env.PCP_UI_SESSION);
  assert.equal(idle.connection[run.remoteId], 'idle');
  assert.ok(!idle.tasks[run.taskId] && !idle.sessionSeenAt[run.remoteId]);
  // Leave the same browser open. The ordinary presence poll must clear it.
  await connection.getByText('Idle', { exact: true }).waitFor();
  for (const container of [header, row]) {
    assert.equal(await indicator(container).count(), 0);
    assert.equal(await container.getAttribute('data-presence'), null);
  }
  assert.equal((await report({ ...prompt, hook_event_name: 'SessionEnd' })).status, 'closed');
  assert.equal((await lights(process.env.PCP_UI_SESSION)).connection[run.remoteId], 'closed');
  console.log('Verified simulated Windows prompt, receipt, task and dashboard highlights, owner isolation, heartbeat expiry, recovery and Stop without page reload.');
} finally {
  await browser.close();
}
