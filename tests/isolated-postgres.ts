import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, describe, vi } from 'vitest';

export type TestSql = ReturnType<typeof postgres>;

function testServer() {
  const value = process.env.PCP_TEST_DATABASE_URL;
  if (!value) return;
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !/test/i.test(url.pathname)) return;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      !/^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(url.hostname)) return;
  // Connection options must not redirect the client away from the checked host or database.
  if ([...url.searchParams.keys()].some(key => /^(host|hostaddr|database|dbname|path)$/i.test(key))) return;
  return url.href;
}

/** One fixture per suite. The base connection only creates and removes its
 * own random database. Application modules load after DATABASE_URL is set. */
export function isolatedPostgres(suite: string) {
  if (!/^[a-z_]{1,20}$/.test(suite)) throw Error('Invalid database fixture name');
  const base = testServer();
  const name = 'pcp_test_' + suite + '_' + randomUUID().replaceAll('-', '');
  const target = base ? new URL(base) : undefined;
  if (target) target.pathname = '/' + name;
  let created = false;
  let client: TestSql | undefined;

  function assertIsolated() {
    if (!created || !target || target.pathname !== '/' + name || process.env.DATABASE_URL !== target.href)
      throw Error('Missing isolated PostgreSQL test database');
    return target.href;
  }

  async function create(env: Record<string, string | undefined> = {}) {
    if (!base || !target || created) throw Error('A fresh disposable PostgreSQL test database is required');
    const admin = postgres(base, {max: 1});
    try {
      await admin`CREATE DATABASE ${admin(name)}`;
      created = true;
    } finally { await admin.end(); }
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    vi.stubEnv('DATABASE_URL', target.href);
  }

  function connect(max?: number) {
    const url = assertIsolated();
    return client ??= postgres(url, {onnotice() {}, ...(max === undefined ? {} : {max})});
  }

  // Load the app client after DATABASE_URL is set. Suites choose when to initialize the schema.
  async function loadAppDatabase() {
    assertIsolated();
    const { db } = await import('../src/lib/db');
    const { sql } = await import('drizzle-orm');
    const { ensureDatabaseSchema } = await import('../src/lib/setup-schema');
    return { db, sql, ensureDatabaseSchema };
  }

  async function setup(env: Record<string, string | undefined> = {},
    { schema = 'runtime', max }: { schema?: 'runtime' | 'deploy' | 'empty'; max?: number } = {}) {
    await create(env);
    const sql = connect(max);
    if (schema === 'deploy') deploy();
    if (schema === 'runtime') await (await import('../src/lib/setup-schema')).ensureDatabaseSchema();
    return sql;
  }

  // Allow upgrade tests to replay deployment without changing the app's admin token.
  function deploy(adminToken = 'x'.repeat(40)) {
    assertIsolated();
    execFileSync(process.execPath, ['scripts/deploy-init.js'], {
      env: {...process.env, PCP_ADMIN_TOKEN: adminToken}, stdio: 'pipe', timeout: 20_000,
    });
  }

  async function migrate(env: Record<string, string> = {}) {
    await create({
      PCP_OIDC_REQUIRED_GROUP: '', PCP_ADMIN_TOKEN: randomBytes(32).toString('hex'),
      PCP_INSTANCE_SECRET: randomBytes(32).toString('hex'), ...env,
    });
    deploy(process.env.PCP_ADMIN_TOKEN);
    return connect();
  }

  async function close() {
    vi.unstubAllEnvs();
    try { await client?.end(); }
    finally {
      if (created && base) {
        const admin = postgres(base, {max: 1});
        try {
          await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`;
          created = false;
        } finally { await admin.end(); }
      }
    }
  }

  return {enabled: !!base, create, connect, loadAppDatabase, setup, deploy, migrate, assertIsolated, close};
}

export function postgresSuite(id: string, name: string, register: (fixture: ReturnType<typeof isolatedPostgres>) => void) {
  const fixture = isolatedPostgres(id);
  describe.skipIf(!fixture.enabled)(name, () => {
    afterAll(fixture.close);
    register(fixture);
  });
}

export function seedMemberAndAdmin(sql: TestSql, memberId: string, adminId: string) {
  return sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin) VALUES
    (${memberId},'https://id.test','one','One',false),(${adminId},'https://id.test','two','Two',true)`;
}

export const fixtureHash = (value: string) => createHash('sha256').update(value).digest('hex');
export const pluginCredential = (id: string) => 'pcpi_' + fixtureHash(id);
export const writerIdentity = () => ({native_id: randomUUID(), run_id: randomUUID()});

export function seedSyncPlugin(sql: TestSql, id: string, owner: string, device: string, label: string,
  token = pluginCredential(id), manualSession: string | null = null) {
  const config = sql.json({schema_version: 1, sync_enabled: true, poll_seconds: 30});
  return sql`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at,client_type,scope_session_id)
    VALUES (${id},${owner},${device},${label},${fixtureHash(token)},${config},now()+interval '1 day',
      ${manualSession === null ? 'plugin' : 'manual'},${manualSession})`;
}

export function seedProject(sql: TestSql, id: string, canonicalKey: string, displayName: string, owner: string | null) {
  return sql`INSERT INTO projects(id,canonical_key,display_name,owner_user_id) VALUES (${id},${canonicalKey},${displayName},${owner})`;
}

export function seedAdditionNode(sql: TestSql, id: string, owner: string, project: string | null, repository: string) {
  return sql`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind) VALUES (${id},${owner},${project},${repository},'addition')`;
}

export function seedTask(sql: TestSql, id: string, title: string, owner: string) {
  return sql`INSERT INTO tasks(id,title,owner_user_id) VALUES (${id},${title},${owner})`;
}

export function seedMessage(sql: TestSql, id: string, session: string, ordinal: number, role: string, content: string) {
  return sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
    VALUES (${id},${session},${ordinal},${role},${content},now())`;
}

export function seedContextPolicy(sql: TestSql, task: string, owner: string, enabled: boolean, instances: string[]) {
  return sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
    VALUES (${task},${owner},${enabled},${sql.json(instances)})`;
}
