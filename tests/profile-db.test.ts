import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import postgres from 'postgres';

const url = process.env.PCP_TEST_DATABASE_URL;
const actor = vi.hoisted(() => ({ kind: 'user', userId: 'me', isAdmin: true }));
vi.mock('../src/lib/ui-auth', () => ({ authenticateUi: async () => ({ actor }) }));

describe.skipIf(!url || !/test/i.test(new URL(url).pathname))('personal profile', () => {
  let client: ReturnType<typeof postgres>;
  let get: typeof import('../src/app/api/v1/profile/route').GET;
  const request = (recent = false) => get(new NextRequest('https://pcp.test/api/v1/profile?user_id=other' + (recent ? '&recent=1' : '')));
  beforeAll(async () => {
    const admin = postgres(url!, { max: 1 });
    const name = 'pcp_test_profile_' + randomUUID().replaceAll('-', '');
    await admin`CREATE DATABASE ${admin(name)}`;
    await admin.end();
    const target = new URL(url!);
    target.pathname = '/' + name;
    vi.stubEnv('DATABASE_URL', target.href);
    vi.stubEnv('PCP_STATS_ENABLED', 'true');
    vi.stubEnv('PCP_OIDC_REDIRECT_URI', 'https://pcp.test/auth/callback');
    for (const key of ['CLIENT_ID', 'CLIENT_SECRET', 'REQUIRED_GROUP', 'ADMIN_GROUP']) vi.stubEnv('PCP_OIDC_' + key, 'fixture');
    client = postgres(target.href);
    await client`CREATE TABLE users(id text PRIMARY KEY, component_preferences jsonb NOT NULL DEFAULT '{}')`;
    await client`INSERT INTO users (id) VALUES ('me'), ('empty'), ('timeline')`;
    await client`INSERT INTO users VALUES ('opted-out', '{"contextstats":false}')`;
    await client`CREATE TABLE tasks(owner_user_id text, completed boolean)`;
    await client`CREATE TABLE identities(user_id text, principal text)`;
    await client`INSERT INTO identities VALUES ('timeline','chat:fixture')`;
    await client`CREATE TABLE sessions(
      owner_user_id text, archived boolean, class text, principal text, id text, title text,
      last_message_at timestamptz, created_at timestamptz DEFAULT '2030-01-01T00:00:00Z'
    )`;
    await client`INSERT INTO tasks VALUES ('me',true), ('me',false), ('other',true), (null,false)`;
    await client`INSERT INTO sessions(owner_user_id, archived, class, principal, id, title) VALUES
      ('me',true,'trusted',null,'a','Archived'), ('me',false,'group',null,'b','Group'),
      ('other',false,'trusted','chat:fixture','c','Other owner'),
      (null,false,'trusted','chat:fixture','d','Linked only'),
      ('timeline',true,'trusted',null,'e','Archived'), ('timeline',false,'group',null,'f','Group')`;
    await client`INSERT INTO sessions(owner_user_id, archived, class, id, title, last_message_at, created_at)
      SELECT 'timeline', false, 'trusted', 's' || n, 'Session ' || n,
        CASE WHEN n < 8 THEN '2026-01-01 00:00:00+00'::timestamptz + n * interval '1 day' END,
        CASE WHEN n = 8 THEN '2026-01-09 00:00:00+00'::timestamptz ELSE '2026-01-01 00:00:00+00'::timestamptz END
      FROM generate_series(1,8) n`;
    get = (await import('../src/app/api/v1/profile/route')).GET;
  });
  beforeEach(() => {
    Object.assign(actor, { kind: 'user', userId: 'me', isAdmin: true });
    vi.stubEnv('PCP_OIDC_ISSUER', 'https://auth.example.org/');
  });
  afterAll(async () => { vi.unstubAllEnvs(); await client?.end(); });
  it('keeps admin totals personal and ignores supplied owner IDs', async () => {
    const result = await request();
    expect(result.headers.get('cache-control')).toContain('no-store');
    expect(await result.json()).toEqual({ account_url: 'https://auth.example.org/account',
      stats: { tasks: 2, completed: 1, sessions: 1, archived: 1 } });
  });
  it.each([false, true])('opts in to six recent owned, non-archived personal timelines, admin=%s', async isAdmin => {
    actor.isAdmin = isAdmin;
    actor.userId = 'timeline';
    const result = await request(true);
    expect(result.headers.get('cache-control')).toContain('private, no-store');
    const data = await result.json();
    expect(data.stats.sessions).toBe(9);
    expect(data.recent_sessions).toEqual([8, 7, 6, 5, 4, 3].map(n => ({
      id: 's' + n, title: 'Session ' + n,
      last_message_at: n === 8 ? null : new Date(Date.UTC(2026, 0, n + 1)).toISOString(),
      created_at: new Date(Date.UTC(2026, 0, n === 8 ? 9 : 1)).toISOString(),
    })));
  });
  it('returns an empty timeline list when all personal sessions are archived or group sessions', async () => {
    expect((await (await request(true)).json()).recent_sessions).toEqual([]);
  });
  it('keeps the account link without totals when Stats is disabled or the user row is missing', async () => {
    for (const userId of ['opted-out', 'missing']) {
      actor.userId = userId;
      expect(await (await request()).json()).toEqual({ account_url: 'https://auth.example.org/account', stats: null });
      expect(await (await request(true)).json()).toEqual({ account_url: 'https://auth.example.org/account', stats: null });
    }
  });
  it('shows zero totals and suppresses unsafe provider URLs', async () => {
    actor.userId = 'empty';
    vi.stubEnv('PCP_OIDC_ISSUER', 'https://name:password@example.org');
    expect(await (await request()).json()).toEqual({ account_url: null,
      stats: { tasks: 0, completed: 0, sessions: 0, archived: 0 } });
  });
  it('does not expose an account or totals to break-glass login', async () => {
    actor.kind = 'break_glass';
    expect(await (await request()).json()).toEqual({ account_url: null, stats: null });
    expect(await (await request(true)).json()).toEqual({ account_url: null, stats: null });
  });
});
