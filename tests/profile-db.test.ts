import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import postgres from 'postgres';

const url = process.env.PCP_TEST_DATABASE_URL;
const actor = vi.hoisted(() => ({ kind: 'user', userId: 'me', isAdmin: true }));
vi.mock('../src/lib/ui-auth', () => ({ authenticateUi: async () => ({ actor }) }));

describe.skipIf(!url || !/test/i.test(new URL(url).pathname))('personal profile', () => {
  let client: ReturnType<typeof postgres>;
  let get: typeof import('../src/app/api/v1/profile/route').GET;
  const request = () => get(new NextRequest('https://pcp.test/api/v1/profile?user_id=other'));
  beforeAll(async () => {
    const admin = postgres(url!, { max: 1 });
    const name = 'pcp_test_profile_' + randomUUID().replaceAll('-', '');
    await admin`CREATE DATABASE ${admin(name)}`;
    await admin.end();
    const target = new URL(url!);
    target.pathname = '/' + name;
    vi.stubEnv('DATABASE_URL', target.href);
    vi.stubEnv('PCP_STATS_ENABLED', 'true');
    vi.stubEnv('PCP_OIDC_ISSUER', 'https://auth.example.org/');
    vi.stubEnv('PCP_OIDC_REDIRECT_URI', 'https://pcp.test/auth/callback');
    for (const key of ['CLIENT_ID', 'CLIENT_SECRET', 'REQUIRED_GROUP', 'ADMIN_GROUP']) vi.stubEnv('PCP_OIDC_' + key, 'fixture');
    client = postgres(target.href);
    await client`CREATE TABLE users(id text PRIMARY KEY, component_preferences jsonb NOT NULL DEFAULT '{}')`;
    await client`INSERT INTO users (id) VALUES ('me'), ('empty')`;
    await client`INSERT INTO users VALUES ('opted-out', '{"contextstats":false}')`;
    await client`CREATE TABLE tasks(owner_user_id text, completed boolean)`;
    await client`CREATE TABLE sessions(owner_user_id text, archived boolean, class text)`;
    await client`INSERT INTO tasks VALUES ('me',true), ('me',false), ('other',true), (null,false)`;
    await client`INSERT INTO sessions VALUES ('me',true,'trusted'), ('me',false,'group'), ('other',false,'trusted')`;
    get = (await import('../src/app/api/v1/profile/route')).GET;
  });
  afterAll(async () => { vi.unstubAllEnvs(); await client?.end(); });
  it('keeps admin totals personal and ignores supplied owner IDs', async () => {
    const result = await request();
    expect(result.headers.get('cache-control')).toContain('no-store');
    expect(await result.json()).toEqual({ account_url: 'https://auth.example.org/account',
      stats: { tasks: 2, completed: 1, sessions: 1, archived: 1 } });
  });
  it('keeps the account link without totals when Stats is disabled or the user row is missing', async () => {
    for (const userId of ['opted-out', 'missing']) {
      actor.userId = userId;
      expect(await (await request()).json()).toEqual({ account_url: 'https://auth.example.org/account', stats: null });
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
  });
});
