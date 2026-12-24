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
    client = postgres(target.href, { onnotice: () => {} });
    await (await import('../src/lib/setup-schema')).ensureDatabaseSchema();
    await client`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,created_at,last_login_at) VALUES
      ('me','https://auth.example.org','first','Member','2024-04-01T10:15:05Z','2026-10-02T07:55Z'),
      ('other','https://auth.example.org','second','Another','2025-01-01T00:00Z',null),
      ('empty','https://auth.example.org','third','Empty','2026-12-01T00:00Z',null)`;
    await client`INSERT INTO identities(user_id,principal,link_method) VALUES ('me','chat:fixture','admin')`;
    await client`INSERT INTO sessions(id,title,owner_user_id,archived,class,principal) VALUES
      ('s1','One','me',true,'trusted',null), ('s2','Two','me',false,'trusted',null),
      ('s3','Three','me',false,'unattributed',null), ('s4','Four','me',false,'group',null),
      ('s5','Five','me',true,'group',null), ('s6','Six','other',false,'trusted','chat:fixture'),
      ('s7','Seven',null,false,'trusted','chat:fixture')`;
    await client`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at) VALUES
      ('m1','s1',1,'user','🙂',now()), ('m2','s2',1,'assistant','ä',now()), ('m3','s2',2,'user','ok',now()),
      ('m4','s4',1,'user','group',now()), ('m6','s6',1,'user','other user',now()), ('m7','s7',1,'user','linked',now())`;
    await client`INSERT INTO compactions(id,session_id,summary) VALUES ('c1','s1','中'), ('c6','s6','foreign')`;
    await client`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,size_bytes,mime_type,filename)
      SELECT id,sid,mid,id,repeat('a',64),repeat('b',64),bytes,'image/jpeg','private.jpg' FROM (VALUES
        ('a1','s1','m1',100), ('a2','s2','m2',4000), ('a3','s2','m2',4000), ('a4','s4','m4',800),
        ('a6','s6','m6',999), ('a7','s7','m7',123), ('mismatch','s2','m6',125)
      ) AS a(id,sid,mid,bytes)`;
    await client`INSERT INTO tasks(id,owner_user_id,title,description,completed) VALUES
      ('t1','me','Task','draft',true), ('t2','me','Second',null,false), ('t3','other','Foreign','third',false),
      ('t4',null,'Imported','private',true)`;
    await client`INSERT INTO projects(id,owner_user_id,display_name,canonical_key,archived) VALUES
      ('p1','me','Project','name:project',true), ('p2','other','Private','name:private',false),
      ('p3',null,'Imported','name:imported',false)`;
    await client`INSERT INTO task_assets(id,owner_user_id,task_id,name,sha256,size_bytes,written_bytes) VALUES
      (gen_random_uuid(),'me','t1','draft.md',repeat('a',64),3,3),
      (gen_random_uuid(),'other','t2','previous-owner.md',repeat('b',64),200,200),
      (gen_random_uuid(),'me','t3','transferred.md',repeat('c',64),500,500)`;
    await client`UPDATE task_assets SET version=2, sha256=repeat('d',64), size_bytes=6, written_bytes=9 WHERE task_id='t1'`;
    await client`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,
      credential_expires_at,revoked,client_type,purpose,scope_session_id)
      SELECT id,owner,device,id,id,'{}'::jsonb,now()+ttl::interval,revoked,client,purpose,scope FROM (VALUES
        ('one','me','desktop','1 day',false,'plugin','upload',null),
        ('again','me','desktop','1 day',false,'helper','upload',null),
        ('expired','me','expired','-1 hour',false,'plugin','upload',null),
        ('revoked','me','revoked','1 day',true,'plugin','upload',null),
        ('foreign','other','other','1 day',false,'plugin','upload',null),
        ('scoped','me','scoped','1 day',false,'plugin','upload','s2'),
        ('manual','me','manual','1 day',false,'manual','upload',null),
        ('resume','me','resume','1 day',false,'plugin','resume',null)
      ) AS i(id,owner,device,ttl,revoked,client,purpose,scope)`;
    get = (await import('../src/app/api/v1/profile/route')).GET;
  }, 30000);
  beforeEach(() => {
    Object.assign(actor, { kind: 'user', userId: 'me', isAdmin: true });
    vi.stubEnv('PCP_OIDC_ISSUER', 'https://auth.example.org/');
    vi.stubEnv('PCP_STATS_ENABLED', 'true');
    vi.stubEnv('PCP_ARTIFACTS_ENABLED', 'true');
  });
  afterAll(async () => { vi.unstubAllEnvs(); await client?.end(); });
  const expected = { account_url: 'https://auth.example.org/account', stats: {
    registered_at: '2024-04-01T10:15:05.000Z', last_login_at: '2026-10-02T07:55:00.000Z',
    sessions: 3, archived: 1, messages: 3, tasks: 2, completed_tasks: 1,
    // The desktop and expired device retain one maintenance project each.
    // Only the desktop has a currently usable registration.
    projects: 3, archived_projects: 1, devices: 1,
    storage_bytes: 8125, storage: { messages: 8, summaries: 3, attachments: 8100, descriptions: 5, task_files: 9 },
  } };

  it.each([false, true])('keeps counts personal and never returns content or titles, admin=%s', async isAdmin => {
    actor.isAdmin = isAdmin;
    for (const recent of [false, true]) {
      const result = await request(recent);
      expect(result.headers.get('cache-control')).toContain('private, no-store');
      expect(await result.json()).toEqual(expected);
    }
  });
  it('keeps account totals when optional Stats and Artifacts UIs are disabled', async () => {
    vi.stubEnv('PCP_STATS_ENABLED', 'false');
    vi.stubEnv('PCP_ARTIFACTS_ENABLED', 'false');
    expect(await (await request(true)).json()).toEqual(expected);
  });
  it('reports logical attachment references and each saved file revision exactly once', async () => {
    const { stats } = await (await request()).json();
    expect(stats.storage_bytes).toBe(100 + 4000 * 2 + 3 + 6 + Buffer.byteLength('🙂äok中draft'));
    expect(stats.storage.task_files).toBe(9);
    expect(stats.storage.attachments).toBe(8100);
  });
  it('shows zero counts and suppresses unsafe provider URLs', async () => {
    actor.userId = 'empty';
    vi.stubEnv('PCP_OIDC_ISSUER', 'https://name:password@example.org');
    expect(await (await request()).json()).toEqual({ account_url: null, stats: {
      registered_at: '2026-12-01T00:00:00.000Z', last_login_at: null, sessions: 0, archived: 0,
      messages: 0, tasks: 0, completed_tasks: 0, projects: 0, archived_projects: 0, devices: 0,
      storage_bytes: 0, storage: { messages: 0, summaries: 0, attachments: 0, descriptions: 0, task_files: 0 },
    } });
  });
  it('rejects an account that disappeared between authentication and the aggregate', async () => {
    actor.userId = 'deleted';
    const response = await request();
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toContain('private, no-store');
    expect(await response.json()).not.toHaveProperty('stats');
  });
  it('does not expose an account or counts to break-glass login', async () => {
    actor.kind = 'break_glass';
    const result = await request(true);
    expect(result.headers.get('cache-control')).toContain('private, no-store');
    expect(await result.json()).toEqual({ account_url: null, stats: null });
  });
});
