import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const base = process.env.PCP_TEST_DATABASE_URL;
const target = base ? new URL(base) : undefined;
const localTest = target && /test/i.test(target.pathname) && (
  ['localhost','127.0.0.1','[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);
const origin = 'https://pcp.test';
const token = randomBytes(32).toString('hex');
const migration = () => readFile('drizzle/060_service_diagnostics.sql', 'utf8');
type Browser = { sessionValue: string; csrfValue: string };

describe.skipIf(!localTest)('service diagnostics and first administrator sign-in', () => {
  let client: ReturnType<typeof postgres>;
  let setup: typeof import('../src/app/api/v1/setup/status/route');
  let initialize: typeof import('../src/app/api/v1/setup/init/route');
  let login: typeof import('../src/app/api/v1/auth/check/route');
  let settings: typeof import('../src/app/api/v1/admin/settings/route');
  let diagnostics: typeof import('../src/app/api/v1/diagnostics/route');
  let activity: typeof import('../src/app/api/v1/events/route');
  let health: typeof import('../src/app/api/v1/health/route');
  let web: typeof import('../src/lib/web-session');
  let debug: typeof import('../src/lib/service-diagnostics');
  let credentials: typeof import('../src/lib/admin-token');
  const name = 'pcp_test_diagnostics_' + randomUUID().replaceAll('-','');
  let created = false;

  beforeAll(async () => {
    if (!localTest || !base || !target) throw Error('These tests need a disposable local PostgreSQL database.');
    const admin = postgres(base, { max: 1 });
    try {
      await admin`CREATE DATABASE ${admin(name)}`;
      created = true;
    } finally { await admin.end(); }
    target.pathname = '/' + name;
    vi.stubEnv('DATABASE_URL', target.href);
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '1');
    vi.stubEnv('PCP_INSTANCE_SECRET', 'short-test-secret');
    vi.stubEnv('PCP_OIDC_ISSUER', '');
    vi.stubEnv('PCP_ADMIN_TOKEN', '');
    client = postgres(target.href, { onnotice() {} });
    setup = await import('../src/app/api/v1/setup/status/route');
    initialize = await import('../src/app/api/v1/setup/init/route');
    login = await import('../src/app/api/v1/auth/check/route');
    settings = await import('../src/app/api/v1/admin/settings/route');
    diagnostics = await import('../src/app/api/v1/diagnostics/route');
    activity = await import('../src/app/api/v1/events/route');
    health = await import('../src/app/api/v1/health/route');
    web = await import('../src/lib/web-session');
    debug = await import('../src/lib/service-diagnostics');
    credentials = await import('../src/lib/admin-token');
    // The first public setup check must install the policy before reading it.
    expect(await (await setup.GET()).json()).toMatchObject({ initialized:false, debug_enabled:true });
    expect(await debug.readServiceDiagnostics()).toEqual({ enabled:true, revision:0 });
  }, 30_000);

  beforeEach(async () => {
    vi.stubEnv('PCP_ADMIN_TOKEN','');
    vi.stubEnv('PCP_BUILD_COMMIT','abcdef0123456789');
    await client`DELETE FROM ui_auth`;
    await client`DELETE FROM users`;
    await client`DELETE FROM events`;
    await client`DELETE FROM app_instance`;
    await client`DELETE FROM service_diagnostics`;
    await client.unsafe(await migration());
    await client`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin) VALUES
      ('admin','https://id.test','admin','Administrator',true),('member','https://id.test','member','Member',false)`;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client?.end();
    if (!created || !base) return;
    const admin = postgres(base, { max: 1 });
    try { await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`; }
    finally { await admin.end(); }
  });

  function request(route:string, actor?:Browser|string, patch?:unknown) {
    const headers = new Headers();
    if (typeof actor==='string') headers.set('authorization', 'Bearer '+actor);
    else if (actor) {
      headers.set('cookie', web.SESSION_COOKIE+'='+actor.sessionValue);
      if (actor.csrfValue) headers.set(web.CSRF_HEADER,actor.csrfValue);
    }
    return new NextRequest(origin+'/api/v1/'+route, {
      method:patch ? 'PUT' : 'GET', headers, body:patch ? JSON.stringify(patch) : undefined,
    });
  }
  const signIn = (value:string) => login.GET(request('auth/check', value));
  const report = (actor?:Browser|string) => diagnostics.GET(request('diagnostics',actor));
  const save = (actor:Browser|string|undefined, patch:unknown) =>
    settings.PUT(request('admin/settings',actor,patch));

  it('starts open and ignores token provisioning, failed sign-ins, members and recovery sessions', async () => {
    const status = await setup.GET();
    expect(status.headers.get('cache-control')).toContain('no-store');
    const data = await status.json();
    expect(data.debug_enabled).toBe(true);
    expect(data.config_issues).toContainEqual(expect.objectContaining({key:'PCP_INSTANCE_SECRET'}));
    expect(JSON.stringify(data)).not.toContain('short-test-secret');
    await credentials.storeAdminToken(token);
    expect((await signIn('wrong')).status).toBe(401);
    await web.createWebSession('member');
    await web.createWebSession('admin',new Date(),{method:'recovery'});
    expect(await debug.readServiceDiagnostics()).toEqual({ enabled:true, revision:0 });
    expect((await report()).status).toBe(401);
    expect((await signIn(token)).status).toBe(200);
    expect(await debug.readServiceDiagnostics()).toEqual({ enabled:false, revision:1 });
    const after = await (await setup.GET()).json();
    expect(after.debug_enabled).toBe(false);
    expect(after).not.toHaveProperty('config_issues');
    expect(after).not.toHaveProperty('env_admin_token_configured');
    expect(await (await signIn('wrong')).text()).not.toContain('PCP_ADMIN_TOKEN');
  });

  it('closes once on concurrent OIDC and token sign-ins and preserves a deliberate override', async () => {
    vi.stubEnv('PCP_ADMIN_TOKEN',token);
    expect((await initialize.POST()).status).toBe(200);
    expect(await debug.serviceDiagnosticsEnabled()).toBe(true);
    const [session, second, result] = await Promise.all([
      web.createWebSession('admin'),web.createWebSession('admin'),signIn(token),setup.GET(),
    ]);
    expect(result.status).toBe(200);
    expect(await debug.readServiceDiagnostics()).toEqual({enabled:false,revision:1});
    const before = await settings.GET(request('admin/settings',session));
    const body = await before.json();
    expect(body.deployment.debug).toEqual({enabled:false,revision:1});
    const update = await save(second,{debugEnabled:true,revision:1});
    expect(update.status).toBe(200);
    expect(await update.json()).toEqual({debug:{enabled:true,revision:2}});
    expect((await signIn(token)).status).toBe(200);
    await web.createWebSession('admin');
    await client.unsafe(await migration());
    expect(await debug.readServiceDiagnostics()).toEqual({enabled:true,revision:2});
    expect((await initialize.POST()).status).toBe(400);
    const next = await settings.GET(request('admin/settings',session));
    expect((await next.json()).settings).toEqual(body.settings);
    expect((await save(token,{debugEnabled:false,revision:2})).status).toBe(200);
    expect(await debug.readServiceDiagnostics()).toEqual({enabled:false,revision:3});
  });

  it('rolls back the automatic switch when session creation fails', async () => {
    const { db } = await import('../src/lib/db');
    await expect(db.transaction(async tx => {
      await web.createWebSession('admin',new Date(),{},tx);
      throw Error('login failed');
    })).rejects.toThrow('login failed');
    expect(await debug.readServiceDiagnostics()).toEqual({enabled:true,revision:0});
  });

  it('never reopens first-login setup when an OIDC administrator precedes the legacy setup marker', async () => {
    const owner = await web.createWebSession('admin');
    for (const enabled of [false,true]) {
      if (enabled) expect((await save(owner,{debugEnabled:true,revision:1})).status).toBe(200);
      expect(await (await setup.GET()).json()).toMatchObject({
        initialized:true, needs_migration:false, debug_enabled:enabled,
      });
      expect(await (await initialize.POST()).json()).toMatchObject({code:'ALREADY_INITIALIZED'});
      expect(await client`SELECT id FROM ui_auth`).toHaveLength(0);
    }
  });

  it('rejects stale token verification after concurrent credential rotation', async () => {
    await credentials.storeAdminToken(token);
    const auth = await import('../src/lib/auth');
    const verify = auth.verifyToken;
    const spy = vi.spyOn(auth,'verifyToken').mockImplementationOnce(async (...args) => {
      const ok = await verify(...args);
      await credentials.storeAdminToken(randomBytes(32).toString('hex'));
      return ok;
    });
    try {
      expect((await signIn(token)).status).toBe(401);
      expect(await debug.readServiceDiagnostics()).toEqual({enabled:true,revision:0});
    } finally { spy.mockRestore(); }
  });

  it('protects the switch with authorization, CSRF, strict validation and concurrent revision checks', async () => {
    const member = await web.createWebSession('member');
    const admin = await web.createWebSession('admin');
    const recovery = await web.createWebSession('admin',new Date(),{method:'recovery'});
    const patch={debugEnabled:true,revision:1};
    expect((await save(undefined,patch)).status).toBe(401);
    for (const invalid of [member,recovery,{...admin,csrfValue:''},{...admin,csrfValue:'wrong'}]) {
      expect((await save(invalid,patch)).status).toBe(403);
    }
    for (const invalid of [{...patch,extra:true},{...patch,revision:-1},{...patch,debugEnabled:'1'}]) {
      expect((await save(admin,invalid)).status).toBe(400);
    }
    const results = await Promise.all([save(admin,patch),save(admin,patch)]);
    expect(results.map(r=>r.status).sort()).toEqual([200,409]);
    const rows = await client`SELECT details_json FROM events WHERE action='site.diagnostics.updated'`;
    expect(rows).toHaveLength(1);
    expect(rows[0].details_json).toEqual({by:'admin',enabled:true,revision:2});
    expect(await debug.readServiceDiagnostics()).toEqual({enabled:true,revision:2});
  });

  it('keeps version, health and scoped events available while gating the deployment report', async () => {
    const member = await web.createWebSession('member');
    const admin = await web.createWebSession('admin');
    const minimal = {debug_enabled:false,build:{version:expect.any(String)}};
    expect(await (await report(admin)).json()).toEqual(minimal);
    expect(await (await report(member)).json()).toEqual(minimal);
    expect((await health.GET()).status).toBe(200);
    await save(admin,{debugEnabled:true,revision:1});
    vi.stubEnv('VERCEL_GIT_COMMIT_REF','https://private-user:invalid@host.test/');
    vi.stubEnv('VERCEL_ENV','secret-environment-test');
    const response = await report(admin);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const full = await response.json();
    expect(full).toMatchObject({debug_enabled:true,build:{branch:null,environment:'unknown',commit:'abcdef0123456789'},
      database:{ok:true},counts:{events:1}});
    expect(full.migrations).toContainEqual(expect.objectContaining({version:'060_service_diagnostics'}));
    expect(JSON.stringify(full)).not.toMatch(/short-test-secret|private-user|secret-environment-test/);
    expect(await (await report(member)).json()).toEqual(minimal);
    await save(admin,{debugEnabled:false,revision:2});
    expect(await (await report(admin)).json()).toEqual(minimal);
    expect((await (await activity.GET(request('events',admin))).json()).events).toHaveLength(2);
    expect((await (await activity.GET(request('events',member))).json()).events).toEqual([]);
  });

  it('suppresses setup validation details when disabled and fails closed if the policy cannot be read', async () => {
    vi.stubEnv('PCP_ADMIN_TOKEN','too-short');
    expect(await (await setup.GET()).text()).toContain('PCP_ADMIN_TOKEN');
    await web.createWebSession('admin');
    for (const res of [await setup.GET(),await initialize.POST(),await signIn(token)]) {
      expect(res.status).toBe(503);
      expect(await res.text()).not.toMatch(/PCP_ADMIN_TOKEN|too-short|config_issues|docs_url/);
    }
    await client`DELETE FROM service_diagnostics`;
    expect(await debug.serviceDiagnosticsEnabled()).toBe(false);
    expect((await health.GET()).status).toBe(200);
  });

  it('validates the deployment schema after replay and detects disabled sign-in and delivery triggers', async () => {
    const {runtimeDatabaseReady} = createRequire(import.meta.url)('../deploy/jenkins/verify_runtime.js');
    const version = (await readFile('VERSION','utf8')).trim();
    vi.stubEnv('PCP_ADMIN_TOKEN',token);
    expect((await initialize.POST()).status).toBe(200);
    await client`INSERT INTO notification_runtime(id,version) VALUES ('instance_1',${version})
      ON CONFLICT (id) DO UPDATE SET version=excluded.version`;
    const browser = await web.createWebSession('admin');
    for (const script of ['057_remembered_devices','058_recovery_login','059_oidc_provider','060_service_diagnostics',
      '071_approval_preview_projects']) {
      await client.unsafe(await readFile('drizzle/'+script+'.sql','utf8'));
    }
    expect((await web.lookupWebSession(browser.sessionValue)).found).toBe(true);
    expect(await debug.readServiceDiagnostics()).toEqual({enabled:false,revision:1});
    expect(await runtimeDatabaseReady(client,version)).toBe(true);
    await client.begin(async tx => {
      await tx`ALTER TABLE approval_preview_projects ALTER COLUMN legacy_unowned DROP NOT NULL`;
      expect(await runtimeDatabaseReady(tx,version)).toBe(false);
      await tx`ALTER TABLE approval_preview_projects ALTER COLUMN legacy_unowned SET NOT NULL`;
      expect(await runtimeDatabaseReady(tx,version)).toBe(true);
      // Original rules and Git mirrors must be able to omit the source-derived draft citation.
      await tx`ALTER TABLE rule_revisions ALTER COLUMN citation SET NOT NULL`;
      expect(await runtimeDatabaseReady(tx,version)).toBe(false);
      await tx`ALTER TABLE rule_revisions ALTER COLUMN citation DROP NOT NULL`;
      expect(await runtimeDatabaseReady(tx,version)).toBe(true);
      await tx`ALTER TABLE rule_revisions RENAME COLUMN citation TO missing_citation`;
      expect(await runtimeDatabaseReady(tx,version)).toBe(false);
      await tx`ALTER TABLE rule_revisions RENAME COLUMN missing_citation TO citation`;
      await tx`ALTER TABLE rule_nodes RENAME CONSTRAINT rule_nodes_account_scope TO missing_account_scope`;
      expect(await runtimeDatabaseReady(tx,version)).toBe(false);
      await tx`ALTER TABLE rule_nodes RENAME CONSTRAINT missing_account_scope TO rule_nodes_account_scope`;
      expect(await runtimeDatabaseReady(tx,version)).toBe(true);
      await tx`ALTER TABLE ui_auth DISABLE TRIGGER pcp_finish_diagnostic_setup`;
      expect(await runtimeDatabaseReady(tx,version)).toBe(false);
      await tx`ALTER TABLE ui_auth ENABLE TRIGGER pcp_finish_diagnostic_setup`;
      expect(await runtimeDatabaseReady(tx,version)).toBe(true);
      await tx`ALTER TABLE notification_deliveries DISABLE TRIGGER pcp_notification_cancelled`;
      expect(await runtimeDatabaseReady(tx,version)).toBe(false);
      await tx`ALTER TABLE notification_deliveries ENABLE TRIGGER pcp_notification_cancelled`;
      await tx`ALTER TABLE sessions DISABLE TRIGGER pcp_session_creation_notification`;
      expect(await runtimeDatabaseReady(tx,version)).toBe(false);
      await tx`ALTER TABLE sessions ENABLE TRIGGER pcp_session_creation_notification`;
      expect(await runtimeDatabaseReady(tx,version)).toBe(true);
    });
  });

  it.each(['token','session','user','audit','member'] as const)('seeds the upgrade policy from historical %s records', async kind => {
    if (kind==='token') {
      await credentials.storeAdminToken(token);
      await client`UPDATE ui_auth SET last_used_at=now()`;
    }
    if (kind==='session') await web.createWebSession('admin');
    if (kind==='user') await client`UPDATE users SET last_login_at=now() WHERE is_admin`;
    if (kind==='member') await client`UPDATE users SET last_login_at=now() WHERE NOT is_admin`;
    if (kind==='audit') await client`INSERT INTO events(id,actor,action,details_json) VALUES
      ('old-login','human','auth.login','{"is_admin":true}')`;
    await client`DELETE FROM service_diagnostics`;
    await client.unsafe(await migration());
    await client.unsafe(await migration());
    expect(await debug.readServiceDiagnostics()).toEqual({enabled:kind==='member',revision:0});
  });
});
