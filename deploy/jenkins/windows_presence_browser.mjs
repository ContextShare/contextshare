// The worker is Linux. Only platform detection is injected. Use the unpacked
// release for registration, sync and presence, and the shipped UI and server.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import {
  host, api, verifyRuntime, signIn, reviewerIdentity, privateRead, assertFields, accountRequest,
} from './browser_fixture.mjs';

await verifyRuntime();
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
  const response = await privateRead(api('presence'), cookie, 200, 5000, /\bno-store\b/);
  return response.json();
}

const run = await report(prompt);
assert.equal(run.status, 'active');
assert.ok(run.remoteId && run.taskId && !run.owner);
const active = await lights(process.env.PCP_UI_SESSION);
assertFields(active, { cutoffSeconds: 30, refreshSeconds: 5 });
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
  await signIn(page.context(), reviewerIdentity(false));
  await page.goto(host + '/dashboard?session=' + run.remoteId);
  const header = page.locator('header').filter({ hasText: title });
  const row = page.locator('aside button[aria-current=true]').filter({ hasText: title });
  async function checkPresence(expected) {
    for (const [name, container] of Object.entries({ header, row })) {
      const indicator = container.getByRole('img', { name: 'Live activity', exact: true });
      if (expected === 'live') await indicator.waitFor();
      else assert.equal(await indicator.count(), 0, name + ' activity indicator');
      assert.equal(await container.getAttribute('data-presence'), expected, name + ' data-presence');
    }
  }
  const connection = header.getByRole('heading', { level: 2 });
  await connection.getByText('Working', { exact: true }).waitFor();
  if (!await row.isVisible()) await page.getByRole('button', { name: /^Uncategorized/ }).click();
  await checkPresence('live');
  // Simulate a snapshot arriving 500 ms before lease expiry. During the next
  // ten seconds the page must expire on its own without a poll or a reload.
  const aging = { ...active, asOf: active.sessionSeenAt[run.remoteId] + 29500, refreshSeconds: 10 };
  await page.route('**/api/v1/presence', route => route.fulfill({ json: aging }), { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  await connection.getByText('Inactive', { exact: true }).waitFor({ timeout: 8000 });
  await checkPresence(null);
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  await connection.getByText('Working', { exact: true }).waitFor();
  // The open transcript must follow real uploads, including the final one
  // before Stop. Losing one read must not clear a draft or require a reload.
  const first = page.getByRole('article', { name: 'Message #1', exact: true });
  await first.getByText('Check the activity indicator.', { exact: true }).waitFor();
  await first.getByRole('button', { name: 'Edit message' }).click();
  const draft = first.getByRole('textbox');
  await draft.fill('Unsaved local edit');
  const updates = [];
  await page.route('**/sessions/' + run.remoteId + '/review?*', route => {
    const url = new URL(route.request().url());
    updates.push(url.searchParams.get('after'));
    return updates.length === 1 ? route.fulfill({ status: 503, json: {} }) : route.continue();
  });
  await appendFile(prompt.transcript_path, JSON.stringify({
    timestamp: new Date().toISOString(), type: 'response_item',
    payload: { type: 'message', role: 'assistant', content: 'Windows response synced while open.' },
  }) + '\n');
  const stopped = await report({ ...prompt, hook_event_name: 'Stop' });
  assert.equal(stopped.runId, run.runId);
  const idle = await lights(process.env.PCP_UI_SESSION);
  assert.equal(idle.connection[run.remoteId], 'idle');
  assert.ok(!idle.tasks[run.taskId] && !idle.sessionSeenAt[run.remoteId]);
  // Leave the same browser open. The ordinary presence poll must clear it.
  await connection.getByText('Idle', { exact: true }).waitFor();
  await page.getByText('Windows response synced while open.', { exact: true }).waitFor();
  assert.deepEqual(updates, ['1', '1']);
  assert.equal(await draft.inputValue(), 'Unsaved local edit');
  assert.equal(await page.getByRole('article', { name: 'Message #2', exact: true }).count(), 1);
  await checkPresence(null);
  assert.equal((await report({ ...prompt, hook_event_name: 'SessionEnd' })).status, 'closed');
  assert.equal((await lights(process.env.PCP_UI_SESSION)).connection[run.remoteId], 'closed');

  // A session linked by another client need not have a heartbeat. The
  // drawer and the board's count should catch up without losing a draft.
  async function account(path, body) {
    const response = await accountRequest(api(path), reviewerIdentity(false), body ? 'POST' : 'GET', body, 10000);
    assert.ok(response.ok, path + ' failed with ' + response.status);
    return response.json();
  }
  const { task } = await account('tasks/' + run.taskId);
  await page.goto(host + '/projects');
  const taskRow = page.locator('[draggable=true]').filter({
    has: page.getByRole('button', { name: task.title, exact: true }),
  });
  await taskRow.getByRole('button', { name: task.title, exact: true }).click();
  const drawer = page.getByRole('complementary', { name: 'Task detail panel' });
  const description = drawer.getByRole('textbox', { name: 'Description', exact: true });
  await description.fill('Pending task description');
  await taskRow.getByTitle('1 bound session', { exact: true }).waitFor();
  const linkedTitle = 'Live board link ' + id;
  const linked = await account('sessions', { title: linkedTitle });
  await account('tasks/' + run.taskId + '/sessions', { session_id: linked.id });
  const card = drawer.getByRole('list', { name: 'Task sessions' }).getByRole('listitem').filter({
    has: page.getByRole('heading', { name: linkedTitle, exact: true }),
  });
  await card.locator('summary').click();
  await card.getByText(linked.id, { exact: true }).waitFor();
  await taskRow.getByTitle('2 bound sessions', { exact: true }).waitFor();
  assert.equal(await description.inputValue(), 'Pending task description');
  console.log('Verified simulated Windows upload, incremental review retry, preserved edits, live board and drawer, owner isolation, heartbeat expiry, recovery and Stop without page reload.');
} finally {
  await browser.close();
}
