import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import postgres from 'postgres';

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
const source = 'https://docs.example.org/guide/working-with-tools/command-execution';
const commands = ['cd', 'ls', 'python -m pytest', 'npm run dev'];
// A busy turn puts the source on the second page of the event list.
// These are point events. They must not extend the recorded tool intervals.
const searches = Array.from({ length: 48 }, (_, i) =>
  item(5460 + i, 'web_search_call', { action: { type: 'search', query: 'omit-query-' + i } }));
const rows = [
  { type: 'session_meta', payload: { id: native_id } },
  marker(0, 'task_started'),
  item(10, 'message', { role: 'user', content: 'Show the first result.' }),
  item(100, 'function_call', { name: 'exec_command', call_id: 'omit-call',
    arguments: JSON.stringify({ cmd: 'cd /omit-path && ls -a && python -m pytest omit-test.py && npm run dev' }) }),
  item(850, 'function_call_output', { call_id: 'omit-call', output: 'omit-private-output' }),
  item(900, 'message', { role: 'assistant', content: 'Here is the first result.', usage }),
  marker(1000, 'task_complete', {time_to_first_token_ms: 80}),
  marker(5000, 'task_started'),
  item(5010, 'message', { role: 'user', content: 'Show the second result.' }),
  item(5070, 'custom_tool_call', { name: 'apply_patch', call_id: 'omit-edit', input: 'omit-file-path' }),
  item(5110, 'custom_tool_call_output', { call_id: 'omit-edit', output: 'omit-output', status: 'failed' }),
  item(5200, 'function_call', { name: 'wait_agent', namespace: 'multi_agent_v1', call_id: 'omit-wait', arguments: 'omit-worker' }),
  item(5450, 'function_call_output', { call_id: 'omit-wait', output: 'omit-results' }),
  ...searches,
  item(5550, 'web_search_call', { action: { type: 'open_page', url: source + '?token=omit-secret#omit-fragment' } }),
  // The first-token wait sits inside the wait for the other agent. These
  // clocks overlap, and token_count describes the same response again.
  record('token_usage_record', 5590, { thread_id: native_id, turn_id: 'omit-turn-2', response_id: 'omit-response',
    request_started_at_ms: Date.UTC(2026, 2, 3) + 5200, first_token_at_ms: Date.UTC(2026, 2, 3) + 5240, usage }),
  marker(5600, 'token_count', { response_id: 'omit-response',
    info: { last_token_usage: usage, total_token_usage: { total_tokens: 76 } } }),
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
const caps = await sync();
for (const key of ['stats_version', 'stats_timing_version', 'stats_detail_version']) assert.equal(caps[key], 1, key);
await sync();
assert.equal(uploads, 1, 'Opting in on the active fixture should deliver one idempotent batch');
const { events, next } = await read(owner);
assert.equal(next, null);
assert.equal(events.length, 13 + searches.length);
const response = events.find(e => e.action === 'response_elapsed');
assert.equal(response.end_ms - response.start_ms, 390);
assert.equal(response.usage.total, 38);
const modelWait = events.find(e => e.action === 'model_wait');
assert.equal(modelWait.end_ms - modelWait.start_ms, 40);
assert.equal(modelWait.usage, undefined);
assert.equal(events.filter(e => e.detail?.name === 'web.search' && !e.detail.sources).length, searches.length);
assert.deepEqual(events.find(e => e.detail?.name === 'web.open_page')?.detail, { name: 'web.open_page', sources: [source] });
assert.equal(events.find(e => e.action === 'agent_wait')?.tool, 'agent');
const initialWait = events.find(e => e.action === 'turn_ttft');
assert.equal(initialWait.end_ms - initialWait.start_ms, 80);
const command = events.find(e => e.tool === 'exec_command');
assert.deepEqual(command.detail, { name: 'exec_command', commands });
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

async function inspectSteps(panel, phone) {
  const activate = control => phone ? control.tap() : control.press('Enter');
  const kind = role(panel, 'combobox', 'Event kind');
  const turn = role(panel, 'combobox', 'Turn');
  const query = role(panel, 'searchbox', 'Filter session stats');
  const list = role(panel, 'region', 'Events in view');
  const pager = role(list, 'navigation', 'event list pages');
  const detail = role(panel, 'region', 'Event details');
  const items = list.getByRole('listitem');
  const inspect = async name => {
    await activate(list.getByRole('button', { name }));
    await detail.waitFor();
    // Inspection moves keyboard focus on the next frame. Wait for that
    // handoff so Enter cannot activate Back to list instead of the next step.
    if (!phone) await button(panel, 'Back to list').and(panel.locator(':focus')).waitFor();
  };
  const showList = async () => {
    await activate(button(panel, 'Event list'));
    await list.waitFor();
  };
  const fits = async section => {
    assert.ok(await section.evaluate(el => {
      const aside = el.closest('aside');
      const bounds = aside.getBoundingClientRect();
      return bounds.left >= -1 && bounds.right <= innerWidth + 1 && aside.scrollWidth <= aside.clientWidth + 1;
    }), 'Event names, sources and paging must fit the inspector');
  };

  await showList();
  await fits(list);
  assert.equal(await items.count(), 50);
  assert.match(await pager.innerText(), /1 of 2/);
  assert.ok(await button(pager, 'Previous event list').isDisabled());
  await activate(button(pager, 'Next event list'));
  await pager.getByText('2 of 2').waitFor();
  assert.equal(await items.count(), events.filter(e => e.kind !== 'round').length - 50);
  assert.ok(await button(pager, 'Next event list').isDisabled());
  const link = parent => role(parent, 'link', source);
  assert.equal(await link(list).getAttribute('href'), source);
  await inspect(/web\.open_page/);
  await fits(detail);
  assert.match(await detail.innerText(), /Timestamp only/);
  assert.equal(await link(detail).getAttribute('href'), source);
  assert.equal(await link(detail).getAttribute('rel'), 'noopener noreferrer');
  assert.equal(await link(detail).getAttribute('referrerpolicy'), 'no-referrer');
  await activate(button(detail, 'Previous event'));
  await detail.getByText('No public source URL was recorded for this lookup.').waitFor();
  assert.equal(await detail.getByRole('link').count(), 0);
  await activate(button(detail, 'Next event'));
  await link(detail).waitFor();
  await activate(button(panel, 'Back to list'));
  await pager.getByText('2 of 2').waitFor();
  await activate(button(list, 'First'));
  await pager.getByText('1 of 2').waitFor();
  await activate(button(list, 'Last'));
  await pager.getByText('2 of 2').waitFor();
  await activate(button(pager, 'Previous event list'));
  await pager.getByText('1 of 2').waitFor();

  await kind.selectOption('web');
  await query.fill('docs.example.org');
  await showList();
  assert.equal(await items.count(), 1);
  await inspect(/web\.open_page/);
  await activate(button(detail, 'Token reports for turn 2'));
  await list.waitFor();
  assert.equal(await kind.inputValue(), 'tokens');
  assert.equal(await turn.inputValue(), '2');
  assert.equal(await query.inputValue(), '');
  assert.equal(await items.count(), 1);
  await inspect(/38 tokens/);
  await role(detail, 'heading', 'Response time').waitFor();
  assert.match(await detail.innerText(), /390 ms/);
  assert.match(await detail.innerText(), /Tokens reported for this response/);
  assert.match(await detail.innerText(), /Cached\s*12/);
  assert.match(await detail.innerText(), /Reasoning\s*3/);

  await turn.selectOption('0');
  await showList();
  assert.equal(await items.count(), 2, 'The two reports must exclude aggregate turns and individual tools');
  await activate(items.first().getByRole('button'));
  await role(detail, 'heading', 'Messages').waitFor();
  assert.match(await detail.innerText(), /Timestamp only/);
  assert.match(await detail.innerText(), /Total\s*38/);
  await kind.selectOption('command');
  await query.fill('npm run dev');
  await showList();
  assert.equal(await items.count(), 1);
  await inspect(/exec_command/);
  await fits(detail);
  const text = await detail.innerText();
  assert.ok(text.includes(commands.join(' → ')));
  assert.match(text, /no separate token count/);
  assert.doesNotMatch(text, /omit-|38 tokens/);
  await activate(button(panel, 'Reset stats filters'));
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
  const chart = role(panel, 'group', 'Session timeline');
  const detail = role(panel, 'region', 'Event details');
  const list = role(panel, 'region', 'Selected events');
  const ruler = role(panel, 'slider', 'Time cursor');
  const selected = page.locator('article[data-stats-selected=true]');
  const lane = name => chart.locator('[data-lane="'+name+'"]');
  const fit = async () => {
    assert.ok(await panel.evaluate(el => {
      const r = el.getBoundingClientRect();
      return r.width > 200 && r.height > 100 && r.left >= -1 && r.right <= innerWidth + 1 &&
        r.bottom <= innerHeight + 1 && document.documentElement.scrollWidth <= innerWidth + 1;
    }), 'Bottom dock must fit the viewport');
  };
  const onChart = async () => {
    if (phone && await button(panel,'Timeline').isVisible()) await button(panel,'Timeline').tap();
    await chart.waitFor();
  };
  await chart.waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await panel.getByRole('table').count(), 0);
  assert.ok(await chart.locator('[data-timing=span]').count() >= 5);
  assert.ok(await chart.locator('[data-timing=point]').count() >= 1);
  assert.match(await lane('agent_wait').innerText(), /250 ms/);
  assert.match(await lane('turn_ttft').innerText(), /80 ms/);
  assert.match(await lane('unmeasured').innerText(), /4\.74 s/);
  assert.equal(await lane('idle').count(), 0);
  const summary = panel.locator('summary');
  assert.match(await summary.innerText(), /Tokens\s*76/);
  assert.match(await summary.innerText(), /2 turns/);
  assert.match(await summary.innerText(), /Timed\s*1\.26 s/);
  assert.match(await summary.innerText(), /Elapsed\s*6 s/);
  await summary.click();
  assert.match(await panel.locator('details').innerText(), /Cached\s*24/);
  assert.match(await panel.locator('details').innerText(), /Reasoning\s*6/);
  assert.match(await panel.locator('details').innerText(), /Turn time\s*2 s/);
  assert.match(await panel.locator('details').innerText(), /All recorded waits\s*330 ms/);
  assert.match(await panel.locator('details').innerText(), /Response time\s*390 ms/);
  assert.match(await panel.locator('details').innerText(), /Model wait\s*40 ms/);
  await summary.click();
  const beforeInspection = reads;
  await inspectSteps(panel, phone);
  await onChart();
  assert.equal(reads, beforeInspection, 'Looking up a recorded step must not refetch the timeline');
  await fit();
  const handle = role(panel, 'separator', 'Resize session stats');
  const old = await handle.getAttribute('aria-valuenow');
  await handle.press('ArrowUp');
  assert.notEqual(await handle.getAttribute('aria-valuenow'), old);
  await handle.press('ArrowDown');
  await handle.press('Home');
  const pinned = await toggle.evaluate(async button => {
    const pane = document.getElementById(button.getAttribute('aria-controls'));
    const plot = pane.querySelector('[aria-label="Session timeline"]');
    const cursor = plot.querySelector('output');
    const top = el => el.getBoundingClientRect().top;
    pane.scrollTop += top(plot)-top(pane)+40;
    await new Promise(resolve => requestAnimationFrame(resolve));
    const visible = top(plot) < top(pane)-10 && top(cursor) >= top(pane)-1 &&
      cursor.getBoundingClientRect().bottom <= pane.getBoundingClientRect().bottom;
    pane.scrollTop = 0;
    return visible;
  });
  assert.ok(pinned, 'The measurement readout must stay visible while scrolling the action rows');
  await handle.dblclick();
  await ruler.scrollIntoViewIfNeeded();
  const box = await ruler.boundingBox();
  assert.ok(box.width > 65);
  const x = ms => box.x + Math.max(1,box.width*ms/6000);
  const y = box.y+18;
  if (phone) {
    const cd = await page.context().newCDPSession(page);
    const send = (type, t) => cd.send('Input.dispatchTouchEvent', {type, touchPoints:t==null?[]:[{x:x(t),y}]});
    await send('touchStart',1000);
    for (let i=1;i<=8;i++) await send('touchMove',1000-i*125);
    await send('touchEnd');
    await cd.detach();
  } else {
    await page.mouse.move(x(0),y);
    await page.mouse.down();
    await page.mouse.move(x(1000),y+5,{steps:7});
    assert.match(await chart.locator('output').innerText(), /^Δ /);
    await page.mouse.up();
  }
  await list.waitFor();
  assert.ok(await list.getByRole('listitem').count()>=3);
  await list.getByRole('button',{name:/exec_command/}).click();
  assert.match(await detail.innerText(),/750 ms/);
  assert.equal(await selected.count(),0,'Inspecting a selection must not jump to the transcript');
  await button(panel,'Back to selection').click();
  await list.waitFor();
  if (!phone) {
    await lane('turns').locator('button[data-stats-kind]').first().click();
    await role(detail, 'heading', 'Turns').waitFor();
    await button(panel,'Back to selection').click();
    await list.waitFor();
  }
  await button(panel,'Zoom to selection').click();
  await onChart();
  const length = async () => ruler.evaluate(el => Number(el.max)-Number(el.min));
  assert.ok(await length()<=1010);
  if (await button(panel,'Clear').isVisible()) await button(panel,'Clear').click();
  await button(panel,'Fit session').click();
  assert.equal(await length(),6000);
  if (!phone) {
    await ruler.scrollIntoViewIfNeeded();
    const b = await ruler.boundingBox();
    const anchor = Math.round(b.x+b.width*.3);
    const fraction = (anchor-b.x)/b.width;
    await page.mouse.move(anchor,b.y+20);
    await page.mouse.wheel(0,-145);
    await page.waitForFunction(()=>{const el=document.querySelector('input[aria-label="Time cursor"]');return el&&Number(el.max)-Number(el.min)<6000});
    const min = Number(await ruler.getAttribute('min'));
    assert.ok(Math.abs(min + fraction*await length() - Date.UTC(2026,2,3)-6000*fraction)<3, 'Wheel shifted the time at the pointer');
    await button(panel,'Fit session').click();
    await ruler.focus();
    await ruler.press('Home');
    await ruler.press('Shift+ArrowRight');
    await detail.waitFor();
    assert.match(await detail.innerText(), /1 ms/);
    await button(panel,'Clear').click();
  }
  await role(panel, 'combobox', 'Event kind').selectOption('tool');
  for (const name of ['command', 'edit', 'agent_wait']) assert.equal(await lane(name).locator('button[data-stats-kind=tool]').count(), 1);
  assert.equal(await chart.locator('button[data-stats-kind=model]').count(), 0);
  await lane('web').locator('button[data-stats-kind=cluster]').first().waitFor();
  await role(panel, 'combobox', 'Turn').selectOption('1');
  assert.equal(await length(),1000);
  const query = role(panel, 'searchbox', 'Filter session stats');
  await query.fill('exec_command');
  const tool = lane('command').locator('button[data-stats-kind]');
  await tool.waitFor();
  const ordinal = await tool.getAttribute('data-message-ordinal');
  if (phone) await tool.tap(); else await tool.press('Enter');
  await detail.waitFor();
  assert.match(await detail.innerText(),/exec_command/);
  assert.equal(await selected.count(),0);
  await button(panel,'Go to message').click();
  const context = role(selected, 'region', 'Selected operation');
  await context.waitFor();
  assert.equal(await selected.getAttribute('aria-label'), 'Message #' + ordinal);
  assert.match(await selected.innerText(), /Show the first result/);
  assert.match(await context.innerText(), /exec_command/);
  assert.match(await context.innerText(), /750 ms/);
  await button(panel, 'Reset stats filters').click();
  await role(panel, 'combobox', 'Turn').selectOption('2');
  await lane('agent_wait').locator('button[data-stats-kind]').click();
  assert.match(await detail.innerText(),/Subagent wait/);
  await onChart();
  await lane('edit').locator('button[data-stats-kind]').click();
  assert.match((await detail.innerText()).toLowerCase(), /failed/);
  const received = page.waitForResponse(res => res.url() === statsApi && res.status() === 200);
  await button(panel, 'Refresh session stats').click();
  await received;
  await detail.waitFor();
  assert.match(await detail.innerText(),/apply_patch/);
  await fit();
  await button(panel, 'Close session stats').click();
  await panel.waitFor({ state: 'hidden' });
  const anchor = button(page, 'Show stats for message #' + ordinal);
  await anchor.click();
  await detail.waitFor();
  assert.ok((await detail.innerText()).includes('Message #'+ordinal));
  await button(panel, 'Go to message').press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.doesNotMatch(await page.locator('body').innerText(), /omit-/);
  console.log('Verified ' + (phone?'dark phone':'desktop') + ' action rows, waits, drag, event pages, source links, commands, turn reports, zoom, refresh and both navigation directions.');
}

