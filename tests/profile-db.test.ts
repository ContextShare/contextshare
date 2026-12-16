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
    vi.stubEnv('PCP_OIDC_REDIRECT_URI', 'https://pcp.test/auth/callback');
    for (const key of ['CLIENT_ID', 'CLIENT_SECRET', 'REQUIRED_GROUP', 'ADMIN_GROUP']) vi.stubEnv('PCP_OIDC_' + key, 'fixture');
    client = postgres(target.href);
    // No tasks, telemetry or component preference tables. Account counts
    // must work even when optional components are unavailable.
    await client`CREATE TABLE identities(user_id text, principal text)`;
    await client`INSERT INTO identities VALUES ('me','chat:fixture')`;
    await client`CREATE TABLE sessions(owner_user_id text, archived boolean, class text, principal text)`;
    await client`INSERT INTO sessions VALUES
      ('me',true,'trusted',null), ('me',false,'trusted',null), ('me',false,'unattributed',null),
      ('me',false,'group',null), ('me',true,'group',null),
      ('other',false,'trusted','chat:fixture'), (null,false,'trusted','chat:fixture')`;
    get = (await import('../src/app/api/v1/profile/route')).GET;
  });
  beforeEach(() => {
    Object.assign(actor, { kind: 'user', userId: 'me', isAdmin: true });
    vi.stubEnv('PCP_OIDC_ISSUER', 'https://auth.example.org/');
    vi.stubEnv('PCP_STATS_ENABLED', 'true');
  });
  afterAll(async () => { vi.unstubAllEnvs(); await client?.end(); });
  const expected = { account_url: 'https://auth.example.org/account', stats: { sessions: 3, archived: 1 } };

  it.each([false, true])('keeps counts personal and never returns tasks or titles, admin=%s', async isAdmin => {
    actor.isAdmin = isAdmin;
    for (const recent of [false, true]) {
      const result = await request(recent);
      expect(result.headers.get('cache-control')).toContain('private, no-store');
      expect(await result.json()).toEqual(expected);
    }
  });
  it('keeps account controls and counts when Stats is disabled', async () => {
    vi.stubEnv('PCP_STATS_ENABLED', 'false');
    expect(await (await request(true)).json()).toEqual(expected);
  });
  it('shows zero counts and suppresses unsafe provider URLs', async () => {
    actor.userId = 'empty';
    vi.stubEnv('PCP_OIDC_ISSUER', 'https://name:password@example.org');
    expect(await (await request()).json()).toEqual({ account_url: null, stats: { sessions: 0, archived: 0 } });
  });
  it('does not expose an account or counts to break-glass login', async () => {
    actor.kind = 'break_glass';
    const result = await request(true);
    expect(result.headers.get('cache-control')).toContain('private, no-store');
    expect(await result.json()).toEqual({ account_url: null, stats: null });
  });
});
