import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ruleHash } from '../src/lib/rules/guard.mjs';
import { ruleScope } from '../src/lib/rules/library-scope';
import { changeRules, snapshots } from '../src/lib/rules/library-store';
import { resolveLibrary } from '../src/lib/rules/resolve-library';

const base = process.env.PCP_TEST_DATABASE_URL;
const target = base ? new URL(base) : undefined;
const safe = target && /test/i.test(target.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);
const repository = 'git:example.test/owner/project';
const commit = 'a'.repeat(40);
const foreign = 'git:example.test/other/foreign';
const empty = 'git:example.test/owner/empty';
const mirror = 'Original mirror';
const selection = { projectId: 'project', taskId: null, paths: ['docs/intro.md'] };
function draft(path: string, text: string, origin = 'local', paths: string[] = []) {
  return { repository, path, origin, paths, commit, text, digest: ruleHash(text) };
}
const docs = draft('docs/AGENTS.md', '\uFEFFPrivate notes\r\n第二行\r\n', 'local', ['docs/**']);
const input = { ownerTask: 'root', drafts: [
  docs, draft('AGENTS.md', 'Checkout draft', 'checkout'),
  draft('.github/instructions/copilot.instructions.md', 'Private assistant notes', 'copilot'),
  draft('.github/copilot-instructions.md', 'Private assistant notes', 'copilot'),
] };

