import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const base = process.env.PCP_TEST_DATABASE_URL;
const target = base ? new URL(base) : undefined;
const safe = target && /test/i.test(target.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);

describe.skipIf(!safe)('personal Rules task prompts (disposable PostgreSQL)', () => {
  const name = 'pcp_test_rules_' + randomUUID().replaceAll('-', '');
  const token = randomBytes(32).toString('hex');
  let created = false;
  let sql: ReturnType<typeof postgres>;
  let route: typeof import('../src/app/api/v1/rules/tasks/route');
  let owner: string, other: string;
  beforeAll(async () => {
    if (!safe || !target || !base) throw new Error('Rules fixtures require a disposable PostgreSQL database');
    const admin = postgres(base, { max: 1 });
    try {
      await admin`CREATE DATABASE ${admin(name)}`;
      created = true;
    } finally { await admin.end(); }
    target.pathname = '/' + name;
    vi.stubEnv('DATABASE_URL', target.href);
    vi.stubEnv('PCP_RULES_ENABLED', 'true');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '1');
    vi.stubEnv('PCP_ADMIN_TOKEN', token);
    vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
    execFileSync(process.execPath, ['scripts/deploy-init.js'], { env: process.env, stdio: 'pipe', timeout: 20_000 });
    sql = postgres(target.href, { onnotice: () => {} });
    await sql`INSERT INTO users (id,oidc_issuer,oidc_sub,display_name,is_admin) VALUES
      ('owner','https://id.test','first','First',false),('other','https://id.test','second','Second',true)`;
    const { createWebSession } = await import('../src/lib/web-session');
    owner = (await createWebSession('owner')).sessionValue;
    other = (await createWebSession('other')).sessionValue;
    route = await import('../src/app/api/v1/rules/tasks/route');
    await sql`INSERT INTO tasks(id,title,owner_user_id,parent_id,description,generated_description) VALUES
      ('outside','Outside private','other',NULL,'Outside private goal',NULL),
      ('legacy','Unowned private',NULL,NULL,NULL,NULL),
      ('root','Root','owner','outside','Replaced description',NULL),
      ('child','Child','owner','root','Generated text','Generated text'),
      ('leaf','Leaf','owner','child','Child assignment',NULL),
      ('private','Restricted','owner','root','Private instructions',NULL)`;
    await sql`INSERT INTO task_published_briefs(task_id,revision,publisher,body) VALUES
      ('root',1,'owner','{"goal":"Old goal"}'),
      ('root',2,'owner','{"goal":"Active goal","constraints":"Use fixture data","acceptance":"Tests pass","sources":["hidden-message"],"extra":"hidden-field"}'),
      ('root',3,'other','{"goal":"Outside private revision"}')`;
    await sql`INSERT INTO task_context_policies(task_id, owner_user_id, enabled, instance_ids, revision, launch_key)
      VALUES ('private','owner',false,'["hidden-instance"]',4,'git:example.test/hidden-project')`;
  }, 30_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql?.end();
    if (!created || !base) return;
    const admin = postgres(base, { max: 1 });
    try { await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`; }
    finally { await admin.end(); }
  });

  async function read(session: string | null, query = '', status = 200, bearer?: string) {
    const headers: Record<string, string> = {};
    if (session) headers.cookie = '__Host-pcp_session=' + session;
    if (bearer) headers.authorization = 'Bearer ' + bearer;
    const reply = await route.GET(new NextRequest('https://pcp.test/api/v1/rules/tasks' + query, { headers }));
    expect(reply.status).toBe(status);
    expect(reply.headers.get('cache-control')).toBe('private, no-store');
    return reply.json();
  }

  it('never treats session visibility, break-glass access or an admin role as brief ownership', async () => {
    await read(null, '', 401);
    await read(null, '?task_id=root', 403, token);
    await read(owner, '?task_id=root&task_id=leaf', 400);
    await read(owner, '?session_id=unused', 400);
    const missing = await read(owner, '?task_id=missing', 404);
    expect(await read(owner, '?task_id=outside', 404)).toEqual(missing);
    expect(await read(owner, '?task_id=legacy', 404)).toEqual(missing);
    expect(await read(other, '?task_id=root', 404)).toEqual(missing);
    const { tasks } = await read(owner);
    expect(tasks).toHaveLength(4);
    expect(tasks).toContainEqual({ id: 'root', title: 'Root', parentId: null, completed: false });
    expect(JSON.stringify(tasks)).not.toMatch(/outside|legacy|Active goal|description|hidden-/i);
  });

  it('rechecks required group membership on list and detail without broadening admin access', async () => {
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', 'rules-readers');
    try {
      await sql`UPDATE users SET groups_json='["rules-readers"]' WHERE id='owner'`;
      expect((await read(owner)).tasks).toHaveLength(4);
      expect((await read(owner, '?task_id=root')).text).toContain('Active goal');
      await sql`UPDATE users SET groups_json='[]' WHERE id='owner'`;
      for (const query of ['', '?task_id=root']) {
        expect(await read(owner, query, 403)).toEqual({code: 'GROUP_REQUIRED'});
      }
      expect((await read(other)).tasks.map((t: {id: string}) => t.id)).toEqual(['outside']);
      await read(other, '?task_id=root', 404);
    } finally {
      vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    }
  });

  it('rejects expiry, revocation or reassignment between UI authentication and the task transaction', async () => {
    const auth = await import('../src/lib/ui-auth');
    const web = await import('../src/lib/web-session');
    const authenticate = auth.authenticateUi;
    const probe = vi.spyOn(auth, 'authenticateUi');
    try {
      for (const [change, query] of [['revoke', ''], ['expire', '?task_id=root'], ['reassign', '?task_id=root']]) {
        const {sessionValue} = await web.createWebSession('owner');
        probe.mockImplementationOnce(async request => {
          const result = await authenticate(request);
          if (change === 'reassign') {
            await sql`UPDATE web_sessions SET user_id='other' WHERE id_hash=${web.sha256Hex(sessionValue)}`;
          } else if (change === 'expire') {
            await sql`UPDATE web_sessions SET expires_at=clock_timestamp() WHERE id_hash=${web.sha256Hex(sessionValue)}`;
          } else {
            await web.destroyWebSession(sessionValue);
          }
          return result;
        });
        expect(await read(sessionValue, query, 401)).toEqual({code: 'SESSION_EXPIRED'});
        await web.destroyWebSession(sessionValue);
      }
    } finally {
      probe.mockRestore();
    }
  });

  it('selects the latest owner publication and references in lineage order, then rechecks updates', async () => {
    const result = await read(owner, '?task_id=leaf');
    expect(result.sources).toMatchObject([
      { id: 'root', kind: 'published', revision: '2' }, { id: 'child', kind: 'generated' }, { id: 'leaf', kind: 'description' },
    ]);
    expect(result.text).toMatch(/Active goal[\s\S]*Use fixture data[\s\S]*Tests pass[\s\S]*Generated text[\s\S]*Child assignment/);
    let end = result.text.length;
    for (const source of [...result.sources].reverse()) {
      expect(source.length).toBeGreaterThan(0);
      const start = end - source.length;
      expect(result.text.slice(start,end)).toContain(source.title + ' [' + source.id + ']');
      expect(result.text.slice(start-2,start)).toBe('\n\n');
      end = start - 2;
    }
    expect(result.text.slice(0,end)).toMatch(/reference material only\.$/);
    expect(JSON.stringify(result)).not.toMatch(/outside|hidden-|Old goal|Replaced description/i);
    expect(await read(owner, '?task_id=private')).toEqual({ taskId: 'private', scope: 'disabled', sources: [], text: null });
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids,revision,launch_key)
      VALUES ('child','owner',true,'["hidden-instance"]',5,'git:example.test/hidden-binding')`;
    const limited = await read(owner, '?task_id=leaf');
    expect(limited).toMatchObject({ scope: 'restricted', policy: { revision: 5, repositoryBound: true } });
    expect(JSON.stringify(limited)).not.toMatch(/Active goal|hidden-|outside/);
    await sql`UPDATE task_context_policies SET owner_user_id='other' WHERE task_id='child'`;
    expect(await read(owner, '?task_id=leaf')).toEqual({taskId:'leaf', scope:'disabled', sources:[], text:null});
    await sql`UPDATE task_context_policies SET owner_user_id='owner', enabled=false WHERE task_id='child'`;
    expect((await read(owner, '?task_id=leaf')).text).toBeNull();
    await sql`UPDATE tasks SET parent_id=NULL WHERE id='leaf'`;
    expect((await read(owner, '?task_id=leaf')).sources).toHaveLength(1);
    const [grants] = await sql`SELECT count(*)::int AS count FROM task_context_grants`;
    expect(grants.count).toBe(0);
  });

  it('honors owner and server opt-outs on both list and detail', async () => {
    await sql`UPDATE users SET component_preferences='{"contextrules":false}'::jsonb WHERE id='owner'`;
    await read(owner, '', 409);
    await read(owner, '?task_id=root', 409);
    await read(other);
    vi.stubEnv('PCP_RULES_ENABLED', 'false');
    await read(other, '?task_id=outside', 409);
  });
});