// Run after the independent Approval fixture checks. Only the disposable
// Jenkins database can receive these additional sessions and dated events.
async function comparisonFixtures() {
  const database = process.env.PCP_TEST_DATABASE_URL;
  assert.ok(/^postgresql:\/\/postgres:[0-9a-f]{64}@pcp-approval-\d+-\d+-db:5432\/pcp_test$/.test(database),
    'Stats comparison requires the disposable Jenkins database');
  const sql = postgres(database, { max: 1, connect_timeout: 5 });
  try {
    await sql.begin(async tx => {
      await tx`INSERT INTO projects(id,canonical_key,display_name,owner_user_id) VALUES
        ('stats-iris','name:stats-iris','Iris','reviewer'),
        ('stats-cedar','name:stats-cedar','Cedar','reviewer')`;
      await tx`INSERT INTO sessions(id,title,owner_user_id,project_id,created_at)
        SELECT 'stats-extra-' || n, 'Comparison ' || n, 'reviewer',
          CASE WHEN n = 1 THEN 'stats-iris' WHEN n IN (2,12) THEN 'stats-cedar' END,
          now() - (CASE WHEN n = 12 THEN 19 ELSE n END) * interval '1 day' FROM generate_series(1,12) AS fixture(n)`;
      await tx`INSERT INTO messages(id,session_id,ordinal,role,content,external_message_id,observed_at)
        SELECT 'stats-message-' || n, 'stats-extra-' || n, 1, 'assistant', 'omit-chart-content',
          repeat('a',64) || ':' || n, now() - (CASE WHEN n = 12 THEN 19 ELSE n END) * interval '1 day'
        FROM (VALUES (1),(2),(12)) AS fixture(n)`;
      await tx`INSERT INTO session_stats(session_id,event_key,message_id,message_key,kind,state,sequence,
          end_ms,input_tokens,output_tokens,cached_tokens,reasoning_tokens,total_tokens)
        SELECT 'stats-extra-' || n, lpad(seq::text,64,'0'), 'stats-message-' || n,
          repeat('a',64) || ':' || n, 'model', 'complete', seq,
          floor(extract(epoch FROM now() - ago * interval '24 hours') * 1000)::bigint,
          inp, outp, CASE WHEN n=12 AND seq=2 THEN NULL ELSE inp / 2 END, outp / 2, inp + outp
        FROM (VALUES (1,1,4,120,20),(1,2,3,24,16),(1,3,1,10,30),
          (2,1,4,0,0),(2,2,3,4,1),(2,3,1,40,20),(12,1,19,900,60),(12,2,19,8,2)) AS fixture(n,seq,ago,inp,outp)`;
    });
  } finally { await sql.end({ timeout: 3 }); }
}

