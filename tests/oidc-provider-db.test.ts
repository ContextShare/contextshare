import { randomBytes, randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { KeyLike } from 'jose';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const base = process.env.PCP_TEST_DATABASE_URL;
const target = base ? new URL(base) : undefined;
const safe = target && /test/i.test(target.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);
const issuer = 'https://id.example.test';
const origin = 'https://app.example.test';
const env = {
  PCP_OIDC_ISSUER: issuer, PCP_OIDC_REDIRECT_URI: origin+'/auth/callback',
  PCP_OIDC_CLIENT_ID: 'base', PCP_OIDC_CLIENT_SECRET: randomBytes(32).toString('hex'),
  PCP_OIDC_REQUIRED_GROUP: 'members', PCP_OIDC_ADMIN_GROUP: 'admins',
  PCP_INSTANCE_SECRET: randomBytes(32).toString('hex'), PCP_OIDC_USE_ENV: '0',
};
const change = { revision: 0, clientId: 'replacement', clientSecret: randomBytes(32).toString('hex'),
  requiredGroup: 'users', adminGroup: 'ops' };
const endpoint = origin+'/api/v1/profile/provider';
const sessionCookie = '__Host-pcp_session';
const trialCookie = '__Host-pcp_oidc';
type Session = {sessionValue:string; csrfValue:string};

describe.skipIf(!safe)('OIDC deployment settings in isolated PostgreSQL', () => {
  const database = 'pcp_test_provider_'+randomUUID().replaceAll('-','');
  let created = false;
  let sql: ReturnType<typeof postgres>;
  let web: typeof import('../src/lib/web-session');
  let api: typeof import('../src/app/api/v1/profile/provider/route');
  let provider: typeof import('../src/lib/oidc-provider');
  let callback: typeof import('../src/app/auth/callback/route');
  let config: typeof import('../src/app/api/v1/auth/config/route');
  let login: typeof import('../src/lib/oidc-login');
  let admin: Session;
  let member: Session;
  let nonce = '';
  let sub = 'owner';
  let groups = ['users', 'ops'];
  let key: KeyLike;
  let authTime: number | undefined;
  let rotate = false;

  beforeAll(async () => {
    if (!safe || !base || !target) throw new Error('Use a disposable test database');
    const root = postgres(base,{max:1});
    try { await root`CREATE DATABASE ${root(database)}`; created = true; } finally { await root.end(); }
    target.pathname = '/'+database;
    vi.stubEnv('DATABASE_URL',target.href);
    for (const [field,value] of Object.entries(env)) vi.stubEnv(field,value);
    const pair = await generateKeyPair('RS256');
    key = pair.privateKey;
    const jwk = { ...await exportJWK(pair.publicKey), kid:'test', alg:'RS256' };
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url===issuer+'/.well-known/openid-configuration') return Response.json({
        issuer, authorization_endpoint:issuer+'/authorize', token_endpoint:issuer+'/token', jwks_uri:issuer+'/keys',
      });
      if (url===issuer+'/keys') return Response.json({keys:[jwk]});
      if (url!==issuer+'/token') throw new Error('Unexpected request');
      const form = new URLSearchParams(String(init?.body));
      const audience = form.get('client_id')!;
      const secret = audience==='base' ? env.PCP_OIDC_CLIENT_SECRET : change.clientSecret;
      if (!form.get('code_verifier') || form.get('client_secret')!==secret) return Response.json({error:'invalid_client'});
      if (rotate) await sql`UPDATE oidc_provider_settings SET revision=revision+1`;
      const token = await new SignJWT({nonce,groups,auth_time:authTime}).setProtectedHeader({alg:'RS256',kid:'test'})
        .setSubject(sub).setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime('2m').sign(key);
      return Response.json({id_token:token});
    });
    sql = postgres(target.href,{onnotice() {}});
    config = await import('../src/app/api/v1/auth/config/route');
    // First request on a pristine deployment must not depend on the setup page.
    expect(await (await config.GET()).json()).toMatchObject({oidc_enabled:true});
    web = await import('../src/lib/web-session');
    api = await import('../src/app/api/v1/profile/provider/route');
    provider = await import('../src/lib/oidc-provider');
    callback = await import('../src/app/auth/callback/route');
    login = await import('../src/lib/oidc-login');
    await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin) VALUES
      ('owner',${issuer},'owner','Owner',true),('member',${issuer},'member','Member',false)`;
  },30000);
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await sql?.end();
    if (!base || !created) return;
    const root = postgres(base,{max:1});
    try { await root`DROP DATABASE ${root(database)} WITH (FORCE)`; } finally { await root.end(); }
  });
  beforeEach(async () => {
    for (const [field,value] of Object.entries(env)) vi.stubEnv(field,value);
    await sql`UPDATE oidc_provider_settings SET revision=0, encrypted_config=NULL, required_group=NULL`;
    await sql`DELETE FROM web_sessions`;
    await sql`DELETE FROM events`;
    admin = await web.createWebSession('owner');
    member = await web.createWebSession('member');
    sub='owner'; authTime=undefined; groups=['users','ops']; rotate=false;
  });

  function request(session:Session, body?:unknown, from=origin) {
    const headers = { cookie:sessionCookie+'='+session.sessionValue, 'x-pcp-csrf':session.csrfValue,
      origin:from, 'content-type':'application/json' };
    const req = new NextRequest(endpoint,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
    return body ? api.POST(req) : api.GET(req);
  }
  async function trial(body:unknown=change) {
    const response = await request(admin,body);
    expect(response.status).toBe(200);
    const {url} = await response.json();
    const query = new URL(url).searchParams;
    expect(query.get('prompt')).toBe('login');
    expect(query.get('code_challenge_method')).toBe('S256');
    nonce = query.get('nonce')!;
    const cookie = response.cookies.get(trialCookie)!;
    expect(cookie).toMatchObject({httpOnly:true,secure:true,sameSite:'lax'});
    const state = query.get('state');
    return async (session=admin, expected=state) => {
      const result = await callback.GET(new NextRequest(origin+'/auth/callback?code=ok&state='+expected,{
        headers:{cookie:trialCookie+'='+cookie.value+'; '+sessionCookie+'='+session.sessionValue},
      }));
      expect(result.cookies.get(sessionCookie)).toBeUndefined();
      expect(result.status).toBe(303);
      return new URL(result.headers.get('location')!).searchParams.get('provider');
    };
  }

  it('reveals no client secret and offers editing only to fresh OIDC administrators',async () => {
    expect(await (await request(member)).json()).toEqual({enabled:true,issuer});
    const response = await request(admin);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const data = await response.json();
    expect(data).toMatchObject({issuer,canManage:true,clientId:'base',revision:0});
    expect(data).not.toHaveProperty('clientSecret');
    expect((await request(member,change)).status).toBe(403);
    expect((await request(await web.createWebSession('owner',new Date(),{method:'recovery'}))).status).toBe(403);
    expect((await request(admin,change,'https://unrelated.test')).status).toBe(403);
    expect((await request({...admin,csrfValue:'wrong'},change)).status).toBe(403);
    const old = await web.createWebSession('owner',new Date(Date.now()-660000));
    expect(await (await request(old)).json()).toMatchObject({canManage:false});
    expect((await request(old,change)).status).toBe(403);
  });
  it('rejects an unpinned issuer, client changes without credentials and stale revisions',async () => {
    expect((await request(admin,{...change,issuer:'https://unrelated.test'})).status).toBe(400);
    expect((await request(admin,{...change,clientSecret:undefined})).status).toBe(400);
    expect((await request(admin,{...change,revision:1})).status).toBe(409);
    expect(await sql`SELECT FROM oidc_provider_trials`).toHaveLength(0);
  });
  it('keeps the active client until a same-browser sign-in, handles reset, prevents replay and audits no secrets',async () => {
    const finish = await trial();
    const rows = await sql`SELECT encrypted_config FROM oidc_provider_trials`;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(change.clientSecret);
    expect(await provider.effectiveOidcConfig()).toMatchObject({config:{clientId:'base'}});
    expect(await finish(member)).toBe('failed');
    expect(await finish()).toBe('saved');
    expect(await finish()).toBe('failed');
    expect(await provider.effectiveOidcConfig()).toMatchObject({config:{clientId:'replacement',adminGroup:'ops'}});
    expect((await web.lookupWebSession(member.sessionValue)).found).toBe(false);
    const mine = await web.lookupWebSession(admin.sessionValue);
    expect(mine).toMatchObject({found:true,user:{groups}});
    expect(await (await request(admin)).json()).toMatchObject({override:true,revision:1});
    const log = await sql`SELECT details_json FROM events WHERE action='oidc.provider_updated'`;
    expect(log).toHaveLength(1);
    expect(JSON.stringify(log)).not.toContain(change.clientSecret);
    groups=['members','admins'];
    expect(await (await trial({reset:true,revision:1}))()).toBe('saved');
    expect(await provider.effectiveOidcConfig()).toMatchObject({config:{clientId:'base',providerRevision:2}});
  });
  it.each(['state','identity','membership','auth_time','revision','expired','session','client'] as const)(
    'preserves the active provider after a failed %s check', async reason => {
      const finish = await trial(reason==='client'?{...change,clientSecret:'different'}:change);
      if (reason==='identity') sub='member';
      if (reason==='membership') groups=['users'];
      if (reason==='auth_time') authTime=1;
      if (reason==='revision') rotate=true;
      if (reason==='expired') await sql`UPDATE oidc_provider_trials SET expires_at=now()-interval '1 minute'`;
      if (reason==='session') await web.destroyWebSession(admin.sessionValue);
      expect(await finish(admin,reason==='state'?'invalid':undefined)).toBe('failed');
      expect(await finish()).toBe('failed');
      expect(await provider.effectiveOidcConfig()).toMatchObject({config:{clientId:'base'}});
      expect((await web.lookupWebSession(member.sessionValue)).found).toBe(true);
    });
  it('fails closed if the encryption key changes and honors the deployment override', async () => {
    expect(await (await trial())()).toBe('saved');
    vi.stubEnv('PCP_INSTANCE_SECRET',randomBytes(32).toString('hex'));
    expect(await provider.effectiveOidcConfig()).toMatchObject({enabled:false});
    vi.stubEnv('PCP_OIDC_USE_ENV','1');
    expect(await provider.effectiveOidcConfig()).toMatchObject({config:{clientId:'base'}});
    expect(await (await request(admin)).json()).toMatchObject({managed:true,canManage:false});
    expect((await request(admin,change)).status).toBe(403);
  });
  it('enforces the verified group on component access, including resets and operator overrides', async () => {
    const {artifactAccessCurrent} = await import('../src/lib/artifact-access');
    const actor = {kind:'user' as const, userId:'member', displayName:'Member', isAdmin:false};
    const check = (browser:Session) => artifactAccessCurrent(new NextRequest(origin+'/api/v1/artifacts',{
      headers:{cookie:sessionCookie+'='+browser.sessionValue},
    }),actor,'core');
    await sql`UPDATE users SET groups_json='["members"]' WHERE id='member'`;
    const finish = await trial();
    expect(await check(member)).toBe(true);
    expect(await finish()).toBe('saved');
    expect(await check(member)).toBe(false);
    const renewed = await web.createWebSession('member');
    expect(await check(renewed)).toBe(false);
    await sql`UPDATE users SET groups_json='["users"]' WHERE id='member'`;
    expect(await check(renewed)).toBe(true);
    vi.stubEnv('PCP_OIDC_USE_ENV','1');
    expect(await check(renewed)).toBe(false);
    vi.stubEnv('PCP_OIDC_USE_ENV','0');
    groups=['members','admins'];
    expect(await (await trial({reset:true,revision:1}))()).toBe('saved');
    const reverted = await web.createWebSession('member');
    expect(await check(reverted)).toBe(false);
    await sql`UPDATE users SET groups_json='["members"]' WHERE id='member'`;
    expect(await check(reverted)).toBe(true);
  });
  it('discloses missing configuration names only when debug mode is on', async () => {
    vi.stubEnv('PCP_OIDC_ADMIN_GROUP','');
    expect(JSON.stringify(await (await config.GET()).json())).not.toContain('PCP_OIDC_ADMIN_GROUP');
    await sql`UPDATE service_diagnostics SET enabled=true`;
    expect(JSON.stringify(await (await config.GET()).json())).toContain('PCP_OIDC_ADMIN_GROUP');
    await sql`UPDATE service_diagnostics SET enabled=false`;
  });
  it.each(['audit','provider'] as const)('rolls back admin sign-in and debug shutdown after %s conflict', async reason => {
    await sql`UPDATE service_diagnostics SET enabled=true, first_admin_at=NULL`;
    const oidc = await provider.effectiveOidcConfig();
    if (!oidc.enabled) throw new Error('Missing test provider');
    const pending = await login.startLogin(oidc.config,'/profile');
    const query = new URL(pending.redirectUrl).searchParams;
    groups=['members','admins']; nonce=query.get('nonce')!;
    rotate=reason==='provider';
    if (!rotate) await sql`ALTER TABLE events ADD CONSTRAINT deny_audit CHECK(action<>'auth.login') NOT VALID`;
    try {
      await expect(login.completeLogin(oidc.config,{code:'ok',state:query.get('state'),error:null},pending.browserValue))
        .rejects.toThrow();
      expect(await sql`SELECT FROM web_sessions`).toHaveLength(2);
      expect((await sql`SELECT enabled,first_admin_at FROM service_diagnostics`)[0]).toMatchObject({enabled:true,first_admin_at:null});
    } finally { if (!rotate) await sql`ALTER TABLE events DROP CONSTRAINT deny_audit`; }
  });
});
