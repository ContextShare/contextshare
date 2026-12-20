import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ABSOLUTE_TTL_MS, HOUR_MS } from '../src/lib/browser-retention';

const base = process.env.PCP_TEST_DATABASE_URL;
const target = base ? new URL(base) : undefined;
const safe = target && /test/i.test(target.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);

describe.skipIf(!safe)('remembered sign-ins in isolated PostgreSQL', () => {
  let web: typeof import('../src/lib/web-session');
  let api: typeof import('../src/app/api/v1/profile/devices/route');
  let sql: ReturnType<typeof postgres>;
  let created = false;
  const name = 'pcp_test_devices_' + randomUUID().replaceAll('-', '');
  const me = 'user-one';
  const token = randomBytes(32).toString('hex');
  beforeAll(async () => {
    if (!target || !base || !safe) throw new Error('Device tests require a disposable test database');
    const admin = postgres(base, { max: 1 });
    try {
      await admin`CREATE DATABASE ${admin(name)}`;
      created = true;
    } finally { await admin.end(); }
    target.pathname = '/' + name;
    vi.stubEnv('DATABASE_URL', target.href);
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '1');
    vi.stubEnv('PCP_ADMIN_TOKEN', token);
    const { ensureDatabaseSchema } = await import('../src/lib/setup-schema');
    await ensureDatabaseSchema();
    await (await import('../src/lib/admin-token')).storeAdminToken(token, 'env');
    sql = postgres(target.href, { onnotice() {} });
    await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin) VALUES
      (${me},'https://id.test','one','One',true),('other','https://id.test','two','Two',false)`;
    web = await import('../src/lib/web-session');
    api = await import('../src/app/api/v1/profile/devices/route');
  }, 30_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql?.end();
    if (!created || !base) return;
    const admin = postgres(base, { max: 1 });
    try { await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`; }
    finally { await admin.end(); }
  });

  type Session = { sessionValue: string; csrfValue: string; id: string };
  async function login(hours = 0, owner = me, method: 'oidc' | 'recovery' = 'oidc', now = new Date()) {
    const browser = await web.createWebSession(owner, now, {
      method, rememberHours: hours, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 ignored-private-suffix',
    });
    const [row] = await sql`SELECT device_id FROM web_sessions WHERE id_hash=${web.sha256Hex(browser.sessionValue)}`;
    return { ...browser, id: String(row.device_id) };
  }
  function call(session?: Session, action?: Record<string, unknown>, csrf = session?.csrfValue, bearer?: string) {
    const headers = new Headers();
    if (session) headers.set('cookie', web.SESSION_COOKIE + '=' + session.sessionValue);
    if (csrf) headers.set(web.CSRF_HEADER, csrf);
    if (bearer) headers.set('authorization', 'Bearer ' + bearer);
    const req = new NextRequest('https://pcp.test/api/v1/profile/devices', {
      method: action ? 'POST' : 'GET', headers,
      body: action ? JSON.stringify({ current_device_id: session?.id, ...action }) : undefined,
    });
    return action ? api.POST(req) : api.GET(req);
  }
  const renew = { action: 'renew' };

  it('preserves existing fixed sessions and idempotently migrates old OIDC login state', async () => {
    const migration = await readFile('drizzle/057_remembered_devices.sql', 'utf8');
    await sql.begin(async tx => {
      await tx`CREATE SCHEMA legacy`;
      await tx`SET LOCAL search_path=legacy`;
      await tx`CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text)`;
      await tx`CREATE TABLE web_sessions(id_hash text PRIMARY KEY,created_at timestamptz,expires_at timestamptz,last_seen_at timestamptz)`;
      await tx`INSERT INTO web_sessions VALUES ('first',now(),now()+interval '12 hours',NULL),('second',now(),now()+interval '1 hour',NULL)`;
      await tx`CREATE TABLE oidc_login_states(id_hash text PRIMARY KEY)`;
      await tx`INSERT INTO oidc_login_states VALUES ('pending')`;
      await tx.unsafe(migration);
      await tx.unsafe(migration);
      const rows = await tx`SELECT device_id,auth_method,remember_hours,extract(epoch FROM expires_at-created_at)::int AS seconds
        FROM web_sessions ORDER BY id_hash`;
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ auth_method: 'oidc', remember_hours: 0, seconds: 43200 });
      expect(rows[1].device_id).not.toBe(rows[0].device_id);
      expect(rows[1].seconds).toBe(3600);
      expect((await tx`SELECT remember_hours FROM oidc_login_states`)[0].remember_hours).toBe(0);
    });
  });

  it('lists only this owner’s sessions, omits cookies and raw agents, and leaves expiry unchanged on reads', async () => {
    const a = await login(72);
    const b = await login(12, 'other');
    const result = await call(a);
    expect(result.status).toBe(200);
    expect(result.headers.get('Cache-Control')).toContain('no-store');
    const data = await result.json();
    expect(data.current_device_id).toBe(a.id);
    expect(data.devices).toContainEqual(expect.objectContaining({
      label: 'Chrome on Windows', remember_hours: 72, expires_at: a.expiresAt.toISOString(),
    }));
    for (const hidden of [b.id, a.sessionValue, web.sha256Hex(a.sessionValue), a.csrfValue, 'ignored-private-suffix']) {
      expect(JSON.stringify(data)).not.toContain(hidden);
    }
    expect((await web.lookupWebSession(a.sessionValue))).toMatchObject({ expiresAt: a.expiresAt });
    expect(result.headers.has('set-cookie')).toBe(false);
    expect((await call()).status).toBe(401);
    expect((await call(a, undefined, undefined, token)).status).toBe(403);
  });

  it('requires both the browser and CSRF, rejects stale tabs and never lets a request select a longer period', async () => {
    const a = await login(24);
    const b = await login(72);
    expect((await call(a, renew, '')).status).toBe(403);
    expect((await call(a, renew, b.csrfValue)).status).toBe(403);
    expect((await call(a, { ...renew, current_device_id: b.id })).status).toBe(401);
    expect((await call(a, { ...renew, remember_hours: 72 })).status).toBe(400);
    expect((await call(a, { ...renew, unknown: 'x'.repeat(600) })).status).toBe(400);
    expect((await web.lookupWebSession(a.sessionValue))).toMatchObject({ expiresAt: a.expiresAt });
  });

  it('keeps standard and invalid preferences fixed and recovery nonrenewable', async () => {
    for (const hours of [0, 73, -1, 12.5]) {
      const a = await login(hours);
      expect(a.maxAge).toBe(43200);
      expect((await call(a, renew)).status).toBe(409);
    }
    const recovery = await login(72, me, 'recovery');
    expect(recovery.maxAge).toBe(3600);
    expect(await web.lookupWebSession(recovery.sessionValue)).toMatchObject({ method: 'recovery', rememberHours: 0 });
    expect((await call(recovery)).status).toBe(403);
    expect((await call(recovery, renew)).status).toBe(403);
    await expect(sql`UPDATE web_sessions SET remember_hours=12 WHERE device_id=${recovery.id}`).rejects.toMatchObject({ code: '23514' });
  });

  it.each([12, 24, 48, 72])('renews both secure cookies and the row for an idle period of %i hours', async hours => {
    const a = await login(hours, me, 'oidc', new Date(Date.now() - 3600_000));
    const result = await call(a, renew);
    expect(result.status).toBe(200);
    const data = await result.json();
    const lifetime = Date.parse(data.session_expires_at) - Date.parse(data.server_time);
    expect(lifetime).toBeLessThanOrEqual(hours * HOUR_MS);
    expect(lifetime).toBeGreaterThan(hours * HOUR_MS - 5000);
    const lookup = await web.lookupWebSession(a.sessionValue);
    expect(lookup).toMatchObject({ found: true, expiresAt: new Date(data.session_expires_at) });
    for (const name of [web.SESSION_COOKIE, web.CSRF_COOKIE]) {
      expect(result.cookies.get(name)).toMatchObject({
        secure: true, httpOnly: name === web.SESSION_COOKIE, sameSite: 'lax', path: '/', maxAge: Math.floor(lifetime / 1000),
      });
    }
  });

  it('pins every renewal to the original 30-day cutoff and rejects expired sign-ins', async () => {
    const a = await login(72);
    const cutoff = new Date(Date.now() + HOUR_MS);
    await sql`UPDATE web_sessions SET created_at=${new Date(cutoff.getTime() - ABSOLUTE_TTL_MS)},expires_at=${cutoff}
      WHERE device_id=${a.id}`;
    const concurrent = await Promise.all([call(a, renew), call(a, renew)]);
    for (const result of concurrent) {
      expect(result.status).toBe(200);
      expect((await result.json()).session_expires_at).toBe(cutoff.toISOString());
      expect(result.cookies.get(web.SESSION_COOKIE)!.maxAge).toBeLessThanOrEqual(3600);
    }
    await expect(sql`UPDATE web_sessions SET expires_at=expires_at+interval '1 second' WHERE device_id=${a.id}`)
      .rejects.toMatchObject({ code: '23514' });
    const expired = await login(72, me, 'oidc', new Date(Date.now() - 73 * HOUR_MS));
    expect((await call(expired, renew)).status).toBe(401);
    expect((await web.lookupWebSession(expired.sessionValue)).found).toBe(false);
  });

  it('only revokes another active session of the same user and persists an audit event', async () => {
    const a = await login(24), b = await login(48), other = await login(72, 'other');
    const revoke = (device_id: string) => call(a, { action: 'revoke', device_id });
    expect((await revoke(a.id)).status).toBe(404);
    expect((await revoke(other.id)).status).toBe(404);
    expect((await revoke(b.id)).status).toBe(200);
    expect((await revoke(b.id)).status).toBe(404);
    expect((await call(b, renew)).status).toBe(401);
    expect((await call(a)).status).toBe(200);
    expect((await call(other)).status).toBe(200);
    expect(await sql`SELECT * FROM events WHERE action='auth.device_revoked' AND details_json->>'device_id'=${b.id}`).toHaveLength(1);
  });

  it('does not resurrect a revoked browser when a renewal is already in flight', async () => {
    const a = await login(12), b = await login(24);
    const [revoked, attempt] = await Promise.all([call(a, { action: 'revoke', device_id: b.id }), call(b, renew)]);
    expect(revoked.status).toBe(200);
    expect([200, 401]).toContain(attempt.status);
    expect((await call(b, renew)).status).toBe(401);
    expect((await web.lookupWebSession(b.sessionValue)).found).toBe(false);
  });
});