async function charts(page, phone, data) {
  const projects = role(page, 'region', 'Tokens by project');
  const day = role(projects, 'slider', 'Inspect token day');
  const details = role(projects, 'region', 'Daily token details');
  const iris = details.getByRole('row').filter({ hasText: 'Iris' });
  const cedar = details.getByRole('row').filter({ hasText: 'Cedar' });
  await iris.waitFor();
  await cedar.waitFor();
  await projects.locator('summary').click();
  const search = role(projects, 'searchbox', 'Find a project');
  await search.fill('iris');
  await role(projects, 'checkbox', 'Iris').waitFor();
  assert.equal(await projects.getByRole('checkbox').count(), 1);
  await button(projects, 'Show only Iris').click();
  await cedar.waitFor({ state: 'hidden' });
  await projects.locator('summary').click();
  assert.equal(await projects.locator('[data-series]').count(), 1);
  const path = await projects.locator('[data-series]').getAttribute('d');
  assert.equal((path.match(/M/g) || []).length, 2, 'Unmeasured days must interrupt the line');
  assert.equal((path.match(/L/g) || []).length, 1, 'Adjacent measured days must be connected');
  await role(iris, 'cell', '40').waitFor();
  await role(iris, 'cell', '220').waitFor();
  if (phone) await button(details, 'Previous day').tap(); else await day.press('ArrowLeft');
  await iris.getByText('Unmeasured', { exact: true }).waitFor();
  assert.match(await day.getAttribute('aria-valuetext'), /Iris Unmeasured/);
  await day.press('ArrowLeft');
  await iris.getByText('40', { exact: true }).waitFor();
  await role(projects, 'combobox', 'Token measure').selectOption('input');
  await iris.getByText('10', { exact: true }).waitFor();
  await day.press('Home');
  assert.equal(await day.getAttribute('aria-valuenow'), '1');
  await day.press('End');
  assert.equal(await day.getAttribute('aria-valuenow'), String(data.days));
  await role(projects, 'combobox', 'Token measure').selectOption('total');
  await projects.locator('summary').click();
  await button(projects, 'Reset projects').click();
  await projects.locator('summary').click();
  await cedar.waitFor();

  const actions = role(page, 'region', 'Time by action');
  const actionPie = role(actions, 'group', 'Time by action pie chart');
  const commands = actionPie.getByRole('button').filter({ hasText: 'Commands' });
  await commands.press('Enter');
  assert.equal(await commands.getAttribute('aria-pressed'), 'true');
  const sum = data.actions.reduce((n, row) => n + (row.duration_ms ?? 0), 0);
  const share = (750 / sum).toLocaleString('en-US', { style: 'percent', maximumFractionDigits: 1 });
  await role(actions, 'region', 'Time by action details').getByText('Commands · 750 ms · ' + share, { exact: true }).waitFor();
  const pie = role(page, 'group', 'Token use pie chart');
  assert.equal(await pie.locator('path[data-slice]').count(), 2, 'Token subsets must not become additional slices');
  const output = pie.getByRole('button').filter({ hasText: 'Output' });
  if (phone) {
    const svg = pie.locator('svg[viewBox="0 0 200 200"]');
    await svg.scrollIntoViewIfNeeded();
    const { x, y } = await svg.evaluate((node, { input, output }) => {
      const angle = -Math.PI / 2 - Math.PI * output / (input + output);
      const point = new DOMPoint(100 + 55 * Math.cos(angle), 100 + 55 * Math.sin(angle)).matrixTransform(node.getScreenCTM());
      return { x: point.x, y: point.y };
    }, data.summary.usage);
    await page.touchscreen.tap(x, y);
  } else await output.press('Space');
  await role(page, 'region', 'Token use details').getByText(/^Reasoning output ·/).waitFor();
  assert.equal(await output.getAttribute('aria-pressed'), 'true');
}