describe.skipIf(!safe)('Conditional Rules inactive draft operator (isolated database)', () => {
  const name = 'pcp_test_drafts_' + randomUUID().replaceAll('-', '');
  let sql: ReturnType<typeof postgres>, created = false;
  let db: typeof import('../src/lib/db').db;
  function request(snapshot: unknown, fingerprint?: string, delivery = 'false') {
    const result = spawnSync(process.execPath, ['scripts/import-rule-drafts.mjs',
      ...(fingerprint ? ['--apply', fingerprint] : ['--plan'])], {
      input: JSON.stringify(snapshot), encoding: 'utf8', timeout: 15000,
      env: { ...process.env, PCP_RULES_DELIVERY: delivery },
    });
    expect(result.stdout + result.stderr).not.toMatch(/Private notes|assistant notes|example\.test|AGENTS\.md|Bearer|postgresql:/);
    return result;
  }
  function run(snapshot: unknown, fingerprint?: string) {
    const result = request(snapshot, fingerprint);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(Object.keys(output).sort()).toEqual(['applied','drafts','fingerprint','repositories','revisionsToAdd','unchanged']);
    expect(output.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    return output;
  }
  const preview = () => db.transaction(async tx => {
    const scope = await ruleScope(tx, 'owner', null);
    return resolveLibrary(selection, await snapshots(tx, scope, 'project'), scope.ancestry);
  });
  beforeAll(async () => {
    if (!safe || !base || !target) throw new Error('Requires a disposable test database');
    const admin = postgres(base, { max: 1 });
    try { await admin`CREATE DATABASE ${admin(name)}`; created = true; } finally { await admin.end(); }
    target.pathname = '/' + name;
    for (const [k,v] of Object.entries({ DATABASE_URL: target.href, PCP_RULES_ENABLED: 'true', PCP_RULES_DELIVERY: 'false',
      PCP_OIDC_REQUIRED_GROUP: '', PCP_BREAK_GLASS_ADMIN_LOGIN: '1', PCP_ADMIN_TOKEN: randomBytes(32).toString('hex'),
      PCP_INSTANCE_SECRET: randomBytes(32).toString('hex') })) vi.stubEnv(k, v);
    execFileSync(process.execPath, ['scripts/deploy-init.js'], { env: process.env, stdio: 'pipe', timeout: 20000 });
    sql = postgres(target.href, { onnotice() {} });
    db = (await import('../src/lib/db')).db;
    await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin)
      VALUES ('owner','https://id.test','one','Owner',true),('other','https://id.test','two','Other',true)`;
    await sql`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
      VALUES ('project',${repository},'Original',NULL),('empty',${empty},'Empty','owner'),('foreign',${foreign},'Other','other')`;
    await sql`INSERT INTO tasks(id,title,owner_user_id,parent_id)
      VALUES ('root','Root','owner',NULL),('leaf','Leaf','owner','root'),('sibling','Sibling','owner','root'),
        ('another','Other','other',NULL)`;
    const id = randomUUID();
    await sql`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind,source_key)
      VALUES(${id},'owner','project',${repository},'git','AGENTS.md')`;
    await sql`INSERT INTO rule_bodies(owner_id,digest,body) VALUES('owner',${ruleHash(mirror)},${mirror})`;
    await sql`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,source,rationale)
      VALUES('owner',${id},1,'AGENTS.md','mirror',${ruleHash(mirror)},
        ${sql.json({ repository, path: 'AGENTS.md', commit, parentCommit: commit })},'Fixture mirror')`;
  }, 30000);

  afterEach(async () => {
    await sql`DELETE FROM rule_nodes WHERE kind='addition'`;
    await sql`DELETE FROM rule_bodies WHERE digest<>${ruleHash(mirror)}`;
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql?.end();
    if (!created || !base) return;
    const admin = postgres(base, { max: 1 });
    try { await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`; } finally { await admin.end(); }
  });

  it('plans privately, preserves input bytes and keeps every staged draft outside the live prompt', async () => {
    const before = await preview();
    expect(before.text).toBe(mirror);
    const plan = run(input);
    expect(plan).toMatchObject({ applied: false, repositories: 1, drafts: 4, revisionsToAdd: 4, unchanged: 0 });
    expect(await sql`SELECT 1 FROM rule_nodes`).toHaveLength(1);
    expect(request(input, '0'.repeat(64)).stderr).toContain('STALE_PLAN');
    expect(run(input, plan.fingerprint)).toMatchObject({ applied: true, revisionsToAdd: 4 });
    expect(request(input, plan.fingerprint).stderr).toContain('STALE_PLAN');
    const after = await preview();
    expect(after).toMatchObject({ text: mirror, digest: before.digest, issues: [] });
    const staged = after.rules.filter(r => r.latest.kind === 'addition');
    expect(staged).toHaveLength(4);
    for (const r of staged) {
      expect(r).toMatchObject({ match: 'inactive', active: null, latest: { taskId: null, state: 'draft', revision: 1, source: null } });
      expect(z.string().uuid().safeParse(r.latest.id).success).toBe(true);
    }
    const original = staged.find(r => r.latest.digest === docs.digest)!.latest;
    expect(original).toMatchObject({ text: docs.text, paths: docs.paths });
    expect(original.rationale).toContain(docs.path);
    expect(original.rationale).toContain(commit);
    expect(await sql`SELECT 1 FROM rule_bodies`).toHaveLength(4);
    expect(await sql`SELECT 1 FROM rule_task_projects`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM task_projects`).toHaveLength(0);
    expect(await sql`SELECT owner_user_id,display_name FROM projects WHERE id='project'`)
      .toEqual([{ owner_user_id: null, display_name: 'Original' }]);
  }, 30000);

  it('rejects stale heads, validates revision one and preserves later edits and publications on replay', async () => {
    run(input, run(input).fingerprint);
    const replay = run(input);
    expect(replay).toMatchObject({ unchanged: 4, revisionsToAdd: 0 });
    const id = (await preview()).rules.find(r => r.latest.digest === docs.digest)!.latest.id;
    const common = { projectId: 'project', taskId: null, id, rationale: 'Manual change' };
    await db.transaction(async tx => {
      const scope = await ruleScope(tx, 'owner', null);
      await changeRules(tx, scope, { ...common, action: 'save', revision: 1, title: 'Revised', text: 'Owner content', paths: [] });
      await changeRules(tx, scope, { ...common, action: 'publish', revision: 2 });
    });
    expect(request(input, replay.fingerprint).stderr).toContain('STALE_PLAN');
    const fresh = run(input);
    expect(run(input, fresh.fingerprint)).toMatchObject({ applied: true, unchanged: 4, revisionsToAdd: 0 });
    expect((await preview()).text).toContain('Owner content');
    const changed = { ownerTask: 'root', drafts: [draft(docs.path, 'New private draft')] };
    expect(run(changed, run(changed).fingerprint)).toMatchObject({ revisionsToAdd: 1 });
    expect((await preview()).text).toContain('Owner content');
    expect(await sql`SELECT revision,state FROM rule_revisions WHERE node_id=${id} ORDER BY revision`)
      .toEqual([{ revision: 1, state: 'draft' }, { revision: 2, state: 'draft' }, { revision: 3, state: 'published' }]);
    expect(request({ ...input, drafts: [{ ...docs, paths: [] }] }).stderr).toContain('DRAFT_IDENTITY_CONFLICT');
    await sql`UPDATE rule_revisions SET title='Damaged history' WHERE node_id=${id} AND revision=1`;
    expect(request(input).stderr).toContain('DRAFT_IDENTITY_CONFLICT');
  }, 30000);

  it('blocks unsafe files, disabled accounts and missing, foreign or unmirrored registrations', async () => {
    const attempt = (d: object) => request({ ...input, drafts: [d] }).stderr;
    expect(request(input, undefined, 'true').stderr).toContain('DELIVERY_MUST_BE_DISABLED');
    expect(request(input, undefined, 'owner-sha256:' + ruleHash('owner')).stderr).toContain('DELIVERY_MUST_BE_DISABLED');
    expect(attempt({ ...docs, path: '../AGENTS.md' })).toContain('INVALID_BUNDLE');
    expect(attempt({ ...docs, paths: ['../secret/**'] })).toContain('INVALID_BUNDLE');
    expect(attempt({ ...docs, path: '.github/hidden.instructions.md', origin: 'copilot' })).toContain('UNSUPPORTED_SOURCE');
    expect(attempt({ ...docs, digest: '0'.repeat(64) })).toContain('DIGEST_MISMATCH');
    expect(attempt(draft('AGENTS.md', 'Bearer ' + 'a'.repeat(32)))).toContain('SECRET_DETECTED');
    expect(attempt(draft('AGENTS.md', '\uFEFF#!/bin/sh'))).toContain('EXECUTABLE_CONTENT');
    expect(attempt(draft('AGENTS.md', '界'.repeat(22000)))).toContain('INVALID_TEXT');
    expect(attempt({ ...docs, repository: empty })).toContain('MIRROR_REQUIRED');
    expect(attempt({ ...docs, repository: foreign })).toContain('PROJECT_IDENTITY_CONFLICT');
    expect(request({ ...input, ownerTask: 'another' }).stderr).toContain('MIRROR_REQUIRED');
    expect(request({ ...input, drafts: [docs, docs] }).stderr).toContain('DUPLICATE_DRAFT');
    expect(request({ ...input, drafts: [docs, { ...docs, repository: 'git:example.test/owner/missing' }] }).stderr)
      .toContain('PROJECT_NOT_REGISTERED');
    await sql`UPDATE users SET component_preferences='{"contextrules":false}' WHERE id='owner'`;
    try { expect(request(input).stderr).toContain('OWNER_OR_COMPONENT_UNAVAILABLE'); }
    finally { await sql`UPDATE users SET component_preferences='{}' WHERE id='owner'`; }
    expect(await sql`SELECT 1 FROM projects`).toHaveLength(3);
    expect(await sql`SELECT 1 FROM rule_nodes`).toHaveLength(1);
  }, 30000);

  it('counts project plus inherited task rules while keeping sibling capacities independent', async () => {
    const fill = async (task: string, count: number) => {
      await sql`WITH nodes AS (
        INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind,task_id)
          SELECT gen_random_uuid(),'owner','project',${repository},'addition',${task}
          FROM generate_series(1,${count}::int) RETURNING id
        ) INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,rationale)
          SELECT 'owner',id,1,'Test','draft',${ruleHash(mirror)},'Fixture' FROM nodes`;
    };
    await fill('leaf', 130);
    await fill('sibling', 130);
    await fill('root', 121);
    expect(run(input).revisionsToAdd).toBe(4);
    await fill('root', 1);
    expect(request(input).stderr).toContain('TOO_MANY_RULES');
    expect(await sql`SELECT 1 FROM rule_nodes WHERE task_id IS NULL`).toHaveLength(1);
  }, 30000);

  it('rolls the whole batch back on a corrupt deduplicated body', async () => {
    await sql`INSERT INTO rule_bodies(owner_id,digest,body)
      VALUES('owner',${input.drafts[1].digest},'Mismatched content')`;
    const plan = run(input);
    expect(request(input, plan.fingerprint).stderr).toContain('INTEGRITY_FAILURE');
    expect(await sql`SELECT 1 FROM rule_nodes`).toHaveLength(1);
    expect(await sql`SELECT 1 FROM rule_bodies WHERE digest=${docs.digest}`).toHaveLength(0);
  }, 30000);
});
