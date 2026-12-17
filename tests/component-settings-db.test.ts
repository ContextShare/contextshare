import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { componentIds, type ComponentId, type ComponentSettings } from '../src/lib/component-contract';

const base = process.env.PCP_TEST_DATABASE_URL;
const target = base ? new URL(base) : undefined;
const safe = target && /test/i.test(target.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);
const switches: Record<ComponentId, string> = {
  contextapproval: 'PCP_APPROVAL_ENABLED', contextartifacts: 'PCP_ARTIFACTS_ENABLED',
  contextrules: 'PCP_RULES_ENABLED', contextsearch: 'PCP_SEARCH_ENABLED', contextstats: 'PCP_STATS_ENABLED',
};
type Browser = { sessionValue: string; csrfValue: string };
type Auth = Browser | string | undefined;
const endpoint = 'https://pcp.test/api/v1/components';
const disableStats = { id: 'contextstats', enabled: false };

function request(auth?: Auth, body?: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (typeof auth === 'string') headers.authorization = 'Bearer ' + auth;
  else if (auth) {
    headers.cookie = '__Host-pcp_session=' + auth.sessionValue;
    headers['x-pcp-csrf'] = auth.csrfValue;
  }
  return new NextRequest(endpoint, {
    method: body === undefined ? 'GET' : 'PATCH', headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function success(pending: Promise<Response>): Promise<ComponentSettings> {
  const response = await pending;
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  return response.json();
}

describe.skipIf(!safe)('component preferences (disposable PostgreSQL)', () => {
  const database = 'pcp_test_components_' + randomUUID().replaceAll('-', '');
  const token = randomBytes(32).toString('hex');
  let created = false;
  let client: ReturnType<typeof postgres>;
  let route: typeof import('../src/app/api/v1/components/route');
  let library: typeof import('../src/lib/component-settings');
  let browser: typeof import('../src/lib/web-session');
  let owner: Browser, secondTab: Browser, other: Browser;

  beforeAll(async () => {
    if (!safe || !target || !base) throw new Error('Expected a disposable test database');
    const admin = postgres(base, { max: 1 });
    try {
      await admin`CREATE DATABASE ${admin(database)}`;
      created = true;
    } finally { await admin.end(); }
    target.pathname = '/' + database;
    vi.stubEnv('DATABASE_URL', target.href);
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '1');
    vi.stubEnv('PCP_ADMIN_TOKEN', token);
    vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
    execFileSync(process.execPath, ['scripts/deploy-init.js'], { env: process.env, stdio: 'pipe', timeout: 20_000 });
    client = postgres(target.href, { onnotice: () => {} });
    await client`INSERT INTO users (id, oidc_issuer, oidc_sub, display_name, is_admin) VALUES
      ('owner', 'https://id.test', 'one', 'First', false), ('other', 'https://id.test', 'two', 'Second', true)`;
    const [row] = await client`SELECT component_preferences FROM users WHERE id = 'owner'`;
    expect(row.component_preferences).toEqual({});
    browser = await import('../src/lib/web-session');
    owner = await browser.createWebSession('owner');
    secondTab = await browser.createWebSession('owner');
    other = await browser.createWebSession('other');
    library = await import('../src/lib/component-settings');
    route = await import('../src/app/api/v1/components/route');
  }, 30_000);

  beforeEach(async () => {
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    for (const name of Object.values(switches)) vi.stubEnv(name, undefined);
    await client`UPDATE users SET component_preferences = '{}'::jsonb`;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client?.end();
    if (!created || !base) return;
    const admin = postgres(base, { max: 1 });
    try { await admin`DROP DATABASE ${admin(database)} WITH (FORCE)`; }
    finally { await admin.end(); }
  });

  const get = (who?: Auth) => route.GET(request(who));
  const patch = (who: Auth, body: unknown) => route.PATCH(request(who, body));
  const read = async (who: Auth, id: ComponentId) =>
    (await success(get(who))).components.find(item => item.id === id);

  it('protects site defaults, checks both updates and rejects stale edits', async () => {
    const settings = await import('../src/app/api/v1/admin/settings/route');
    const { defaults } = await import('../src/lib/site-preferences');
    const getSettings = (who: Auth) => settings.GET(request(who));
    const put = (who: Auth, body: unknown) => settings.PUT(new NextRequest(endpoint, {
      method:'PUT', headers:request(who).headers, body:JSON.stringify(body),
    }));
    const colors = {primary:'#123456',secondary:'#876543',revision:0};
    expect((await getSettings(undefined)).status).toBe(401);
    expect((await getSettings(owner)).status).toBe(403);
    expect((await put(owner,colors)).status).toBe(403);
    const initial = await getSettings(other);
    expect(initial.headers.get('cache-control')).toBe('private, no-store');
    expect((await initial.json()).settings).toEqual(defaults);
    expect((await put({...other, csrfValue:'wrong'},colors)).status).toBe(403);
    for (const invalid of [{primary:'#abc'}, {secondary:'url(abc)'}, {group:'admin'}, {revision:null}]) {
      expect((await put(other,{...colors,...invalid})).status).toBe(400);
    }
    const attempts = await Promise.all([put(other,colors),put(other,colors)]);
    expect(attempts.map(r=>r.status).sort()).toEqual([200,409]);
    const intervals = {cutoffSeconds:45,refreshSeconds:3,bellSeconds:20,connectionsSeconds:7,approvalsSeconds:10,revision:1};
    for (const invalid of [{cutoffSeconds:19},{refreshSeconds:0},{cutoffSeconds:301},{bellSeconds:1.5}]) {
      expect((await put(other,{...intervals,...invalid})).status).toBe(400);
    }
    const saved = await put(other,intervals);
    expect(saved.status).toBe(200);
    expect((await saved.json()).settings).toEqual({...colors,...intervals,revision:2});
    const audit = await client`SELECT id FROM events WHERE action = 'site.settings.updated'`;
    expect(audit).toHaveLength(2);
    try {
      await client`UPDATE users SET is_admin=false WHERE id='other'`;
      expect((await put(other,{...colors,revision:2})).status).toBe(403);
    } finally {
      await client`UPDATE users SET is_admin=true WHERE id='other'`;
    }
  });

  it('defaults to all five components and returns only public settings fields', async () => {
    const defaults = componentIds.map(id => ({ id, available: true, preferred: true, enabled: true }));
    expect(await success(get())).toEqual({ editable: false, components: defaults });
    expect(await success(get(token))).toEqual({ editable: false, components: defaults });
    expect(await success(get(owner))).toEqual({ editable: true, components: defaults });
    for (const id of componentIds) expect(await library.componentEnabled(id, 'owner')).toBe(true);
    expect(await library.componentEnabled('contextstats', 'absent')).toBe(false);
  });

  it('applies a change to one account even when another user is an admin', async () => {
    const result = await success(patch(owner, disableStats));
    expect(result.components.find(row => row.id === 'contextstats')).toMatchObject({ enabled: false, preferred: false });
    expect(await read(secondTab, 'contextstats')).toMatchObject({ available: true, enabled: false });
    expect(await read(other, 'contextstats')).toMatchObject({ enabled: true });
    expect(await read(token, 'contextstats')).toMatchObject({ enabled: true });
    expect(await library.componentEnabled('contextstats', 'owner')).toBe(false);
    await success(patch(secondTab, { id: 'contextstats', enabled: true }));
    expect(await library.componentEnabled('contextstats', 'owner')).toBe(true);
  });

  it('merges concurrent edits to distinct keys without overwriting preferences', async () => {
    await Promise.all(componentIds.map((id, i) => success(patch(i % 2 ? owner : secondTab, { id, enabled: false }))));
    const [row] = await client`SELECT component_preferences FROM users WHERE id = 'owner'`;
    expect(row.component_preferences).toEqual(Object.fromEntries(componentIds.map(id => [id, false])));
    expect((await success(get(owner))).components.every(item => !item.enabled)).toBe(true);
  });

  it('applies each server override without changing the stored choice', async () => {
    for (const id of componentIds) {
      vi.stubEnv(switches[id], 'false');
      expect(await read(owner, id)).toEqual({ id, available: false, preferred: true, enabled: false });
      expect(await read(undefined, id)).toMatchObject({ available: false, enabled: false });
      expect(await library.componentEnabled(id, 'owner')).toBe(false);
      expect((await patch(owner, { id, enabled: true })).status).toBe(409);
      vi.stubEnv(switches[id], 'true');
      expect(await library.componentEnabled(id, 'owner')).toBe(true);
    }
  });

  it('restricts rule previews to signed-in, enabled callers and fixed examples', async () => {
    const { POST } = await import('../src/app/api/v1/rules/preview/route');
    const sample = { paths: ['docs/checkout.md'], maxBytes: 256 };
    const preview = (who: Auth, body: unknown = sample) => POST(new NextRequest('https://pcp.test/api/v1/rules/preview', {
      method: 'POST', headers: request(who).headers, body: JSON.stringify(body),
    }));
    expect((await preview(undefined)).status).toBe(401);
    expect((await preview({ ...owner, csrfValue: 'invalid' })).status).toBe(403);
    const success = await preview(owner);
    expect(success.status).toBe(200);
    expect(success.headers.get('cache-control')).toBe('private, no-store');
    expect(await success.json()).toMatchObject({ ready: true, matched: [{ id: 'team' }, { id: 'checkout' }, { id: 'docs' }] });
    for (const malicious of [
      { ...sample, paths: ['personal/private.md'] }, { ...sample, paths: ['README.md', 'README.md'] },
      { ...sample, text: 'personal' }, { ...sample, maxBytes: -1 }, { ...sample, maxBytes: 1.5 },
      { ...sample, maxBytes: 513 }, { ...sample, maxBytes: '256' }, { ...sample, extra: 'x'.repeat(1024) },
    ]) {
      const rejected = await preview(owner, malicious);
      expect(rejected.status).toBe(400);
      expect(await rejected.text()).not.toContain('personal');
    }
    expect((await patch(owner, { id: 'contextrules', enabled: false })).status).toBe(200);
    expect((await preview(owner)).status).toBe(409);
    expect((await preview(other)).status).toBe(200);
    vi.stubEnv('PCP_RULES_ENABLED', 'false');
    expect((await preview(other)).status).toBe(409);
  });

  it('requires a personal cookie and valid CSRF token, rejects malformed writes privately', async () => {
    expect((await patch(undefined, disableStats)).status).toBe(401);
    expect((await patch(token, disableStats)).status).toBe(403);
    expect((await patch({ ...owner, csrfValue: '' }, disableStats)).status).toBe(403);
    expect((await patch({ ...owner, csrfValue: other.csrfValue }, disableStats)).status).toBe(403);
    expect((await get({ ...owner, sessionValue: 'invalid' })).status).toBe(401);
    for (const change of [
      { ...disableStats, user_id: 'other' }, { ...disableStats, enabled: 'false' },
      { ...disableStats, id: '__proto__' }, { id: 'contextstats' }, [disableStats],
      { ...disableStats, private: token }, { ...disableStats, data: 'x'.repeat(1025) },
    ]) {
      const response = await patch(owner, change);
      expect(response.status).toBe(400);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.text()).not.toContain(token);
    }
    expect(await library.componentEnabled('contextstats', 'owner')).toBe(true);
  });

  it('checks current group membership and permits an administrator to edit only their own choices', async () => {
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', 'members');
    expect((await get(owner)).status).toBe(403);
    expect((await patch(owner, disableStats)).status).toBe(403);
    await success(patch(other, disableStats));
    expect(await library.componentEnabled('contextstats', 'owner')).toBe(true);
  });

  it('rejects logout, expiry or CSRF rotation while a write is in transit', async () => {
    for (const change of ['logout', 'expiry', 'csrf']) {
      const actor = await browser.createWebSession('owner');
      const hash = browser.sha256Hex(actor.sessionValue);
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (change === 'logout') await client`DELETE FROM web_sessions WHERE id_hash = ${hash}`;
          if (change === 'expiry') await client`UPDATE web_sessions SET expires_at = now() WHERE id_hash = ${hash}`;
          if (change === 'csrf') await client`UPDATE web_sessions SET csrf_hash = ${browser.sha256Hex('new')} WHERE id_hash = ${hash}`;
          controller.enqueue(new TextEncoder().encode(JSON.stringify(disableStats)));
          controller.close();
        },
      }, { highWaterMark: 0 });
      const init = { method: 'PATCH', headers: request(actor).headers, body, duplex: 'half' };
      const response = await route.PATCH(new NextRequest(endpoint, init));
      expect(response.status).toBe(change === 'csrf' ? 403 : 401);
    }
    expect(await library.componentEnabled('contextstats', 'owner')).toBe(true);
  });
});
