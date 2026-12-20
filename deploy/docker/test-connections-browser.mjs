// Run against an isolated initialized server/database, never a production user.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import postgres from 'postgres';

const exec = promisify(execFile);
const hash = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('hex');
const cli = 'adapters/codex/bin/pcp-sync.mjs';
let step = 'isolated fixture setup';

async function main() {
  const url = new URL(process.env.PCP_UI_BASE);
  const base = url.origin;
  const database = process.env.PCP_TEST_DATABASE_URL;
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.href === base + '/');
  assert.match(new URL(database).pathname, /^\/[a-z0-9_]*test[a-z0-9_]*$/i);
  const { chromium } = createRequire(`${process.env.PCP_PLAYWRIGHT_MODULES}/`)('playwright-core');
  const raw = postgres(database, { onnotice: () => {} });
  const root = await mkdtemp(join(tmpdir(), 'pcp-connections-e2e-'));
  const env = { HOME: root, PATH: process.env.PATH };
  let browser;
  let pageErrors = 0;

  async function signedInPage() {
    const uid = `usr_browser_${randomUUID()}`;
    const session = secret(), csrf = secret();
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name)
      VALUES (${uid},'https://fixture.test',${uid},'Connection test member')`;
    await raw`INSERT INTO web_sessions(id_hash,user_id,csrf_hash,expires_at)
      VALUES (${hash(session)},${uid},${hash(csrf)},now()+interval '1 hour')`;
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const cookie = { url: base.replace('http:', 'https:'), secure: true, sameSite: 'Lax' };
    await context.addCookies([
      { ...cookie, name: '__Host-pcp_session', value: session, httpOnly: true },
      { ...cookie, name: '__Host-pcp_csrf', value: csrf },
    ]);
    const page = await context.newPage();
    page.on('pageerror', () => { pageErrors++; });
    return page;
  }

  async function approve(page, link, shortCode = false) {
    const target = new URL(link);
    assert.equal(target.origin, base);
    assert.equal(target.pathname, '/settings/plugin-bind');
    if (shortCode) {
      const code = new URLSearchParams(target.hash.slice(1)).get('code');
      assert.ok(code);
      await page.goto(base + target.pathname, { waitUntil: 'networkidle' });
      await page.getByLabel('Device code').fill(code);
      await page.getByRole('button', { name: 'Review connection' }).click();
    } else {
      await page.goto(link);
    }
    await page.getByRole('button', { name: 'Approve this device' }).click();
    await page.waitForURL('**/settings#installed-plugins');
    await page.getByRole('heading', { name: 'Connections', exact: true }).waitFor();
  }

  async function login(page, name, shortCode = false) {
    const file = join(root, name + '.json');
    const child = spawn(process.execPath, [cli, 'login', '--base', base, '--config', file, '--no-browser'],
      { env, timeout: 90000, stdio: ['ignore', 'pipe', 'ignore'] });
    const completion = new Promise(resolve => {
      child.once('error', () => resolve(false));
      child.once('close', code => resolve(code === 0));
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    try {
      for (let i = 0; i < 400 && child.exitCode === null; i++) {
        const link = output.match(/https?:\/\/[^\s]+\/settings\/plugin-bind#[^\s]+\s/)?.[0].trim();
        if (link) {
          await approve(page, link, shortCode);
          assert.ok(await completion);
          const { token } = JSON.parse(await readFile(file, 'utf8'));
          const [instance] = await raw`SELECT id,device_id FROM plugin_instances WHERE token_hash=${hash(token)}`;
          assert.ok(instance);
          return { file, token, instance };
        }
        await delay(50);
      }
      throw Error('Missing helper approval URL');
    } finally {
      if (child.exitCode === null) child.kill();
      await completion;
    }
  }

  function request(token, path, body) {
    return fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000), redirect: 'error',
    });
  }

  try {
    step = 'Chromium startup';
    browser = await chromium.launch({
      headless: true, executablePath: process.env.PCP_CHROMIUM_EXECUTABLE, args: ['--no-sandbox'],
    });

    // Pair a real plugin on a separate account to exercise the owner boundary.
    step = 'plugin enrollment and single-use claim';
    const otherPage = await signedInPage();
    const otherToken = 'pcpi_' + secret();
    const api = otherPage.context().request;
    const started = await api.post(base + '/api/v1/plugin/bind/request', {
      data: { device_id: 'browser-' + randomUUID(), label: 'Plugin fixture', plugin_version: '0.4.4',
        platform: 'linux', capabilities: [], credential_hash: hash(otherToken) },
    });
    assert.equal(started.status(), 201);
    const binding = await started.json();
    await approve(otherPage, binding.approval_url);
    const poll = () => api.post(base + '/api/v1/plugin/bind/poll', {
      data: { bind_id: binding.bind_id, poll_code: binding.poll_code },
    });
    assert.equal((await poll()).status(), 200);
    assert.equal((await poll()).status(), 409);
    await otherPage.context().close();

    step = 'source helper login';
    const page = await signedInPage();
    const source = await login(page, 'source');
    step = 'verified helper upload and retry';
    const messages = [
      { external_id: 'turn-1', role: 'user', content: 'Browser migration fixture' },
      { external_id: 'turn-2', role: 'assistant', content: 'Verified continuation' },
    ];
    const input = join(root, 'transcript.json');
    await writeFile(input, JSON.stringify(messages));
    async function upload(native) {
      await exec(process.execPath, [cli, 'upload', '--config', source.file, '--file', input,
        '--native-id', native, '--title', 'Verify browser transcript migration'], { env, timeout: 30000 });
      const receipt = JSON.parse(await readFile(source.file + '.receipt.json', 'utf8'));
      assert.ok(receipt.session_id);
      return receipt.session_id;
    }
    const native = randomUUID();
    const sid = await upload(native);
    assert.equal(await upload(native), sid);
    const [count] = await raw`SELECT count(*)::int AS n FROM messages WHERE session_id=${sid}`;
    assert.equal(count.n, 2);
    const otherSession = await upload(randomUUID());
    assert.notEqual(otherSession, sid);

    step = 'cross-account handoff denial';
    const handoff = token => request(token, '/api/v1/plugin/handoff', { session_id: sid });
    const denied = await handoff(otherToken);
    assert.equal(denied.status, 404);
    assert.equal((await denied.json()).code, 'SOURCE_NOT_ACCESSIBLE');

    step = 'destination helper login by device code';
    const destination = await login(page, 'destination', true);
    step = 'owner resume without a separate grant';
    const { stdout } = await exec(process.execPath,
      [cli, 'resume', '--config', destination.file, '--session', sid], { env, timeout: 30000 });
    assert.match(stdout, /Browser migration fixture/);

    step = 'temporary destination activity reports';
    const panel = page.locator('#installed-plugins');
    const table = panel.getByRole('table', { name: 'Connections' });
    const destinationRow = table.locator(`#plugin-${destination.instance.id}`);
    const sourceRow = table.locator(`#plugin-${source.instance.id}`);
    const destinationNative = randomUUID();
    const report = () => request(destination.token, '/api/v1/plugin/presence', {
      native_id: destinationNative, completions: ['connection-fixture'],
    });
    assert.equal((await report()).status, 404);
    const editor = panel.getByRole('dialog', { name: /^Edit connection for / });
    const reports = panel.getByRole('dialog', { name: /^Activity reports for / });
    const submit = reports.getByRole('button', { name: 'Allow activity reports', exact: true });
    async function selectReport(row, instance, uuid) {
      await row.getByRole('button', { name: 'Edit', exact: true }).click();
      await editor.getByText(instance.id, { exact: true }).waitFor();
      await editor.getByText(instance.device_id, { exact: true }).waitFor();
      await editor.getByRole('button', { name: 'Allow Codex activity reports' }).click();
      await reports.getByRole('combobox').selectOption(sid);
      await reports.getByLabel('Reporting Codex session UUID').fill(uuid);
    }
    // Keep an unrelated credential draft behind the modal. Neither its scope
    // nor the destination of a report grant should change when both are open.
    const advanced = panel.locator('details').filter({ has: page.getByLabel('Credential name') });
    await advanced.locator('summary').click();
    await advanced.getByLabel('Purpose').selectOption('resume');
    await advanced.getByLabel('Access scope: one session').selectOption(otherSession);
    await selectReport(destinationRow, destination.instance, destinationNative);
    await submit.click();
    await reports.waitFor({ state: 'hidden' });
    await panel.getByRole('status').filter({ hasText: 'Codex activity reports allowed until' }).waitFor();
    assert.equal((await report()).status, 200);
    const [grant] = await raw`SELECT local_key FROM connection_sessions
      WHERE instance_id=${destination.instance.id} AND session_id=${sid} AND purpose='upload'
      AND expires_at > now() AND expires_at <= now() + interval '24 hours'`;
    assert.equal(grant.local_key, `${destination.instance.device_id}:codex:${destinationNative}`);

    // A temporary grant cannot replace a coding session's immutable device binding.
    step = 'original coding session binding';
    const remap = await request(destination.token, '/api/v1/plugin/sync', {
      native_id: destinationNative, fingerprint: hash(JSON.stringify(messages)), messages,
      title: 'Verify browser transcript migration',
    });
    assert.equal(remap.status, 403);
    assert.equal((await remap.json()).code, 'SESSION_OUTSIDE_CONNECTION_SCOPE');
    await selectReport(sourceRow, source.instance, native);
    const [protectedBinding] = await Promise.all([
      page.waitForResponse(r => r.url() === base + '/api/v1/connections/authorize' && r.request().method() === 'POST'),
      submit.click(),
    ]);
    assert.equal(protectedBinding.status(), 409);
    assert.equal((await protectedBinding.json()).code, 'PERMANENT_UPLOAD_BINDING_PROTECTED');
    await reports.getByRole('alert').filter({ hasText: 'This connection already records that session.' }).waitFor();
    await reports.getByRole('button', { name: 'Cancel' }).click();
    await reports.waitFor({ state: 'hidden' });
    assert.equal(await upload(native), sid);

    step = 'one-session resume credential';
    assert.equal(await advanced.getByLabel('Purpose').inputValue(), 'resume');
    assert.equal(await advanced.getByLabel('Access scope: one session').inputValue(), otherSession);
    await advanced.getByLabel('Credential name').fill('Transcript only fixture');
    await advanced.getByLabel('Access scope: one session').selectOption(sid);
    const [created] = await Promise.all([
      page.waitForResponse(r => r.url() === base + '/api/v1/plugin-instances' && r.request().method() === 'POST'),
      advanced.getByRole('button', { name: 'Create credential', exact: true }).click(),
    ]);
    assert.equal(created.status(), 201);
    const { token } = await created.json();
    assert.ok(token);
    assert.equal((await request(token, '/api/v1/plugin/sync', {})).status, 403);
    assert.equal((await request(token, `/r/${sid}/transcript`)).status, 200);
    assert.equal((await request(token, `/r/${otherSession}/transcript`)).status, 403);

    step = 'desktop and mobile layout';
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    step = 'cancel destination disconnect';
    const disconnect = destinationRow.getByRole('button', { name: 'Disconnect', exact: true });
    const confirmation = panel.getByRole('dialog', { name: /^Disconnect for / });
    await disconnect.click();
    await confirmation.getByText(destination.instance.device_id, { exact: true }).waitFor();
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    await confirmation.waitFor({ state: 'hidden' });
    assert.equal((await report()).status, 200);
    step = 'confirm destination disconnect';
    await disconnect.click();
    await confirmation.getByRole('button', { name: 'Confirm disconnect' }).click();
    await confirmation.waitFor({ state: 'hidden' });
    await panel.getByText('Connection disconnected.', { exact: false }).waitFor();
    assert.equal((await handoff(destination.token)).status, 401);
    assert.equal((await report()).status, 401);
    assert.equal(await upload(native), sid);
    step = 'uncaught browser errors';
    assert.equal(pageErrors, 0);
  } finally {
    await Promise.all([browser?.close(), raw.end(), rm(root, { recursive: true, force: true })]);
  }
}

main().then(() => {
  console.log('PASS: helper login, verified uploads, owner resume, other-account denial, temporary activity reports, protected device binding, scoped credential, disconnect and layout.');
}).catch(() => {
  // Browser call logs, SQL exceptions and helper output can contain credentials.
  console.error(`Unable to verify connections: browser integration / ${step} - check failed`);
  process.exitCode = 1;
});
