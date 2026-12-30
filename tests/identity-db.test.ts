/**
 * End-to-end identity checks against a real PostgreSQL database, calling the
 * Next.js route handlers directly with a stand-in Casdoor (stubbed fetch).
 *
 * Uses a fresh database on the disposable PostgreSQL test server (requires CREATEDB).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import type { KeyLike } from 'jose';
import { ORIGIN, expectStatus, request, type Browser, type RequestOptions, type Routes } from './route-request';
import { isolatedPostgres } from './isolated-postgres';

const fixture = isolatedPostgres('identity');

const ISSUER = 'https://idp.example.test';
const ADMIN_TOKEN = 'break-glass-admin-token-for-tests-0123456789';
const OIDC_ENV = {
  PCP_OIDC_ISSUER: ISSUER,
  PCP_OIDC_CLIENT_ID: 'pcp-client',
  PCP_OIDC_CLIENT_SECRET: 'pcp-client-secret',
  PCP_OIDC_REDIRECT_URI: `${ORIGIN}/auth/callback`,
  PCP_OIDC_REQUIRED_GROUP: 'trance-0/app-pcp',
  PCP_OIDC_ADMIN_GROUP: 'trance-0/admin-pcp',
};

describe.skipIf(!fixture.enabled)('identity, ownership and claims (database)', () => {
  let privateKey: KeyLike;
  let jwks: unknown;
  // What the fake IdP puts in the next ID token.
  let nextIdentity: { sub: string; name: string; groups: string[]; nonce?: string; auth_time?: number } = { sub: '', name: '', groups: [] };
  let routes: Routes = {};
  let lib: {
    db: typeof import('../src/lib/db')['db'];
    sql: typeof import('drizzle-orm')['sql'];
    createClaim: typeof import('../src/lib/claims')['createClaim'];
    storeAdminToken: typeof import('../src/lib/admin-token')['storeAdminToken'];
  };
  let alice: Browser;
  let bob: Browser;
  let admin: Browser;

  async function call(route: string, method: string, url: string, opts: RequestOptions = {}, params: Record<string, string> = {}) {
    const res = await routes[route][method](request(url, { ...opts, method }), { params });
    const body = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    return { status: res.status, headers: res.headers, body };
  }
  const sessionAccess = (browser: Browser, id: string, status: number) =>
    expectStatus(call('session', 'GET', '', { browser }, { id }), status);
  const sessionIds = async (browser: Browser) =>
    (await call('sessions', 'GET', '/api/v1/sessions', { browser })).body.sessions.map((row: {id: string}) => row.id);
  const redeem = (browser: Browser, code: string, status: number, { csrf }: Pick<RequestOptions, 'csrf'> = {}) =>
    expectStatus(call('redeem', 'POST', '/api/v1/claims/redeem', { browser, csrf, body: { code } }), status);
  const appendMessage = (bearer: string, id: string, content: string) =>
    call('agentMessages', 'POST', '', { bearer, body: { messages: [{ role: 'user', content }] } }, { id });

  function cookieValue(res: Response, name: string) {
    const all = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
    const match = all.find((c) => c.startsWith(`${name}=`));
    return match ? decodeURIComponent(match.slice(name.length + 1).split(';')[0]) : undefined;
  }

  function loginForm(body: string, origin = ORIGIN) {
    return routes.login.POST(new NextRequest(ORIGIN + '/auth/login', {
      method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body,
    }), { params: {} });
  }

  async function signIn(identity: typeof nextIdentity, existing?: Browser, rememberHours?: number) {
    const start = rememberHours === undefined
      ? await routes.login.GET(request('/auth/login?next=/dashboard'), { params: {} })
      : await loginForm('next=/profile&remember_hours=' + rememberHours);
    expect(start.status).toBe(303);
    const authorize = new URL(start.headers.get('location')!);
    const stateCookie = cookieValue(start, '__Host-pcp_oidc')!;
    nextIdentity = { ...identity, nonce: authorize.searchParams.get('nonce')! };
    const cookies: Record<string, string> = { '__Host-pcp_oidc': stateCookie };
    if (existing) cookies['__Host-pcp_session'] = existing.session;
    const callback = await routes.callback.GET(
      request(`/auth/callback?code=code-1&state=${authorize.searchParams.get('state')}&remember_hours=72`, { cookies }),
      { params: {} },
    );
    return { callback, authorize, stateCookie, browser: { session: cookieValue(callback, '__Host-pcp_session') || '', csrf: cookieValue(callback, '__Host-pcp_csrf') || '' } };
  }

  beforeAll(async () => {
    await fixture.create({...OIDC_ENV, PCP_BREAK_GLASS_ADMIN_LOGIN: undefined, PCP_ADMIN_TOKEN: undefined});

    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' }] };

    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      if (url === `${ISSUER}/.well-known/openid-configuration`) {
        return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` });
      }
      if (url === `${ISSUER}/jwks`) return json(jwks);
      if (url === `${ISSUER}/token`) {
        const form = new URLSearchParams(String(init?.body));
        if (!form.get('code_verifier')) return json({ error: 'invalid_request' });
        const idToken = await new SignJWT({ nonce: nextIdentity.nonce, name: nextIdentity.name, groups: nextIdentity.groups,
          auth_time: nextIdentity.auth_time })
          .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
          .setSubject(nextIdentity.sub).setIssuer(ISSUER).setAudience('pcp-client').setIssuedAt().setExpirationTime('5m')
          .sign(privateKey);
        return json({ access_token: 'unused', id_token: idToken });
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    const { db } = await import('../src/lib/db');
    const { sql } = await import('drizzle-orm');
    const { ensureDatabaseSchema } = await import('../src/lib/setup-schema');
    const { createClaim } = await import('../src/lib/claims');
    const { storeAdminToken } = await import('../src/lib/admin-token');
    lib = { db, sql, createClaim, storeAdminToken };

    await ensureDatabaseSchema();
    await db.execute(sql.raw(`TRUNCATE claim_attempts, claims, identities, web_sessions, oidc_login_states, session_links,
      scoped_tokens, session_tokens, messages, compactions, events, sessions, topics, users, ui_auth CASCADE`));
    await storeAdminToken(ADMIN_TOKEN, 'env');

    routes = {
      login: await import('../src/app/auth/login/route'),
      callback: await import('../src/app/auth/callback/route'),
      logout: await import('../src/app/auth/logout/route'),
      me: await import('../src/app/api/v1/auth/me/route'),
      check: await import('../src/app/api/v1/auth/check/route'),
      sessions: await import('../src/app/api/v1/sessions/route'),
      session: await import('../src/app/api/v1/sessions/[id]/route'),
      tokens: await import('../src/app/api/v1/sessions/[id]/tokens/route'),
      scopedTokens: await import('../src/app/api/v1/tokens/route'),
      claims: await import('../src/app/api/v1/sessions/[id]/claims/route'),
      redeem: await import('../src/app/api/v1/claims/redeem/route'),
      topics: await import('../src/app/api/v1/topics/route'),
      transcript: await import('../src/app/r/[sessionId]/transcript/route'),
      agentMessages: await import('../src/app/api/v1/agent/sessions/[id]/messages/route'),
    } as unknown as Routes;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await fixture.close();
  });

  it('anonymous callers get 401 from UI APIs', async () => {
    await expectStatus(call('sessions', 'GET', '/api/v1/sessions'), 401);
    await expectStatus(call('me', 'GET', '/api/v1/auth/me'), 401);
    await expectStatus(call('session', 'GET', '/api/v1/sessions/ses_x', {}, { id: 'ses_x' }), 401);
  });

  it('break-glass admin token is rejected unless explicitly enabled', async () => {
    const disabled = await expectStatus(call('sessions', 'GET', '/api/v1/sessions', { bearer: ADMIN_TOKEN }), 401);
    expect(disabled.body.code).toBe('BREAK_GLASS_DISABLED');
    await expectStatus(call('check', 'GET', '/api/v1/auth/check', { bearer: ADMIN_TOKEN }), 401);

    process.env.PCP_BREAK_GLASS_ADMIN_LOGIN = '1';
    try {
      await expectStatus(call('sessions', 'GET', '/api/v1/sessions', { bearer: ADMIN_TOKEN }), 200);
      await expectStatus(call('sessions', 'GET', '/api/v1/sessions', { bearer: 'wrong-token-value-wrong-token-value' }), 401);
    } finally {
      delete process.env.PCP_BREAK_GLASS_ADMIN_LOGIN;
    }
  });

  it('login is disabled (fail closed) when OIDC configuration is missing', async () => {
    delete process.env.PCP_OIDC_CLIENT_SECRET;
    try {
      const res = await routes.login.GET(request('/auth/login'), { params: {} });
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toContain('auth_error=OIDC_DISABLED');
    } finally {
      process.env.PCP_OIDC_CLIENT_SECRET = OIDC_ENV.PCP_OIDC_CLIENT_SECRET;
    }
  });

  it('a signed-in Casdoor user without the app group is denied at the callback', async () => {
    const { callback, browser } = await signIn({ sub: 'sub-outsider', name: 'outsider', groups: ['trance-0/other'] });
    expect(callback.status).toBe(303);
    expect(callback.headers.get('location')).toBe(`${ORIGIN}/login?auth_error=GROUP_REQUIRED`);
    expect(browser.session).toBe('');
    const rows = await lib.db.execute(lib.sql`SELECT id FROM users WHERE oidc_sub = 'sub-outsider'`);
    expect(rows.length).toBe(0);
  });

  it('rejects a callback with a wrong state and a replayed callback', async () => {
    const start = await routes.login.GET(request('/auth/login'), { params: {} });
    const authorize = new URL(start.headers.get('location')!);
    const stateCookie = cookieValue(start, '__Host-pcp_oidc')!;
    nextIdentity = { sub: 'sub-alice', name: 'alice', groups: ['trance-0/app-pcp'], nonce: authorize.searchParams.get('nonce')! };
    const wrong = await routes.callback.GET(request('/auth/callback?code=c&state=forged', { cookies: { '__Host-pcp_oidc': stateCookie } }), { params: {} });
    expect(wrong.headers.get('location')).toContain('auth_error=LOGIN_STATE_MISMATCH');
    // The login state is single use: even the right state now fails.
    const replay = await routes.callback.GET(
      request(`/auth/callback?code=c&state=${authorize.searchParams.get('state')}`, { cookies: { '__Host-pcp_oidc': stateCookie } }),
      { params: {} },
    );
    expect(replay.headers.get('location')).toContain('auth_error=LOGIN_STATE_MISSING');
    expect(cookieValue(replay, '__Host-pcp_session') || '').toBe('');
  });

  it('signs in app-pcp users and admin-pcp admins with secure cookies', async () => {
    const a = await signIn({ sub: 'sub-alice', name: 'alice', groups: ['trance-0/app-pcp'] });
    expect(a.callback.headers.get('location')).toBe(`${ORIGIN}/dashboard`);
    const setCookies = (a.callback.headers as Headers & { getSetCookie: () => string[] }).getSetCookie();
    const sessionCookie = setCookies.find((c) => c.startsWith('__Host-pcp_session='))!;
    expect(sessionCookie).toMatch(/HttpOnly/i);
    expect(sessionCookie).toMatch(/Secure/i);
    expect(sessionCookie).toMatch(/SameSite=lax/i);
    expect(sessionCookie).toMatch(/Path=\//i);
    expect(sessionCookie).toMatch(/Max-Age=43200\b/i);
    alice = a.browser;
    bob = (await signIn({ sub: 'sub-bob', name: 'bob', groups: ['trance-0/app-pcp'] })).browser;
    admin = (await signIn({ sub: 'sub-admin', name: 'ncadmin', groups: ['trance-0/app-pcp', 'trance-0/admin-pcp'] })).browser;

    const me = await call('me', 'GET', '/api/v1/auth/me', { browser: alice });
    expect(me.body).toMatchObject({ display_name: 'alice', is_admin: false, method: 'oidc' });
    expect((await call('me', 'GET', '/api/v1/auth/me', { browser: admin })).body.is_admin).toBe(true);
  });

  it('uses the explicit same-origin idle period bound to the OIDC state, never the callback query', async () => {
    const authTime = Math.floor(Date.now() / 1000) - 15;
    const result = await signIn({ sub: 'sub-remember', name: 'Remember', groups: ['trance-0/app-pcp'],
      auth_time: authTime }, undefined, 48);
    expect(result.callback.headers.get('location')).toBe(ORIGIN + '/profile');
    expect(result.authorize.searchParams.get('prompt')).toBe('login');
    expect(result.authorize.searchParams.has('remember_hours')).toBe(false);
    const cookies = (result.callback.headers as Headers & { getSetCookie: () => string[] }).getSetCookie();
    for (const name of ['__Host-pcp_session', '__Host-pcp_csrf']) {
      expect(cookies.find(cookie => cookie.startsWith(name + '='))).toMatch(/Max-Age=172800\b/i);
    }
    const me = await call('me', 'GET', '/api/v1/auth/me', { browser: result.browser });
    expect(me.body).toMatchObject({ remember_hours: 48, device_id: expect.any(String) });
    const { lookupWebSession } = await import('../src/lib/web-session');
    expect(await lookupWebSession(result.browser.session)).toMatchObject({ createdAt: new Date(authTime * 1000) });
  });

  it('rejects malformed, duplicate and cross-origin remembered sign-ins before starting OIDC', async () => {
    for (const response of [await loginForm('remember_hours=72', 'https://other.example.test'),
      await loginForm('remember_hours=73'), await loginForm('remember_hours=12&remember_hours=48')]) {
      expect(response.headers.get('location')).toContain('auth_error=LOGIN_START_FAILED');
      expect(cookieValue(response, '__Host-pcp_oidc')).toBeUndefined();
    }
  });

  it('rejects an earlier SSO authentication when the provider supplies auth_time', async () => {
    const result = await signIn({ sub: 'sub-stale', name: 'Stale', groups: ['trance-0/app-pcp'],
      auth_time: Math.floor(Date.now() / 1000) - 3600 }, undefined, 72);
    expect(result.callback.headers.get('location')).toContain('auth_error=OIDC_ID_TOKEN_INVALID');
    expect(result.browser.session).toBe('');
  });

  it('regenerates the session on login (old session id stops working)', async () => {
    const first = (await signIn({ sub: 'sub-carol', name: 'carol', groups: ['trance-0/app-pcp'] })).browser;
    const second = (await signIn({ sub: 'sub-carol', name: 'carol', groups: ['trance-0/app-pcp'] }, first)).browser;
    expect(second.session).not.toBe(first.session);
    await expectStatus(call('me', 'GET', '/api/v1/auth/me', { browser: first }), 401);
    await expectStatus(call('me', 'GET', '/api/v1/auth/me', { browser: second }), 200);
  });

  it('state-changing requests need the CSRF header', async () => {
    const res = await expectStatus(call('sessions', 'POST', '/api/v1/sessions', { browser: alice, csrf: false, body: { title: 'x' } }), 403);
    expect(res.body.code).toBe('CSRF_REJECTED');
    await expectStatus(call('sessions', 'POST', '/api/v1/sessions', { browser: { ...alice, csrf: bob.csrf }, body: { title: 'x' } }), 403);
  });

  let aliceSession = '';
  let bobSession = '';
  let unownedSession = '';

  it('non-owners get 403 on another user\'s session; admins see all', async () => {
    aliceSession = (await call('sessions', 'POST', '/api/v1/sessions', { browser: alice, body: { title: 'alice notes' } })).body.id;
    bobSession = (await call('sessions', 'POST', '/api/v1/sessions', { browser: bob, body: { title: 'bob notes' } })).body.id;
    unownedSession = 'ses_unowned_1';
    await lib.db.execute(lib.sql`INSERT INTO sessions (id, title) VALUES (${unownedSession}, 'imported')`);

    await sessionAccess(alice, aliceSession, 200);
    await sessionAccess(bob, aliceSession, 403);
    await expectStatus(call('session', 'PATCH', '', { browser: bob, body: { title: 'pwned' } }, { id: aliceSession }), 403);
    await expectStatus(call('tokens', 'POST', '', { browser: bob, body: {} }, { id: aliceSession }), 403);
    await sessionAccess(alice, unownedSession, 403);
    await sessionAccess(admin, unownedSession, 200);
    await sessionAccess(admin, bobSession, 200);

    expect(await sessionIds(alice)).toEqual([aliceSession]);
    expect(await sessionIds(admin)).toEqual(expect.arrayContaining([aliceSession, bobSession, unownedSession]));
  });

  it('members manage their own work but cannot grant identities or delete another account’s session', async () => {
    for (const browser of [alice, admin]) {
      await expectStatus(call('topics', 'POST', '/api/v1/topics', { browser, body: { title: 't' } }), 200);
    }
    await expectStatus(call('session', 'DELETE', '', { browser: alice }, { id: bobSession }), 403);
    await expectStatus(call('claims', 'POST', '', { browser: alice, body: { principal: 'telegram:1' } }, { id: aliceSession }), 403);
    await expectStatus(call('session', 'PATCH', '', { browser: alice, body: { principal: 'telegram:999' } }, { id: aliceSession }), 403);
  });

  it('claim codes link the principal, are single-use, expire and reject wrong codes', async () => {
    const dm = 'ses_dm_1';
    await lib.db.execute(lib.sql`INSERT INTO sessions (id, title, principal, class) VALUES (${dm}, 'telegram dm', 'telegram:111', 'trusted')`);
    await sessionAccess(alice, dm, 403);

    const issued = await expectStatus(call('claims', 'POST', '', { browser: admin, body: {} }, { id: dm }), 200);
    const code: string = issued.body.code;
    expect(issued.body.claim_url).toContain('/claim?code=');
    const stored = await lib.db.execute(lib.sql`SELECT code_hash FROM claims WHERE id = ${issued.body.claim_id}`);
    expect(JSON.stringify(stored)).not.toContain(code.replace(/-/g, ''));

    const wrong = await redeem(alice, 'AAAAA-AAAAA-AAAAA-AAAAA', 400);
    expect(wrong.body.code).toBe('CLAIM_INVALID');

    await redeem(alice, code, 403, { csrf: false });
    const ok = await redeem(alice, code.toLowerCase(), 200);
    expect(ok.body).toMatchObject({ session_id: dm, principal: 'telegram:111' });
    await sessionAccess(alice, dm, 200);
    await sessionAccess(bob, dm, 403);

    const again = await redeem(bob, code, 409);
    expect(again.body.code).toBe('CLAIM_ALREADY_REDEEMED');

    const expiredDm = 'ses_dm_expired';
    await lib.db.execute(lib.sql`INSERT INTO sessions (id, title, principal, class) VALUES (${expiredDm}, 'old dm', 'telegram:222', 'trusted')`);
    const expired = await lib.createClaim(expiredDm, 'telegram:222', new Date(Date.now() - 16 * 60 * 1000));
    expect(expired.ok).toBe(true);
    const late = await redeem(bob, expired.ok ? expired.code : '', 410);
    expect(late.body.code).toBe('CLAIM_EXPIRED');
    await sessionAccess(bob, expiredDm, 403);
  });

  it('later sessions with a linked principal are owned automatically; group sessions stay admin-only', async () => {
    const later = 'ses_dm_later';
    await lib.db.execute(lib.sql`INSERT INTO sessions (id, title) VALUES (${later}, 'second telegram dm')`);
    await expectStatus(call('session', 'PATCH', '', { browser: admin, body: { principal: 'telegram:111', class: 'trusted' } }, { id: later }), 200);
    const owner = await lib.db.execute(lib.sql`SELECT owner_user_id FROM sessions WHERE id = ${later}`);
    const aliceRow = await lib.db.execute(lib.sql`SELECT id FROM users WHERE oidc_sub = 'sub-alice'`);
    expect(owner[0].owner_user_id).toBe(aliceRow[0].id);
    await sessionAccess(alice, later, 200);

    const group = 'ses_group_1';
    await lib.db.execute(lib.sql`INSERT INTO sessions (id, title, principal, class) VALUES (${group}, 'group', 'telegram:111', 'group')`);
    await sessionAccess(alice, group, 403);
    await sessionAccess(admin, group, 200);
    await expectStatus(call('claims', 'POST', '', { browser: admin, body: {} }, { id: group }), 409);
    const list = await sessionIds(alice);
    expect(list).not.toContain(group);
    expect(list).toEqual(expect.arrayContaining([aliceSession, 'ses_dm_1', later]));
  });

  it('a principal linked to one user cannot be claimed by another', async () => {
    const other = 'ses_dm_other';
    await lib.db.execute(lib.sql`INSERT INTO sessions (id, title, principal, class) VALUES (${other}, 'dm', 'telegram:111', 'trusted')`);
    const claim = await lib.createClaim(other, 'telegram:111');
    const res = await redeem(bob, claim.ok ? claim.code : '', 409);
    expect(res.body.code).toBe('PRINCIPAL_LINKED_ELSEWHERE');
  });

  it('rate-limits failed claim redemption', async () => {
    const carol = (await signIn({ sub: 'sub-dave', name: 'dave', groups: ['trance-0/app-pcp'] })).browser;
    for (let i = 0; i < 10; i += 1) await redeem(carol, 'nope', 400);
    await redeem(carol, 'nope', 429);
  });

  it('the existing agent recording-token flow still works and stays session-scoped', async () => {
    const minted = await expectStatus(call('tokens', 'POST', '', { browser: alice, body: { expires_in: '7d' } }, { id: aliceSession }), 200);
    const token: string = minted.body.token;

    await expectStatus(appendMessage(token, aliceSession, 'hello from an agent'), 200);
    await expectStatus(appendMessage(token, bobSession, 'x'), 403);
    const count = await lib.db.execute(lib.sql`SELECT count(*)::int AS n FROM messages WHERE session_id = ${aliceSession}`);
    expect(count[0].n).toBe(1);
    // Agent tokens are not web UI credentials.
    await expectStatus(call('sessions', 'GET', '/api/v1/sessions', { bearer: token }), 401);
  });

  it('issues a transcript-only resume token scoped to the selected session', async () => {
    const minted = await expectStatus(call('tokens','POST','',{browser:alice, body:{purpose:'resume'}},{id:aliceSession}), 200);
    expect(minted.headers.get('cache-control')).toContain('no-store');
    const bearer: string = minted.body.access_token;
    expect(typeof bearer === 'string' && bearer.length === 64).toBe(true);
    await expectStatus(call('transcript','GET','',{bearer},{sessionId:aliceSession}), 200);
    await expectStatus(call('transcript','GET','',{bearer},{sessionId:'another'}), 403);
    await expectStatus(appendMessage(bearer, aliceSession, 'must not append'), 403);
  });

  it.each(['tokens', 'scopedTokens'])('keeps %s visibility, metadata and change history scoped', async route => {
    const recording = route === 'tokens';
    const send = (method: string, browser: Browser, body?: unknown) =>
      call(route, method, '', { browser, body }, { id: browser === bob ? bobSession : aliceSession });
    await expectStatus(send('DELETE', alice, null), 400);
    const name = 'Review credential';
    const created = await send('POST', alice, recording ? { name } : { name, scope: 'session', session_id: aliceSession });
    expect(created.body).toMatchObject({ name, expires_in: '7d', status: 'active' });
    const list = async () => (await send('GET', alice)).body.tokens.find((row: {name: string}) => row.name === name);
    const row = await list();
    expect(row).toMatchObject(recording ? { can_rename_session: true } : { session_id: aliceSession, scope: 'session' });
    expect(JSON.stringify(row)).not.toMatch(/token_hash|tokenHash|salt|token_prefix|tokenPrefix|access_token/);
    expect(JSON.stringify(row)).not.toContain(created.body.token);
    const token_id = row.id;
    const edit = { token_id, name: 'Renamed', revoke: true };
    for (const method of ['PATCH', 'DELETE']) await expectStatus(send(method, bob, edit), 404);
    await expectStatus(send('PATCH', alice, { token_id }), 400);
    expect((await send('PATCH', alice, edit)).body).toEqual({ success: true, id: token_id, revoked: true });
    expect((await send('DELETE', alice, { token_id })).body).toEqual({ success: true, id: token_id, deleted: true });
    const audit = await lib.db.execute(lib.sql`SELECT action,details_json FROM events
      WHERE actor='human' AND session_id=${aliceSession} AND details_json->>'token_id'=${token_id} ORDER BY action`);
    expect(audit.map(row => row.action)).toEqual(recording
      ? ['token.created', 'token.deleted', 'token.renamed', 'token.revoked']
      : ['token.created', 'token.deleted', 'token.revoked']);
    expect(audit[1].details_json).toEqual({ token_id, token_name: 'Renamed' });
    if (recording) expect(audit[2].details_json).toEqual({ token_id, old_name: name, new_name: 'Renamed' });
  });

  it('logout revokes the server-side session', async () => {
    await expectStatus(call('logout', 'POST', '/auth/logout', { browser: bob, csrf: false }), 403);
    await expectStatus(call('logout', 'POST', '/auth/logout', { browser: bob }), 200);
    await expectStatus(call('me', 'GET', '/api/v1/auth/me', { browser: bob }), 401);
  });
});
