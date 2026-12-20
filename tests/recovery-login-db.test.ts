import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { NextRequest } from 'next/server';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OidcConfig } from '../src/lib/oidc-config';

const dbUrl = process.env.PCP_TEST_DATABASE_URL;
const target = dbUrl ? new URL(dbUrl) : undefined;
const localTest = target && /test/i.test(target.pathname) && (
  ['localhost','127.0.0.1','[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);
const origin = 'https://pcp.test', issuer = 'https://identity.test';
const config = vi.hoisted(() => ({ enabled: true, config: {} as OidcConfig }));
vi.mock('../src/lib/oidc-provider', () => ({ effectiveOidcConfig: async () => config }));
const generate = { action: 'generate', days: 7, contribution: 'd'.repeat(64), revision: null };
const migration = (name: string) => readFile(`drizzle/${name}.sql`, 'utf8');
type Browser = { sessionValue: string; csrfValue: string };

describe.skipIf(!localTest)('personal recovery login', () => {
  const name = 'pcp_test_recovery_' + randomUUID().replaceAll('-', '');
  let created = false;
  let client: ReturnType<typeof postgres>;
  let profile: typeof import('../src/app/api/v1/profile/recovery/route');
  let login: typeof import('../src/app/auth/recovery/route');
  let sessions: typeof import('../src/lib/web-session');
  let alice: Browser, bob: Browser;

  beforeAll(async () => {
    if (!localTest || !dbUrl || !target) throw Error('Recovery tests need a disposable local PostgreSQL database.');
    const admin = postgres(dbUrl, { max: 1 });
    try {
      await admin`CREATE DATABASE ${admin(name)}`;
      created = true;
    } finally { await admin.end(); }
    target.pathname = '/' + name;
    vi.stubEnv('DATABASE_URL', target.href);
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '0');
    client = postgres(target.href, { onnotice() {} });
    await client`CREATE TABLE sessions(id text PRIMARY KEY)`;
    await client`CREATE TABLE schema_migrations (version text PRIMARY KEY, checksum text)`;
    await client`CREATE TABLE events (id text PRIMARY KEY, session_id text, topic_id text,
      action text, actor text, details_json jsonb, created_at timestamptz DEFAULT now())`;
    await client.unsafe(await migration('0011_identity'));
    await client`ALTER TABLE users ADD COLUMN picture_url text`;
    await client.unsafe(await migration('057_remembered_devices'));
    await client.unsafe(await migration('058_recovery_login'));
    sessions = await import('../src/lib/web-session');
    profile = await import('../src/app/api/v1/profile/recovery/route');
    login = await import('../src/app/auth/recovery/route');
  });
  beforeEach(async () => {
    Object.assign(config, { enabled: true, config: {
      issuer, appOrigin: origin, clientId: 'fixture', clientSecret: 'fixture',
      requiredGroup: 'member', adminGroup: 'admin', redirectUri: origin + '/auth/callback',
    } });
    await client`DELETE FROM users`;
    await client`DELETE FROM events`;
    await client`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,groups_json,is_admin) VALUES
      ('a',${issuer},'alice','Alice','["member"]',false), ('b',${issuer},'bob','Bob','["member","admin"]',true)`;
    alice = await sessions.createWebSession('a');
    bob = await sessions.createWebSession('b');
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await client?.end();
    if (!created || !dbUrl) return;
    const admin = postgres(dbUrl, { max: 1 });
    try { await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`; }
    finally { await admin.end(); }
  });

  function manage(browser: Browser, body?: unknown, headers?: Record<string,string>) {
    const method = body ? 'POST' : 'GET';
    return profile[method](new NextRequest(origin + '/api/v1/profile/recovery', {
      method, headers: { origin, 'content-type': 'application/json',
        cookie: `${sessions.SESSION_COOKIE}=${browser.sessionValue}`, 'x-pcp-csrf': browser.csrfValue, ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }));
  }
  function redeem(token: string, headers?: Record<string,string>, fields?: object) {
    return login.POST(new NextRequest(origin + '/auth/recovery', {
      method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-contextshare-recovery': '1', ...headers },
      body: JSON.stringify({ token, ...fields }),
    }));
  }
  async function issue(browser = alice, days = 7) {
    const response = await manage(browser, { ...generate, days });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    return await response.json() as { token: string; active: { revision: string; expires_at: string } };
  }

  it('stores hashes only, isolates even administrators, and safely reapplies the migration', async () => {
    const { token, active } = await issue();
    expect(token).toMatch(/^csr1_[a-f0-9-]{36}_[A-Za-z0-9_-]{43}$/);
    expect(new Date(active.expires_at).getTime()).toBeGreaterThan(Date.now() + 6 * 86400000);
    await client.unsafe(await migration('058_recovery_login'));
    const [stored] = await client`SELECT * FROM user_recovery_tokens`;
    expect(stored.token_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(await (await manage(alice)).json()).toEqual({ active, can_manage: true });
    expect(await (await manage(bob)).json()).toEqual({ active: null, can_manage: true });
    expect((await manage(bob, { action: 'revoke', revision: active.revision })).status).toBe(409);
    const audit = await client`SELECT * FROM events`;
    for (const value of [token, generate.contribution, stored.token_hash]) {
      expect(JSON.stringify(audit)).not.toContain(value);
    }
    expect(JSON.stringify(stored)).not.toContain(token);
    expect((await redeem(token)).status).toBe(200);
  });
  it('requires fresh OIDC, CSRF, allowed retention, a digest and same-origin JSON', async () => {
    const stale = await sessions.createWebSession('a', new Date(Date.now() - 601000), { rememberHours: 72 });
    expect(await (await manage(stale)).json()).toEqual({ active: null, can_manage: false });
    for (const browser of [stale, { ...alice, csrfValue: 'wrong' }, await sessions.createWebSession('a', new Date(), { method: 'recovery' })]) {
      expect((await manage(browser, generate)).status).toBe(403);
    }
    expect((await manage(alice, generate, { origin: 'https://another.test' })).status).toBe(403);
    expect((await manage(alice, generate, { authorization: 'Bearer invalid' })).status).toBe(401);
    for (const invalid of [{days:31}, {days:0}, { samples: [1,2,3] }, { contribution: 'short' }, { token: 'selected' }]) {
      expect((await manage(alice, { ...generate, ...invalid })).status).toBe(400);
    }
    expect(await client`SELECT * FROM user_recovery_tokens`).toHaveLength(0);
  });
  it('rejects cross-origin login, existing sign-ins, unexpected settings and oversized credentials without spending', async () => {
    const { token } = await issue();
    const invalid = await (await redeem('absent')).json();
    const rejected: Record<string, string>[] = [{ origin: '' }, { origin: issuer }, { 'sec-fetch-site': 'same-site' },
      { 'x-contextshare-recovery': '' }, { 'content-type': 'text/plain' },
      { cookie: `${sessions.SESSION_COOKIE}=${bob.sessionValue}` }];
    for (const headers of rejected) {
      const result = await redeem(token, headers);
      expect(result.status).toBe(401);
      expect(await result.json()).toEqual(invalid);
    }
    expect((await redeem(token, undefined, { remember_hours: 72 })).status).toBe(401);
    expect((await redeem('x'.repeat(1000))).status).toBe(401);
    expect((await redeem(token)).status).toBe(200);
  });
  it('allows only one concurrent login and issues a fixed one-hour browser session with host-only cookies', async () => {
    const { token } = await issue();
    const results = await Promise.all([redeem(token), redeem(token), redeem(token)]);
    expect(results.map(r => r.status).sort()).toEqual([200,401,401]);
    const res = results.find(r => r.ok)!;
    expect(await res.json()).toEqual({ signed_in: true });
    const cookie = res.cookies.get(sessions.SESSION_COOKIE)!;
    expect(cookie).toMatchObject({ httpOnly:true, secure:true, maxAge:3600, path:'/', sameSite:'lax' });
    expect(cookie.domain).toBeUndefined();
    expect(res.cookies.get(sessions.CSRF_COOKIE)).toMatchObject({ secure:true, maxAge:3600 });
    const recovered = { sessionValue: cookie.value, csrfValue: res.cookies.get(sessions.CSRF_COOKIE)!.value };
    expect(await sessions.lookupWebSession(cookie.value)).toMatchObject({
      found:true, method:'recovery', rememberHours:0, user:{userId:'a',isAdmin:false},
    });
    expect((await manage(recovered, generate)).status).toBe(403);
    expect((await manage(recovered)).status).toBe(403);
    expect(await sessions.lookupWebSession(cookie.value, new Date(Date.now() + 3600001))).toEqual({found:false});
    expect(await client`SELECT id FROM events WHERE action='auth.login'`).toHaveLength(1);
    expect(await client`SELECT * FROM user_recovery_tokens`).toHaveLength(0);
  });
  it('serializes rotation, rejects stale revocations, enforces expiry and revokes the current credential', async () => {
    const first = await issue(alice, 30);
    const replace = { ...generate, revision: first.active.revision };
    const saves = await Promise.all([manage(alice, replace), manage(alice, replace)]);
    expect(saves.map(r=>r.status).sort()).toEqual([200,409]);
    const second = await saves.find(r=>r.ok)!.json();
    expect(second.token).not.toBe(first.token);
    expect((await redeem(first.token)).status).toBe(401);
    expect((await manage(alice, {action:'revoke', revision:first.active.revision})).status).toBe(409);
    expect((await manage(alice, {action:'revoke', revision:second.active.revision})).status).toBe(200);
    expect((await redeem(second.token)).status).toBe(401);
    const last = await issue(alice, 1);
    await client`UPDATE user_recovery_tokens SET created_at=now()-interval '2 days', expires_at=now()-interval '1 day'`;
    expect((await redeem(last.token)).status).toBe(401);
    expect(await (await manage(alice)).json()).toEqual({active:null,can_manage:true});
    expect((await redeem((await issue(alice,14)).token)).status).toBe(200);
  });
  it('limits repeated guesses per live selector without blocking other accounts', async () => {
    const { token } = await issue();
    const wrong = token.slice(0,-1) + (token.endsWith('a') ? 'b' : 'a');
    for (let index=0; index<9; index++) expect((await redeem(wrong)).status).toBe(401);
    expect((await redeem(token)).status).toBe(401);
    expect((await redeem((await issue(bob)).token)).status).toBe(200);
    await client`UPDATE user_recovery_tokens SET failed_since=now()-interval '16 minutes'`;
    expect((await redeem(token)).status).toBe(200);
  });
  it('cannot elevate access via a role change or cross providers, disabled configuration or group boundaries', async () => {
    const { token } = await issue();
    config.enabled = false;
    expect((await redeem(token)).status).toBe(401);
    config.enabled = true;
    config.config.issuer = 'https://another.test';
    expect((await redeem(token)).status).toBe(401);
    config.config.issuer = issuer;
    await client`UPDATE users SET groups_json='["other"]' WHERE id='a'`;
    expect((await redeem(token)).status).toBe(401);
    await client`UPDATE users SET groups_json='["member","admin"]', is_admin=true WHERE id='a'`;
    expect((await redeem(token)).status).toBe(401);
    expect(await client`SELECT * FROM user_recovery_tokens`).toHaveLength(0);
    const session = await redeem((await issue(bob)).token);
    expect(session.status).toBe(200);
    await client`UPDATE users SET is_admin=false WHERE id='b'`;
    expect(await sessions.lookupWebSession(session.cookies.get(sessions.SESSION_COOKIE)!.value)).toEqual({found:false});
  });
  it('rolls back token consumption if the session or audit transaction fails', async () => {
    const { token } = await issue();
    await client`ALTER TABLE events ADD CONSTRAINT simulate_failure CHECK (action <> 'auth.login')`;
    try {
      expect((await redeem(token)).status).toBe(503);
      expect(await client`SELECT id_hash FROM web_sessions WHERE auth_method='recovery'`).toHaveLength(0);
    } finally {
      await client`ALTER TABLE events DROP CONSTRAINT simulate_failure`;
    }
    expect((await redeem(token)).status).toBe(200);
  });
  it('revokes only the denied verified subject and leaves saved credentials intact on an invalid callback', async () => {
    const { token } = await issue();
    const { completeLogin, startLogin } = await import('../src/lib/oidc-login');
    const pair = await generateKeyPair('RS256');
    const jwk = { ...await exportJWK(pair.publicKey), alg:'RS256', kid:'fixture' };
    let nonce = 'bad';
    const provider = async (url:string) => {
      if (url.endsWith('/jwks')) return Response.json({keys:[jwk]});
      if (url.endsWith('/token')) {
        const jwt = await new SignJWT({nonce,groups:['other']}).setProtectedHeader({alg:'RS256',kid:'fixture'})
          .setSubject('alice').setAudience(config.config.clientId).setIssuer(issuer).setIssuedAt().setExpirationTime('1m').sign(pair.privateKey);
        return Response.json({id_token:jwt});
      }
      return Response.json({issuer, authorization_endpoint:issuer+'/login', token_endpoint:issuer+'/token', jwks_uri:issuer+'/jwks'});
    };
    async function callback(correct: boolean) {
      const login = await startLogin(config.config, '/profile', provider);
      const query = new URL(login.redirectUrl).searchParams;
      if (correct) nonce = query.get('nonce')!;
      return completeLogin(config.config, {state:query.get('state'),code:'code',error:null},login.browserValue,provider);
    }
    expect(await callback(false)).toMatchObject({ok:false,code:'OIDC_ID_TOKEN_INVALID'});
    expect(await client`SELECT * FROM user_recovery_tokens`).toHaveLength(1);
    expect((await sessions.lookupWebSession(alice.sessionValue)).found).toBe(true);
    expect(await callback(true)).toMatchObject({ok:false,code:'GROUP_REQUIRED'});
    expect((await redeem(token)).status).toBe(401);
    expect((await sessions.lookupWebSession(alice.sessionValue)).found).toBe(false);
    expect((await sessions.lookupWebSession(bob.sessionValue)).found).toBe(true);
    expect(await client`SELECT * FROM user_recovery_tokens`).toHaveLength(0);
  });
});