async function efficiency(page, phone, data) {
  const panel = role(page, 'region', 'Efficiency');
  const overall = data.efficiency.overall;
  assert.deepEqual(overall.waiting, data.summary.paired);
  assert.deepEqual(overall.turns, { count: 2, reported: 2, p50_ms: 1000, p95_ms: 1000 });
  assert.deepEqual(overall.ttft, { count: 1, reported: 1, p50_ms: 80, p95_ms: 80 });
  assert.equal(overall.usage_events, 10);
  assert.deepEqual(overall.complete, { count: 9, fresh: 585, cached: 573, output: 163 });
  assert.equal(overall.output.tokens, 165);
  await panel.getByText('Median · 80 ms at p95', { exact: true }).waitFor();
  await panel.getByText(/Sparse/).first().waitFor();

  let reads = 0, leaked = false;
  const monitor = request => {
    if (request.url().startsWith(api('stats')) || request.method() !== 'GET') reads++;
    if ((request.url() + (request.postData() ?? '')).includes('2.001314')) leaked = true;
  };
  page.on('request', monitor);
  const compare = panel.locator('summary').filter({ hasText: 'Compare similar work' });
  if (phone) await compare.tap(); else await compare.press('Enter');
  const project = role(panel, 'combobox', 'Project to compare');
  await project.selectOption({ label: 'Iris' });
  await panel.getByText(/both halves/).waitFor();
  await project.selectOption({ label: 'Cedar' });
  const table = panel.locator('dl[aria-label="Project comparison"]');
  await table.getByText('450', { exact: true }).waitFor();
  await table.getByText('22', { exact: true }).waitFor();
  const calc = panel.locator('summary').filter({ hasText: 'What-if calculator' });
  if (phone) await calc.tap(); else await calc.press('Enter');
  await panel.getByText(/9 of 10 usage events.*1 excluded/).waitFor();
  const rate = name => role(panel, 'textbox', name + ' rate');
  const input = rate('Uncached input'), cached = rate('Cached input'), output = rate('Output');
  const estimate = panel.locator('output[aria-label="Estimated cost"]');
  for (const field of [input, cached, output]) assert.equal(await field.inputValue(), '');
  await input.fill('2.001314');
  await cached.fill('0.5');
  assert.doesNotMatch(await estimate.innerText(), /Estimate ·/);
  await output.fill('-1');
  assert.equal(await output.getAttribute('aria-invalid'), 'true');
  assert.doesNotMatch(await estimate.innerText(), /Estimate ·/);
  await output.fill('10');
  const cost = (585 * 2.001314 + 573 * 0.5 + 163 * 10) / 1_000_000;
  await estimate.getByText('Estimate · ' + cost.toLocaleString('en-US', { maximumSignificantDigits: 8 }),
    { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await page.evaluate(() => !JSON.stringify([localStorage, sessionStorage]).includes('2.001314')));
  await button(panel, 'Clear rates').click();
  for (const field of [input, cached, output]) assert.equal(await field.inputValue(), '');
  assert.doesNotMatch(await estimate.innerText(), /Estimate ·/);
  await calc.click();
  await compare.click();
  page.off('request', monitor);
  assert.equal(leaked, false, 'Rates must stay in memory');
  assert.equal(reads, 0, 'Project comparisons and estimates must run without new API requests');
}

async function pages(page, phone, report, initial) {
  const table = role(report, 'table', 'Session comparison');
  const sort = role(report, 'combobox', 'Sort sessions');
  const limit = role(report, 'combobox', 'Sessions per page');
  async function update(action, expected) {
    const [response] = await Promise.all([page.waitForResponse(r => r.url().startsWith(api('stats?'))), action()]);
    assert.equal(response.status(), 200);
    const data = await response.json();
    for (const [key, value] of Object.entries(expected)) assert.equal(data[key], value, key);
    assert.equal(data.total, initial.total);
    assert.deepEqual(data.summary, initial.summary, 'Paging must not change summary coverage or totals');
    assert.deepEqual(data.efficiency, initial.efficiency, 'Comparisons must use all pages');
    await report.locator('table[aria-busy=false]').waitFor();
    await table.locator('tbody tr').first().getByRole('heading', { name: data.sessions[0].title, exact: true }).waitFor();
    assert.equal(await table.getByRole('link', { name: 'View timeline' }).count(), data.sessions.length);
    return data;
  }
  assert.equal(initial.sort, 'input');
  assert.equal(initial.order, 'desc');
  assert.equal(initial.sessions[0].id, 'stats-extra-12', 'Open on the most input across all pages');
  await table.locator('tbody tr').first().getByRole('heading', {name:'Comparison 12',exact:true}).waitFor();
  const recent = await update(() => sort.selectOption('recent'), {page:1,sort:'recent',order:'desc'});
  assert.ok(recent.has_more && !recent.sessions.some(row => row.id === 'stats-extra-12'));
  await update(() => button(report, 'Next page').click(), { page: 2, sort: 'recent' });
  await role(table, 'heading', 'Comparison 12').waitFor();
  const input = await update(() => phone ? sort.selectOption('input') : button(report, 'Sort by input tokens').press('Enter'),
    { page: 1, sort: 'input', order: 'desc' });
  assert.equal(input.sessions[0].id,'stats-extra-12');
  assert.equal(input.sessions[0].usage.input,908);
  await table.locator('tbody [data-metric="input"]').first().getByText('908',{exact:true}).waitFor();
  assert.doesNotMatch(await table.innerText(),/Unassigned|Activity unknown|Recording unverified/);
  const descending = await update(() => phone ? sort.selectOption('tokens') : button(report, 'Sort by total tokens').press('Enter'),
    { page: 1, sort: 'tokens', order: 'desc' });
  assert.equal(descending.sessions[0].id, 'stats-extra-12', 'Sort must include older pages');
  const ascending = await update(() => button(report, 'Sort ascending').click(), { page: 1, sort: 'tokens', order: 'asc' });
  assert.notEqual(ascending.sessions[0].id, descending.sessions[0].id);
  assert.equal(ascending.sessions.at(-1).usage.total, null);
  await update(() => limit.selectOption('25'), { limit: 25, has_more: false });
  assert.equal(await button(report, 'Next page').count(), 0);
  await update(() => sort.selectOption('waiting'), { sort: 'waiting', order: 'desc' });
  const reload = page.waitForResponse(r=>r.url().startsWith(api('stats?')) && r.ok());
  await button(page,'Refresh stats').click();
  const refreshed = await (await reload).json();
  assert.equal(refreshed.sort,'waiting');
  assert.equal(refreshed.limit,25);
  await table.waitFor();
  assert.equal(await limit.inputValue(),'25');
  assert.equal(await sort.inputValue(),'waiting');
}

async function personalStats(page, phone, session) {
  await page.bringToFront();
  if (phone) await page.setViewportSize({ width: 320, height: 680 });
  const report = role(page, 'region', 'Compare sessions');
  const actions = role(page, 'region', 'Time by action');
  const ranges = role(page, 'group', 'Session activity window');
  const timeline = 'a[href^="/dashboard?session=' + sid + '&stats=1"]';
  const row = report.getByRole('row').filter({ has: page.locator(timeline) });
  const open = role(row, 'link', 'View timeline');
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  let reads = 0;
  const countReads = request => { if (/\/api\/v1\/sessions\/[^/]+\/stats(?:\?|$)/.test(request.url())) reads++; };
  page.on('request', countReads);
  await page.goto(host + '/stats');
  await role(page, 'heading', 'Stats').waitFor();
  await open.waitFor();
  assert.equal(await button(ranges, '30 days').getAttribute('aria-pressed'), 'true');
  assert.equal(await role(page, 'link', 'View all sessions').getAttribute('href'), '/dashboard');
  let snapshot;
  for (const days of [7, 90, 30]) {
    const changed = page.waitForResponse(response => response.url() === api('stats?days=' + days + '&sort=input&order=desc'));
    const option = button(ranges, days + ' days');
    if (phone) await option.tap(); else await option.press('Enter');
    const response = await changed;
    assert.equal(response.status(), 200);
    assert.match(response.headers()['cache-control'] || '', /\bno-store\b/i);
    snapshot = await response.json();
    assert.equal(snapshot.days, days);
    await open.waitFor();
    assert.equal(await open.getAttribute('href'), '/dashboard?session=' + sid + '&stats=1' +
      (days === 30 ? '' : '&stats_days=' + days));
    assert.equal(await option.getAttribute('aria-pressed'), 'true');
  }
  await actions.getByText('Commands', { exact: true }).waitFor();
  await actions.getByText('Editing files', { exact: true }).waitFor();
  await charts(page, phone, snapshot);
  await efficiency(page, phone, snapshot);
  await button(actions, 'Waits only').click();
  await actions.getByText('Subagent wait', { exact: true }).waitFor();
  assert.equal(await actions.getByText('Commands', { exact: true }).count(), 0);
  await button(actions, 'Waits only').click();
  await pages(page, phone, report, snapshot);
  await role(row, 'heading', session.title).waitFor();
  await row.getByText('76', { exact: true }).waitFor();
  await row.locator('[data-metric="failures"]').getByText('1', { exact: true }).waitFor();
  assert.doesNotMatch(await row.innerText(),/Unmeasured|Activity unknown|Recording unverified/);
  await button(row, 'Details').click();
  const details = role(report, 'region', session.title);
  await details.waitFor();
  assert.equal(await report.locator('tbody [aria-expanded=true]').count(), 1);
  for (const [name, value] of [['Input', 60], ['Cached input', 24], ['Output', 16], ['Reasoning output', 6]]) {
    const pair = details.locator('dl > div').filter({ has: page.getByText(name, { exact: true }) });
    assert.equal(await pair.locator('dd').innerText(), String(value));
  }
  assert.ok(await fits(), 'Session comparison overflows the viewport');
  assert.equal(reads, 0, 'The overview must not fetch individual timelines');
  assert.doesNotMatch(await page.locator('main').innerText(), /omit-|first result|second result/i);
  page.off('request', countReads);
  if (phone) await open.tap(); else await open.click();
  await page.waitForURL(dashboard + '&stats=1');
  await role(page, 'group', 'Session timeline').waitFor();
  await button(page, 'Close session stats').click();
  await role(page, 'region', 'Session stats panel').waitFor({ state: 'hidden' });
  await page.waitForURL(dashboard);
}

// approval_test.sh has just restored the session used by approval_browser.
// Its decisions are real, and its messages have timestamps but no telemetry.
async function approvalRefresh(page, data) {
  const session = data.sessions.find(row => row.id !== sid && row.wait_ms > 0);
  assert.ok(session && data.actions.some(row => row.lane === 'decision'), 'Expected the restored Approval fixture');
  assert.equal(session.failures, null);
  assert.equal(session.retries, null);
  assert.equal(session.tools, null);
  async function change(enabled) {
    const response = await fetch(api('components'), {
      method: 'PATCH', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { cookie: '__Host-pcp_session=' + process.env.PCP_PHONE_SESSION,
        'x-pcp-csrf': process.env.PCP_PHONE_CSRF, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'contextapproval', enabled }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).components.find(item => item.id === 'contextapproval')?.enabled, enabled);
  }
  async function disableWhileVisible(url, verify) {
    try {
      await change(false);
      // Respect the settings hook's one-second focus debounce. A visibility
      // change would refresh both views even without a settings update.
      await page.waitForTimeout(1100);
      const [response] = await Promise.all([
        page.waitForResponse(url),
        page.evaluate(() => window.dispatchEvent(new Event('focus'))),
      ]);
      assert.equal(response.status(), 200);
      await verify(await response.json());
    } finally {
      await change(true);
    }
  }
  await page.goto(host + '/stats');
  const actions = role(page, 'region', 'Time by action');
  const comparison = role(page, 'region', 'Compare sessions').getByRole('row').filter({
    has: page.locator('a[href="/dashboard?session=' + session.id + '&stats=1"]'),
  });
  await comparison.waitFor();
  for (const metric of ['failures', 'retries', 'tools']) {
    const cell = comparison.locator('[data-metric="' + metric + '"]');
    if (await cell.count()) assert.match(await cell.textContent(),/No measurement reported/);
  }
  const decision = actions.getByText('PCP decision', { exact: true });
  await button(actions, 'Waits only').click();
  await decision.waitFor();
  await disableWhileVisible(api('stats?days=30&sort=input&order=desc'), async next => {
    assert.ok(!next.actions.some(row => row.lane === 'decision'));
    assert.deepEqual(next.efficiency.overall.waiting, next.summary.paired);
    assert.ok(next.efficiency.overall.waiting.count < data.efficiency.overall.waiting.count);
    assert.equal(next.sessions.find(row => row.id === session.id)?.wait_ms, null);
    await decision.waitFor({ state: 'hidden' });
    await actions.getByText('Subagent wait', { exact: true }).waitFor();
    assert.equal(await decision.count(), 0);
  });
  await page.goto(host + '/dashboard?session=' + session.id + '&stats=1');
  const chart = role(page, 'group', 'Session timeline');
  const lane = chart.locator('[data-lane="decision"]');
  await lane.waitFor();
  await disableWhileVisible(api('sessions/' + session.id + '/stats'), async next => {
    assert.equal(next.decision_waits?.length ?? 0, 0);
    await lane.waitFor({ state: 'hidden' });
    await chart.locator('[data-lane="messages"]').waitFor();
    assert.equal(await lane.count(), 0);
  });
  console.log('Verified that a second session disabling Approvals removes decision waits from both open Stats views.');
}

async function preferences(page) {
  async function overview(cookie, status = 200) {
    const response = await fetch(api('stats'), { headers: cookie ? { cookie: '__Host-pcp_session=' + cookie } : {},
      redirect: 'error', signal: AbortSignal.timeout(10000) });
    assert.equal(response.status, status);
    assert.match(response.headers.get('cache-control') || '', /\bprivate\b/i);
    assert.match(response.headers.get('cache-control') || '', /\bno-store\b/i);
    const body = await response.text();
    assert.ok(!/omit-|first result|second result|message_key|native_id|fingerprint/i.test(body));
    return JSON.parse(body);
  }
  await overview(null, 401);
  const other = await overview(process.env.PCP_OTHER_SESSION);
  assert.ok(!other.sessions.some(row => row.id === sid));
  const data = await overview(owner);
  assert.equal(data.days, 30);
  assert.equal(data.limit, 10);
  assert.ok(data.sessions.length <= data.limit);
  const session = data.sessions.find(row => row.id === sid);
  assert.equal(session?.usage.total, 76);
  assert.equal(session.failures, 1);
  assert.ok(session.wait_ms > 0 && session.timed_ms >= session.wait_ms);
  assert.ok(data.actions.some(row => row.lane === 'agent_wait' && row.duration_ms > 0));
  await page.bringToFront();
  await approvalRefresh(page, data);
  await comparisonFixtures();
  assert.ok(!(await overview(process.env.PCP_OTHER_SESSION)).trend.projects.length);
  await page.goto(host + '/profile');
  await role(page, 'heading', 'Personal sessions').waitFor();
  assert.equal(await page.locator('main a[href*="stats=1"]').count(), 0);
  await personalStats(page, false, session);
  const mobile = await newPage(true);
  try { await personalStats(mobile, true, session); }
  finally { await mobile.context().close(); }
  await page.bringToFront();
  console.log('Verified private Stats, time windows, waits, per-session tokens and timeline links on desktop and phone.');
  await page.goto(host + '/settings#components');
  const settings = role(page, 'region', 'Components');
  const nav = role(page, 'navigation', 'Primary');
  const trigger = button(nav, 'Jump to a page');
  const menu = role(nav, 'group', 'Page switcher');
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
  assert.deepEqual(await overview(owner), { disabled: true });
  await trigger.click();
  const enable = role(menu, 'link', 'Enable Stats in Settings');
  await enable.waitFor();
  assert.equal(await enable.getAttribute('href'), '/settings#components');
  assert.equal(await menu.getByRole('listitem').count(), 8);
  assert.equal(await nav.locator('a[href="/stats"]').count(), 0);
  await page.keyboard.press('Escape');
  await page.goto(host + '/stats');
  await page.getByText('Stats is off.', { exact: true }).waitFor();
  assert.equal(await role(page, 'region', 'Compare sessions').count(), 0);
  assert.equal(await page.locator('main a[href*="stats=1"]').count(), 0);
  await page.goto(host + '/profile');
  await role(page, 'heading', 'Personal sessions').waitFor();
  await page.goto(dashboard + '&stats=1');
  await button(page, 'Session connection').waitFor();
  assert.equal(await button(page, 'Session stats').count(), 0);
  await page.goto(host + '/settings#components');
  await settings.getByRole('checkbox', { name: 'Stats', exact: true, checked: false }).waitFor();
  await toggle(true);
  assert.equal((await read(owner)).events.length, events.length);
  assert.ok((await overview(owner)).sessions.some(row => row.id === sid));
  await trigger.click();
  assert.equal(await role(menu, 'link', 'Stats').getAttribute('href'), '/stats');
  await role(menu, 'link', 'Conditional Rules').click();
  await page.waitForURL('**/rules');
  await role(page, 'heading', 'Rules').waitFor();
  await button(page, 'Path and budget example').click();
  await page.getByText('Preview ready', { exact: true }).waitFor();
  await role(page, 'spinbutton', 'Byte budget').fill('0');
  await page.getByText('Preview blocked', { exact: true }).waitFor();
  await button(page, 'Reset example').click();
  await page.getByText('Preview ready', { exact: true }).waitFor();
  console.log('Verified the page switcher, saved opt-out and recovery, and a blocked and valid rule preview.');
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
