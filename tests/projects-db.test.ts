/// <reference types="vite/client" />
/**
 * Projects, workspaces, the sync conflict policy, merge tasks and their
 * authorization against real PostgreSQL, starting from a v0.2.1 database.
 *
 * Uses a fresh database on the disposable PostgreSQL test server (requires CREATEDB).
 */
import { it, expect, beforeAll, vi } from 'vitest';
import { expectConcurrentStatuses, browserFor, expectStatus, request, routeCaller, loginPair, type Browser, type Routes } from './route-request';
import { postgresSuite, seedMessage, type TestSql } from './isolated-postgres';
import { createRequire } from 'module';
import { standalone } from '../src/lib/component-mode';

const suggestionRoutes = import.meta.glob('../src/app/api/v1/search/suggestions/route.ts');
const categoryCounts = standalone ? {messaging:0} : {approvals:0,rules:0,stats:0,messaging:0,artifacts:0};

postgresSuite('projects', 'projects, workspaces and sync conflicts (database, upgrade from 0.2.1)', fixture => {
  let call: ReturnType<typeof routeCaller>;
  let raw: TestSql;
  const tokens: Record<string, string> = {};
  let adminBrowser: Browser, aliceBrowser: Browser;
  const before: Record<string, number> = {};
  const rowCount = async (table: string) => Number((await raw`SELECT count(*)::int AS n FROM ${raw(table)}`)[0].n);

  async function mintScoped(id: string, scope: string, permissions: Record<string, boolean>, folderId: string | null = null) {
    const { generateToken, generateSalt, hashToken } = await import('../src/lib/auth');
    const token = generateToken();
    const salt = generateSalt();
    await raw`INSERT INTO scoped_tokens (id, token_hash, salt, token_prefix, name, scope, folder_id, permissions_json)
      VALUES (${id}, ${await hashToken(token, salt)}, ${salt}, ${token.substring(0, 16)}, ${id}, ${scope}, ${folderId}, ${raw.json(permissions)})`;
    return token;
  }

  beforeAll(async () => {
    raw = await fixture.setup({PCP_SEARCH_URL: 'http://search.test', PCP_BREAK_GLASS_ADMIN_LOGIN: undefined}, {schema: 'empty', max: 2});

    // A v0.2.1 database: the schema before migration 013, with imported data.
    const { SCHEMA_STATEMENTS, PROJECT_SCHEMA_STATEMENTS } = await import('../src/lib/setup-schema');
    for (const statement of SCHEMA_STATEMENTS.slice(0, SCHEMA_STATEMENTS.indexOf(PROJECT_SCHEMA_STATEMENTS[0]))) await raw.unsafe(statement);
    await raw`INSERT INTO users (id, oidc_issuer, oidc_sub, display_name, is_admin) VALUES
      ('usr_alice', 'https://idp.test', 'alice', 'alice', false), ('usr_admin', 'https://idp.test', 'admin', 'admin', true)`;
    await raw`INSERT INTO topics (id, title) VALUES ('top_a', 'A folder')`;
    await raw`INSERT INTO sessions (id, title, external_key, owner_user_id, class, last_message_at) VALUES
      ('ses_win_codex', 'opencode:win-384de1b4:circtime [codex] deploy page', 'win-384de1b4:codex:019f', NULL, 'unattributed', now()),
      ('ses_win_dsh', 'opencode:win-384de1b4:circtime [dsh] fix config', 'win-384de1b4:dsh:abc', NULL, 'unattributed', now()),
      ('ses_alice', 'alice owns this', 'linux-1048b0a6:claude:xyz', 'usr_alice', 'trusted', now())`;
    await raw`INSERT INTO messages (id, session_id, ordinal, role, content, observed_at) VALUES
      ('msg_1', 'ses_win_codex', 1, 'user', 'deploy via actions', now()),
      ('msg_2', 'ses_win_codex', 2, 'assistant', 'done', now()),
      ('msg_3', 'ses_alice', 1, 'user', 'alice task', now())`;
    for (const table of ['sessions', 'messages', 'topics', 'users']) before[table] = await rowCount(table);
    tokens.legacy = await mintScoped('stk_legacy', 'global', { read_all: true, mint_tokens: true, create_sessions: true, create_folders: false, delete_folders: false, delete_sessions: false, rename_sessions: false });

    // Upgrade with the deploy-time initializer, twice (idempotent), then the runtime path.
    for (let i = 0; i < 2; i++) fixture.deploy();
    const { ensureDatabaseSchema } = await import('../src/lib/setup-schema');
    await ensureDatabaseSchema();

    tokens.manager = await mintScoped('stk_manager', 'global', { read_all: true, manage_projects: true });
    tokens.reader = await mintScoped('stk_reader', 'global', { read_all: true, manage_projects: false, create_sessions: false });
    tokens.folder = await mintScoped('stk_folder', 'folder', { read_all: true, manage_projects: true }, 'top_a');
    [adminBrowser, aliceBrowser] = await loginPair(browserFor, 'usr_admin', 'usr_alice');

    expect(Object.keys(suggestionRoutes)).toHaveLength(standalone ? 0 : 1);
    call = routeCaller({
      search: await import('../src/app/api/v1/search/route'),
      suggest: standalone ? undefined : await Object.values(suggestionRoutes)[0](),
      board: await import('../src/app/api/v1/tasks/route'),
      task: await import('../src/app/api/v1/tasks/[id]/route'),
      link: await import('../src/app/api/v1/tasks/[id]/sessions/route'),
      scopedTokens: await import('../src/app/api/v1/tokens/route'),
      mProjects: await import('../src/app/api/v1/manager/projects/route'),
      mResolve: await import('../src/app/api/v1/manager/projects/resolve/route'),
      mWorkspaces: await import('../src/app/api/v1/manager/projects/[id]/workspaces/route'),
      presence: await import('../src/app/api/v1/presence/route'),
      beat: await import('../src/app/api/v1/manager/sessions/by-key/[key]/presence/route'),
      mContext: await import('../src/app/api/v1/manager/sessions/by-key/[key]/context/route'),
      mMerge: await import('../src/app/api/v1/manager/sessions/by-key/[key]/merge-messages/route'),
      mTasks: await import('../src/app/api/v1/manager/merge-tasks/route'),
      mComplete: await import('../src/app/api/v1/manager/merge-tasks/[id]/complete/route'),
      projects: await import('../src/app/api/v1/projects/route'),
      project: await import('../src/app/api/v1/projects/[id]/route'),
      workspaces: await import('../src/app/api/v1/projects/[id]/workspaces/route'),
      sessionContext: await import('../src/app/api/v1/sessions/[id]/context/route'),
      conflicts: await import('../src/app/api/v1/conflicts/route'),
      conflict: await import('../src/app/api/v1/conflicts/[id]/route'),
      mergeRequest: await import('../src/app/api/v1/conflicts/[id]/merge-request/route'),
      byKey: await import('../src/app/api/v1/manager/sessions/by-key/[key]/route'),
      managerToken: await import('../src/app/api/v1/manager/sessions/[id]/tokens/route'),
      managerLinks: await import('../src/app/api/v1/manager/sessions/[id]/links/route'),
      browserLinks: await import('../src/app/api/v1/sessions/[id]/links/route'),
    } as unknown as Routes);
  });

  it('upgrades a 0.2.1 database without losing or changing data, and records 013 once', async () => {
    for (const [table, n] of Object.entries(before)) {
      expect(await rowCount(table), table).toBe(n);
    }
    const [s] = await raw`SELECT project_id, context_title, sync_clock_json, title FROM sessions WHERE id = 'ses_win_codex'`;
    expect(s).toMatchObject({ project_id: null, context_title: null, sync_clock_json: {}, title: 'opencode:win-384de1b4:circtime [codex] deploy page' });
    const [m] = await raw`SELECT content, external_message_id FROM messages WHERE id = 'msg_1'`;
    expect(m).toEqual({ content: 'deploy via actions', external_message_id: null });
    const versions = await raw`SELECT version FROM schema_migrations WHERE version = '013_projects'`;
    expect(versions.length).toBe(1);
    // The pre-0.2.2 import token keeps working for what it could do before.
    expect((await call('byKey', 'GET', { bearer: tokens.legacy }, { key: encodeURIComponent('win-384de1b4:codex:019f') })).body).toMatchObject({ found: true, message_count: 2 });
  });

  it('checks manager permissions before input and keeps folder misses distinct for reads and receipts', async () => {
    const external_key = 'win-384de1b4:codex:019f';
    const params = { key: encodeURIComponent(external_key) };
    const body = { provider: 'codex', state: 'synced', cursor: 2 };
    expect(await call('byKey', 'GET', { bearer: tokens.folder }, params)).toEqual({
      status: 200, body: { found: false, external_key },
    });
    expect(await call('byKey', 'POST', { bearer: tokens.folder, body }, params)).toMatchObject({
      status: 404, body: { code: 'NOT_FOUND' },
    });
    expect(await call('byKey', 'POST', { bearer: tokens.reader, body: {} }, { key: '%' })).toMatchObject({
      status: 403, body: { code: 'FORBIDDEN', error: expect.stringContaining('create_sessions') },
    });
    for (const key of ['%', '%20', 'prefix%00suffix']) {
      expect(await call('byKey', 'GET', { bearer: tokens.reader }, { key })).toMatchObject({
        status: 400, body: { code: 'VALIDATION_ERROR', error: expect.stringContaining('external key validation') },
      });
    }
    await expectStatus(call('mTasks', 'GET', { bearer: tokens.reader }), 403);
  });

  it('shares undirected links without exposing an inaccessible endpoint or deleting through another path', async () => {
    const a = { id: 'ses_alice' }, b = { id: 'ses_win_codex' }, other = { id: 'ses_win_dsh' };
    const admin = { browser: adminBrowser }, alice = { browser: aliceBrowser };
    const manager = { bearer: tokens.legacy }, folder = { bearer: tokens.folder };
    const link = { to_session_id: b.id, label: 'Original' };
    await expectStatus(call('browserLinks', 'DELETE', { ...admin, body: null }, a), 400);
    await expectStatus(call('managerLinks', 'POST', { ...manager, body: { to_session_id: a.id } }, a), 400);
    const create = await call('browserLinks', 'POST', { ...admin, body: link }, a);
    expect(create).toMatchObject({ status: 200, body: { success: true, label: link.label, duplicate: false } });
    const body = { link_id: create.body.id };
    const reverse = await call('managerLinks', 'POST', { ...manager, body: { to_session_id: a.id } }, b);
    expect(reverse.body).toEqual({ ...create.body, duplicate: true });
    expect((await call('browserLinks', 'GET', alice, a)).body.links).toEqual([]);
    await expectStatus(call('browserLinks', 'POST', { ...alice, body: link }, a), 403);
    await call('browserLinks', 'DELETE', { ...alice, body }, a);
    await call('managerLinks', 'DELETE', { ...manager, body }, other);
    await call('managerLinks', 'DELETE', { ...folder, body }, b);
    expect((await call('managerLinks', 'GET', manager, b)).body.links)
      .toMatchObject([{ id: body.link_id, other_session_id: a.id, other_title: 'alice owns this' }]);
    expect((await call('browserLinks', 'GET', admin, a)).body.links)
      .toMatchObject([{ id: body.link_id, other_session_id: b.id }]);
    expect((await call('managerLinks', 'DELETE', { ...manager, body }, a)).body.deleted).toBe(true);
    expect((await call('browserLinks', 'GET', admin, b)).body.links).toEqual([]);
  });

  it('mints a short-lived transcript token for cross-device resume', async () => {
    const result = await expectStatus(call('managerToken', 'POST',
      { bearer: tokens.legacy, body: { purpose: 'resume' } }, { id: 'ses_win_codex' }), 200);
    expect(result.body).toMatchObject({ purpose: 'resume', session_id: 'ses_win_codex', transcript_url: expect.stringContaining('/r/ses_win_codex/transcript') });
    expect(result.body.expires_at).toBeTruthy();
    const [row] = await raw`SELECT expires_at, can_rename_session FROM session_tokens WHERE id = ${result.body.token_id}`;
    expect(row.can_rename_session).toBe(false);
    const { verifySessionToken } = await import('../src/lib/middleware');
    const req = request('/read', { bearer: result.body.access_token });
    expect(await verifySessionToken(req, 'ses_win_codex')).toMatchObject({status:403});
    expect(await verifySessionToken(req, 'ses_alice','transcript')).toMatchObject({status:403});
    const { GET: transcript } = await import('../src/app/r/[sessionId]/transcript/route');
    const response = await expectStatus(transcript(req,{params:{sessionId:'ses_win_codex'}}), 200);
    expect(await response.text()).toContain('deploy via actions');
    expect(new Date(row.expires_at).getTime()).toBeGreaterThan(Date.now());
  });

  it('fences replaced workers, enforces visibility, expires missed beats and neutralizes a clean stop', async () => {
    const key = 'win-384de1b4:codex:019f';
    const run = '12345678-1234-4234-8234-123456789012';
    const second = '12345678-1234-4234-8234-123456789013';
    const beat = (bearer: string, start: boolean, state: string, id = run) => call('beat','POST',
      {bearer,body:{reporter:'codex',run:id,start,state}},{key});
    // This route returns 204 without a response body on success.
    await expectStatus(beat(tokens.reader,true,'synced'), 403);
    await expectStatus(beat(tokens.legacy,true,'synced'), 204);
    expect((await call('presence','GET',{browser:adminBrowser})).body.sessions.ses_win_codex).toBe('live');
    expect((await call('presence','GET',{browser:aliceBrowser})).body).toEqual({sessions:{},connection:{},sync:{},tasks:{},sessionSeenAt:{},taskSeenAt:{},asOf:expect.any(Number),cutoffSeconds:30,refreshSeconds:5,leases:[]});
    await raw`UPDATE session_presence SET seen_at=now()-interval '31 seconds' WHERE session_id='ses_win_codex'`;
    expect((await call('presence','GET',{browser:adminBrowser})).body.sessions.ses_win_codex).toBe('problem');
    await expectStatus(beat(tokens.legacy,true,'unsynced',second), 204);
    await expectStatus(beat(tokens.legacy,false,'closed'), 409);
    await expectStatus(beat(tokens.legacy,false,'synced',second), 204);
    await expectStatus(beat(tokens.legacy,false,'closed',second), 204);
    await expectStatus(beat(tokens.legacy,false,'synced',second), 409);
    expect((await call('presence','GET',{browser:adminBrowser})).body.sessions.ses_win_codex).toBeUndefined();
  });

  it('operator `sessions export` reads identities in a read-only transaction, without content', async () => {
    const cli = createRequire(import.meta.url)('../scripts/pcp-operator.js');
    const exported = await cli.exportSessions(raw);
    expect(exported.has_projects).toBe(true);
    // Latest applied migration (schema_migrations versions sort lexically).
    expect(exported.schema_version).toBe((await raw`SELECT max(version) AS version FROM schema_migrations`)[0].version);
    expect(await raw`SELECT version FROM schema_migrations WHERE version = '030_notifications'`).toHaveLength(1);
    expect(exported.sessions.find((x: { id: string }) => x.id === 'ses_win_codex')).toEqual({ id: 'ses_win_codex', external_key: 'win-384de1b4:codex:019f', title: 'opencode:win-384de1b4:circtime [codex] deploy page', project_id: null, archived: false });
    expect(JSON.stringify(exported)).not.toContain('deploy via actions');
    // The transaction really is read-only.
    await expect(raw.begin('read only', (tx) => tx`UPDATE sessions SET title = 'x' WHERE id = 'ses_win_codex'`)).rejects.toThrow(/read-only/);
  });

  it('gates project APIs on a global scoped token; writes need manage_projects; nothing else is accepted', async () => {
    const body = { git_remotes: ['git@github.com:Trance-0/circtime.git'] };
    await expectStatus(call('mProjects', 'POST', { body }), 401);
    await expectStatus(call('mProjects', 'POST', { bearer: 'f'.repeat(64), body }), 401);
    for (const scope of ['legacy', 'reader', 'folder']) {
      await expectStatus(call('mProjects', 'POST', { bearer: tokens[scope], body }), 403, scope);
    }
    // A web admin session is not an agent credential.
    await expectStatus(call('mProjects', 'POST', { browser: adminBrowser, body }), 401);
    // Reads are fine with read_all.
    await expectStatus(call('mProjects', 'GET', { bearer: tokens.reader }), 200);
    // The web UI never accepts a scoped token.
    await expectStatus(call('projects', 'GET', { bearer: tokens.manager }), 401);
  });

  let projectId = '';
  const createProject = (body: object) => call('mProjects', 'POST', {bearer: tokens.manager, body});
  const registerWorkspace = (body: object, id = projectId) => call('mWorkspaces', 'POST', {bearer: tokens.manager, body}, {id});
  const resolveProject = (query = '') => call('mResolve', 'GET', {bearer: tokens.reader, query});

  it('retains the UI project permission when creating, verifying and revoking a scoped token', async () => {
    const created = await expectStatus(call('scopedTokens', 'POST', { browser: adminBrowser, body: {
      name: 'UI session sync', scope: 'global', expires_in: '1h',
      permissions: { read_all: true, create_sessions: true, mint_tokens: true, manage_projects: true },
    } }), 200);
    expect(created.body.permissions.manage_projects).toBe(true);
    const token = created.body.access_token;
    const [stored] = await raw`SELECT token_hash, salt, permissions_json FROM scoped_tokens WHERE id = ${created.body.id}`;
    const { verifyToken } = await import('../src/lib/auth');
    expect(stored.token_hash).not.toBe(token);
    expect(await verifyToken(token, stored.token_hash, stored.salt)).toBe(true);
    expect(stored.permissions_json.manage_projects).toBe(true);
    await expectStatus(call('mProjects', 'POST', { bearer: token, body: {
      canonical_key: 'name:ui-token-regression', display_name: 'UI token regression',
    } }), 201);
    await expectStatus(call('scopedTokens', 'PATCH', { browser: adminBrowser, body: {
      token_id: created.body.id, revoke: true,
    } }), 200);
    await expectStatus(call('mProjects', 'GET', { bearer: token }), 401);
  });

  it('creates one project per canonical identity, idempotently, and merges remotes and aliases', async () => {
    const created = await expectStatus(createProject({
      git_remotes: ['git@github.com:Trance-0/circtime.git'], display_name: 'circtime', aliases: ['name:circtime'],
      workspace: { device_id: 'win-384de1b4', device_kind: 'windows', directory: 'D:\\Documents\\Github\\circtime\\', default_branch: 'main', seen_at: '2026-10-01T10:00:00Z' },
    }), 201);
    projectId = created.body.project.id;
    expect(created.body.project).toMatchObject({ canonical_key: 'git:github.com/trance-0/circtime', git_remotes: ['github.com/Trance-0/circtime'] });
    expect(created.body.workspace).toMatchObject({ directory: 'D:/Documents/Github/circtime', created: true });

    // Same repo seen from Linux through the https form: same project, no duplicate.
    const again = await expectStatus(createProject({ git_remotes: ['https://github.com/Trance-0/circtime'], display_name: 'circtime' }), 200);
    expect(again.body).toMatchObject({ created: false, remotes_added: [], aliases_added: [] });
    expect(again.body.project.id).toBe(projectId);

    // A name-only identity resolves through the explicit alias.
    const byAlias = await createProject({ canonical_key: 'name:circtime' });
    expect(byAlias.body.project.id).toBe(projectId);

    // A second remote (a mirror) is added, never replacing the first.
    const mirror = await createProject({ canonical_key: 'git:github.com/trance-0/circtime', git_remotes: ['git@git.trance-0.com:Trance-0/circtime.git'] });
    expect(mirror.body.remotes_added).toEqual(['git.trance-0.com/Trance-0/circtime']);
    expect(mirror.body.project.git_remotes).toEqual(['github.com/Trance-0/circtime', 'git.trance-0.com/Trance-0/circtime']);

    // An alias already owned by another project is reported, not stolen.
    const other = await createProject({ display_name: 'cashflow', aliases: ['name:circtime'] });
    expect(other.body.project.canonical_key).toBe('name:cashflow');
    expect(other.body.alias_conflicts).toEqual([{ alias: 'name:circtime', project_id: projectId }]);

    await expectStatus(createProject({ git_remotes: ['not a url'] }), 400);
    await expectStatus(createProject({ display_name: 'x', workspace: { device_id: 'w', device_kind: 'windows', directory: 'relative/dir' } }), 400);
  });

  it('resolves a project by remote, by workspace directory on a device, and by alias', async () => {
    const byRemote = await resolveProject('?remote=' + encodeURIComponent('https://github.com/trance-0/circtime.git'));
    expect(byRemote.body).toMatchObject({ found: true, matched_by: 'remote', project: { id: projectId } });
    const byDir = await resolveProject('?device_id=win-384de1b4&directory=' + encodeURIComponent('d:\\Documents\\Github\\circtime'));
    expect(byDir.body).toMatchObject({ found: true, matched_by: 'workspace' });
    expect(byDir.body.workspaces[0]).toMatchObject({ device_kind: 'windows', default_branch: 'main' });
    const byName = await resolveProject('?name=CircTime');
    expect(byName.body).toMatchObject({ found: true, matched_by: 'name', project: { id: projectId } });
    expect((await resolveProject('?name=nothing-here')).body).toEqual({ found: false });
    await expectStatus(resolveProject(), 400);
  });

  it('registers workspaces per machine; last_seen only moves forward; branch is last-writer-wins', async () => {
    const machine = {device_id: 'linux-1048b0a6', device_kind: 'linux', directory: '/home/me/workspace/circtime'};
    await expectStatus(registerWorkspace({...machine, default_branch:'main', seen_at:'2026-10-02T10:00:00Z'}), 201);
    const newer = await registerWorkspace({...machine, directory: machine.directory + '/', default_branch:'dev', seen_at:'2026-10-03T10:00:00Z'});
    expect(newer.body).toMatchObject({ created: false, changed: ['default_branch'], workspace: { default_branch: 'dev' } });
    const older = await registerWorkspace({...machine, default_branch:'old', seen_at:'2026-09-01T10:00:00Z'});
    expect(older.body.workspace).toMatchObject({ default_branch: 'dev', last_seen_at: '2026-10-03T10:00:00.000Z' });
    const count = await raw`SELECT count(*)::int AS n FROM project_workspaces WHERE project_id = ${projectId}`;
    expect(count[0].n).toBe(2);
    await expectStatus(registerWorkspace({device_id:'x', device_kind:'toaster', directory:'/x'}), 400);
    await expectStatus(registerWorkspace({device_id:'x', device_kind:'linux', directory:'/x'}, 'prj_missing'), 404);
  });

  let conflictId = '';

  it('attaches sessions and keeps the latest context, logging the losing version from another machine', async () => {
    const key = encodeURIComponent('win-384de1b4:codex:019f');
    const patch = (body: object, target = key) => call('mContext', 'PATCH', {bearer: tokens.manager, body}, {key: target});
    const first = await patch({ project_id: projectId, context_title: 'Deploy page', context_summary: 'windows summary', updated_at: '2026-11-01T10:00:00Z', device_id: 'win-384de1b4' });
    expect(first.body).toMatchObject({ applied: ['project_id', 'context_title', 'context_summary'], conflicts: [] });
    // Linux edits the summary later without having seen the Windows one: kept, with a conflict.
    const linux = await patch({ context_summary: 'linux summary', updated_at: '2026-11-01T11:00:00Z', device_id: 'linux-1048b0a6' });
    expect(linux.body.applied).toEqual(['context_summary']);
    expect(linux.body.conflicts).toHaveLength(1);
    conflictId = linux.body.conflicts[0];
    // A late Windows write with an older timestamp loses and is logged too.
    const stale = await patch({ context_summary: 'late windows', updated_at: '2026-11-01T10:30:00Z', device_id: 'win-384de1b4' });
    expect(stale.body).toMatchObject({ applied: [], kept: ['context_summary'] });
    expect(stale.body.conflicts).toHaveLength(1);
    // Fast-forward from the current clock is not a conflict.
    const ff = await patch({ context_title: 'Deploy page via GitHub Actions', updated_at: '2026-11-01T12:00:00Z', device_id: 'linux-1048b0a6', base_updated_at: { context_title: '2026-11-01T10:00:00Z' } });
    expect(ff.body).toMatchObject({ applied: ['context_title'], conflicts: [] });
    // A clock far in the future is clamped to receive time.
    const future = new Date(Date.now() + 3600_000).toISOString();
    const skew = await patch({ project_id: projectId, updated_at: future, device_id: 'linux-badclock' });
    expect(skew.body.clock_skew).toBe(true);
    const [row] = await raw`SELECT project_id, context_title, context_summary, sync_clock_json FROM sessions WHERE external_key = 'win-384de1b4:codex:019f'`;
    expect(row).toMatchObject({ project_id: projectId, context_title: 'Deploy page via GitHub Actions', context_summary: 'linux summary' });
    expect(Date.parse(row.sync_clock_json.project_id.at)).toBeLessThanOrEqual(Date.now());
    // Raw transcript and title untouched.
    const [m] = await raw`SELECT content FROM messages WHERE id = 'msg_1'`;
    expect(m.content).toBe('deploy via actions');
    await expectStatus(patch({ project_id: 'prj_missing', updated_at: '2026-11-01T10:00:00Z', device_id: 'w' }), 404);
    await expectStatus(patch({ context_title: 'x', updated_at: '2026-11-01T10:00:00Z', device_id: 'w' }, 'no:such:key'), 404);
    await expectStatus(patch({ context_title: 'x', updated_at: 'yesterday', device_id: 'w' }), 400);
  });

  it('merges message streams from two machines append-only by message id', async () => {
    const key = encodeURIComponent('win-384de1b4:codex:019f');
    const winBatch = [
      { external_id: 'oc-msg-2', role: 'assistant', content: 'reply', provider_timestamp: '2026-11-01T10:02:00Z' },
      { external_id: 'oc-msg-1', role: 'user', content: 'question', provider_timestamp: '2026-11-01T10:01:00Z' },
    ];
    const first = await call('mMerge', 'POST', { bearer: tokens.manager, body: { device_id: 'win-384de1b4', messages: winBatch } }, { key });
    expect(first.body).toMatchObject({ appended: 2, duplicates: 0, first_ordinal: 3 });
    const linux = await call('mMerge', 'POST', { bearer: tokens.manager, body: { device_id: 'linux-1048b0a6', messages: [...winBatch, { external_id: 'oc-msg-3', role: 'user', content: 'follow-up', provider_timestamp: '2026-11-01T10:03:00Z' }] } }, { key });
    expect(linux.body).toMatchObject({ appended: 1, duplicates: 2, first_ordinal: 5 });
    const rows = await raw`SELECT ordinal, content, external_message_id FROM messages WHERE session_id = 'ses_win_codex' ORDER BY ordinal`;
    expect(rows.map((r) => r.content)).toEqual(['deploy via actions', 'done', 'question', 'reply', 'follow-up']);
  });

  it('shows projects to admins, and to members only through their own sessions', async () => {
    await raw`UPDATE sessions SET project_id = ${projectId} WHERE id = 'ses_win_dsh'`;
    const adminList = await expectStatus(call('projects', 'GET', { browser: adminBrowser }), 200);
    expect(adminList.body.projects).toEqual(expect.arrayContaining([
      expect.objectContaining({id:projectId, session_count:2, workspace_count:2, device_kinds:['linux','windows']}),
      expect.objectContaining({canonical_key:'name:cashflow', session_count:0, workspace_count:0, device_kinds:[]}),
    ]));
    const managerList = await expectStatus(call('mProjects', 'GET', { bearer: tokens.reader }), 200);
    expect(managerList.body.projects).toEqual(expect.arrayContaining([
      expect.objectContaining({id:projectId, workspaces:['linux','windows'].map(device_kind =>
        expect.objectContaining({project_id:projectId, device_kind}))}),
      expect.objectContaining({canonical_key:'name:cashflow', workspaces:[]}),
    ]));
    const aliceList = await call('projects', 'GET', { browser: aliceBrowser });
    expect(aliceList.body.projects.map((p: { id: string }) => p.id)).not.toContain(projectId);
    await expectStatus(call('project', 'GET', { browser: aliceBrowser }, { id: projectId }), 403);
    await expectStatus(call('project', 'GET', { browser: adminBrowser }, { id: 'prj_missing' }), 404);
    // Alice's own session in a project makes that project (and only her session) visible.
    await call('sessionContext', 'PATCH', { browser: adminBrowser, body: { project_id: projectId } }, { id: 'ses_alice' });
    const detail = await expectStatus(call('project', 'GET', { browser: aliceBrowser }, { id: projectId }), 200);
    expect(detail.body).toMatchObject({project:{editable:false},workspaces:[]});
    expect(detail.body.revision).toBeUndefined();
    expect(detail.body.instances).toBeUndefined();
    await expectStatus(call('project','PUT',{browser:aliceBrowser,body:{}},{id:projectId}), 403);
    expect(detail.body.sessions.map((s: { id: string }) => s.id)).toEqual(['ses_alice']);
    expect(detail.body.conflicts).toEqual([]);
    const adminDetail = await call('project', 'GET', { browser: adminBrowser }, { id: projectId });
    expect(adminDetail.body.sessions).toHaveLength(3);
    expect(adminDetail.body.conflicts.length).toBeGreaterThanOrEqual(2);
    expect(adminDetail.body.project.aliases).toEqual(['name:circtime']);
    // Creating and editing personal work does not grant write access to someone else's project.
    await expectStatus(call('projects', 'POST', { browser: aliceBrowser, body: { display_name: 'mine' } }), 201);
    await expectStatus(call('project', 'PATCH', { browser: aliceBrowser, body: { display_name: 'x' } }, { id: projectId }), 403);
    await expectStatus(call('sessionContext', 'PATCH', { browser: aliceBrowser, body: { project_id: null } }, { id: 'ses_alice' }), 200);
    expect((await call('conflicts', 'GET', { browser: aliceBrowser })).body.conflicts).toEqual([]);
    await expectStatus(call('mergeRequest', 'POST', { browser: aliceBrowser }, { id: conflictId }), 404);
    // CSRF still applies to the new UI writes.
    await expectStatus(call('project', 'PATCH', { browser: { ...adminBrowser, csrf: 'wrong' }, body: { display_name: 'x' } }, { id: projectId }), 403);
  });

  it('turns a conflict into a pending AI merge task that an agent completes', async () => {
    const open = await call('conflicts', 'GET', { browser: adminBrowser });
    expect(open.body.conflicts.find((c: { id: string }) => c.id === conflictId)).toMatchObject({ field: 'context_summary', kept: { value: 'linux summary' }, lost: { value: 'windows summary' } });
    const requested = await expectStatus(call('mergeRequest', 'POST', { browser: adminBrowser }, { id: conflictId }), 201);
    expect((await call('mergeRequest', 'POST', { browser: adminBrowser }, { id: conflictId })).body.created).toBe(false);
    const taskId = requested.body.merge_task.id;
    expect(requested.body.merge_task.versions.map((v: { value: string }) => v.value)).toEqual(['linux summary', 'windows summary']);
    // Agents see it with manage_projects only.
    await expectStatus(call('mTasks', 'GET', { bearer: tokens.reader }), 403);
    const pending = await call('mTasks', 'GET', { bearer: tokens.manager });
    expect(pending.body.merge_tasks.map((t: { id: string }) => t.id)).toContain(taskId);
    const complete = (value: string) => call('mComplete', 'POST', { bearer: tokens.manager, body: { value } }, { id: taskId });
    const done = await expectStatus(complete('merged: linux + windows summary'), 200);
    expect(done.body.applied).toEqual(['context_summary']);
    await expectStatus(complete('again'), 409);
    const [row] = await raw`SELECT context_summary FROM sessions WHERE id = 'ses_win_codex'`;
    expect(row.context_summary).toBe('merged: linux + windows summary');
    const [c] = await raw`SELECT status FROM sync_conflicts WHERE id = ${conflictId}`;
    expect(c.status).toBe('resolved');
    // The merged write did not itself create a new conflict.
    const openAfter = await raw`SELECT count(*)::int AS n FROM sync_conflicts WHERE entity_id = 'ses_win_codex' AND status = 'open' AND lost_value_json = '"linux summary"'::jsonb`;
    expect(openAfter[0].n).toBe(0);
  });

  it('lets an admin dismiss a conflict and edit a project under the same policy', async () => {
    const [other] = await raw`SELECT id FROM sync_conflicts WHERE status = 'open' LIMIT 1`;
    const dismiss = () => call('conflict', 'PATCH', {browser: adminBrowser, body: {status: 'dismissed'}}, {id: other.id});
    await expectStatus(dismiss(), 200);
    await expectStatus(dismiss(), 404);
    const body = { display_name: 'circtime (site)', description: 'Personal homepage', add_aliases: ['name:circtime-site'] };
    const edit = await expectStatus(call('project', 'PATCH', { browser: adminBrowser, body }, { id: projectId }), 200);
    expect(edit.body.project).toMatchObject({ display_name: 'circtime (site)', description: 'Personal homepage' });
    expect(edit.body.fields.conflicts).toEqual([]);
    expect(edit.body.extended.aliases_added).toEqual(['name:circtime-site']);
  });

  it('never deleted anything: every pre-upgrade row is still there', async () => {
    for (const table of ['topics', 'users', 'sessions']) expect(await rowCount(table), table).toBe(before[table]);
    expect(Number((await raw`SELECT count(*)::int AS n FROM messages WHERE id IN ('msg_1', 'msg_2', 'msg_3')`)[0].n)).toBe(3);
  });
  it('adopts legacy message identities once, preserving IDs, ordinals and repeated identical turns', async () => {
    const { mergeSessionMessages } = await import('../src/lib/sync-store');
    await raw`INSERT INTO sessions (id, title) VALUES ('ses_legacy_ids', 'legacy migration')`;
    await raw`INSERT INTO messages (id, session_id, ordinal, role, content, provider, observed_at) VALUES
      ('msg_legacy_1', 'ses_legacy_ids', 1, 'user', 'ok', 'codex', now()),
      ('msg_legacy_2', 'ses_legacy_ids', 2, 'user', 'ok', 'codex', now())`;
    const input = [0, 1, 2].map(i => ({ external_id: `stable-${i}`, role: 'user' as const, content: 'ok', provider: 'codex' }));
    const first = await mergeSessionMessages('ses_legacy_ids', input, 'linux-test', 'test');
    expect(first).toMatchObject({ ok: true, adopted: 2, appended: 1 });
    const replay = await mergeSessionMessages('ses_legacy_ids', input, 'linux-test', 'test');
    expect(replay).toMatchObject({ ok: true, adopted: 0, appended: 0, duplicates: 3 });
    const rows = await raw`SELECT id, ordinal, external_message_id FROM messages WHERE session_id = 'ses_legacy_ids' ORDER BY ordinal`;
    expect((await raw`SELECT external_id FROM message_sync_keys WHERE session_id = 'ses_legacy_ids'`).length).toBe(2);
    expect(rows.slice(0, 2)).toEqual([
      { id: 'msg_legacy_1', ordinal: 1, external_message_id: null },
      { id: 'msg_legacy_2', ordinal: 2, external_message_id: null },
    ]);
  });

  it('keeps a compacted source resumable without recreating tasks or removed turns', async () => {
    const { ensureTaskByExternalKey } = await import('../src/lib/task-store');
    const { appendMessagesToSession } = await import('../src/lib/recording-store');
    const { mergeSessionMessages } = await import('../src/lib/sync-store');
    const sessionId = 'ses_import_mirror';
    const externalKey = 'dev:dsh:mirror';
    await raw`insert into tasks (id,title,external_key) values ('tsk_original','Canonical','dev:codex:original')`;
    await raw`insert into sessions (id,title,external_key,task_id) values (${sessionId},'Mirror',${externalKey},'tsk_original')`;
    const turn = { role: 'assistant' as const, content: 'original turn', provider_timestamp: '2026-04-01T01:00:00.000Z' };
    await raw`insert into import_compaction_receipts values (${sessionId},1,'msg_retired','assistant',${turn.provider_timestamp},encode(sha256(convert_to(${turn.content},'UTF8')),'hex'),true)`;
    const lookup = await ensureTaskByExternalKey({externalKey, title: 'Old mirror title'}, 'test');
    expect(lookup).toMatchObject({created: false, task: {id: 'tsk_original', title: 'Canonical'}});
    const append = (messages: Array<typeof turn>) => appendMessagesToSession({sessionId, messages, canRenameSession: false, actor: 'test'});
    expect(await append([turn])).toMatchObject({duplicates: 1});
    expect(await mergeSessionMessages(sessionId,[{...turn,external_id:'legacy'}],'dev','test')).toMatchObject({appended:0, duplicates:1});
    expect(await append([{...turn,provider_timestamp:'2026-04-02T01:00:00.000Z'}])).toMatchObject({duplicates:0,messages:[{ordinal:2}]});
    expect((await raw`select id from messages where session_id=${sessionId}`).length).toBe(1);
  });

  const search = (q: string, scope = 'all', browser = aliceBrowser) =>
    call('search', 'POST', { browser, body: { scope, q, mode: 'keyword' } });
  const suggest = async (q: string, scope = 'all', browser = aliceBrowser) =>
    (await call('suggest', 'POST', { browser, body: { q, scope } })).body.suggestions;
  // An index may count all hits while returning a partial or stale page of IDs.
  const indexHits = (ids: string[], total = ids.length) =>
    Response.json({ hits: { total: { value: total, relation: 'eq' }, hits: ids.map(_id => ({ _id })) } });

  it('searches only authorized scopes and reads excerpts from current visible rows', async () => {
    await raw`insert into projects (id, canonical_key, display_name, owner_user_id) values
      ('prj_search','name:sample','Example','usr_alice'),('prj_search_private','name:hidden','Cipher',null)`;
    await raw`insert into project_aliases(alias_key,project_id) values ('name:cipher-tag','prj_search')`;
    await raw`insert into tasks (id,title) values ('tsk_search','Cipher launch')`;
    await raw`insert into sessions (id,title,owner_user_id) values ('ses_search','Notes','usr_alice')`;
    await raw`insert into messages (id,session_id,ordinal,role,content,observed_at) values
      ('msg_search','ses_search',1,'user',repeat('padding ',70)||'CIPHER transcript',now())`;
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const req = JSON.parse(String(init?.body));
      const allowed = req.query.bool.filter[0].terms.sid as string[];
      const matches = ['ses_win_codex', 'ses_search', 'ses_deleted'].filter(id => allowed.includes(id));
      // Deliberately include an extra inaccessible ranked hit; hydration must recheck it.
      return indexHits(req.size ? [...new Set(['ses_win_codex', ...matches])] : [], matches.length);
    });
    try {
      const { body } = await expectStatus(search('cipher'), 200);
      expect(body.projects).toEqual([{ id: 'prj_search', title: 'Example', snippet: 'name:cipher-tag' }]);
      expect(body.tasks).toEqual([]);
      expect(body.counts).toEqual({...categoryCounts,projects:1,tasks:0,sessions:1,all:2});
      expect(body.results).toHaveLength(1);
      expect(body.results[0]).toMatchObject({ id: 'ses_search', snippet: expect.stringMatching(/CIPHER transcript$/) });
      expect(body.results[0].snippet.length).toBeLessThanOrEqual(240);
      expect(upstream).toHaveBeenCalledTimes(standalone ? 0 : 1); // keyword mode doesn't call the embedder
      upstream.mockClear();
      expect((await search('cipher', 'tasks')).body.tasks).toEqual([]);
      const admin = (await search('cipher', 'tasks', adminBrowser)).body;
      expect(admin.tasks).toEqual([{ id: 'tsk_search', title: 'Cipher launch' }]);
      expect(admin.counts).toEqual({...categoryCounts,projects:2,tasks:1,sessions:standalone ? 1 : 2,all:standalone ? 4 : 5});
      expect(admin.results).toBeUndefined();
      expect((await search('%', 'projects', adminBrowser)).body.projects).toEqual([]);
      upstream.mockClear();
      await expectStatus(search('cipher', 'invalid'), 400);
      expect(upstream).not.toHaveBeenCalled();
      await raw`update messages set content='redacted' where id='msg_search'`;
      const afterEdit = (await search('cipher', 'sessions')).body.results;
      if (standalone) expect(afterEdit).toEqual([]);
      else expect(afterEdit[0].snippet).toBeNull();
      await raw`insert into compactions(id,session_id,summary) values ('cmp_search','ses_search','Cipher summary')`;
      expect((await search('cipher', 'sessions')).body.results[0].snippet).toBe('Cipher summary');
      upstream.mockRejectedValue(new Error('offline'));
      expect((await search('cipher')).body).toMatchObject({ projects: [{ id: 'prj_search' }], results: [{id: 'ses_search', snippet: 'Cipher summary'}] });
      for (const scope of ['all', 'projects', 'sessions']) {
        const offline = await expectStatus(search('cipher', scope), 200);
        expect(offline.body.counts).toEqual({...categoryCounts,projects:1,tasks:0,sessions:1,all:2});
        if (scope === 'projects') expect(offline.body.results).toBeUndefined();
        else expect(offline.body.results[0].snippet).toBe('Cipher summary');
      }
    } finally { upstream.mockRestore(); }
  });

  it('counts every match while returning only selected pages, including for a raw q request', async () => {
    const q = 'many-matches';
    await raw`insert into projects (id,canonical_key,display_name,owner_user_id)
      select 'prj_many_'||i, 'many-matches:'||i, 'Many-Matches', 'usr_alice' from generate_series(1,23) i`;
    await raw`insert into project_aliases (alias_key, project_id) values ('many-matches:a','prj_many_1'), ('many-matches:b','prj_many_1')`;
    await raw`insert into tasks (id,title) select 'tsk_many_'||i, 'Many-Matches' from generate_series(1,27) i`;
    await raw`insert into sessions (id,title,owner_user_id) select 'ses_many_'||i, 'Many-Matches', 'usr_alice' from generate_series(1,38) i`;
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).endsWith('/api/embed')) return new Response('', {status:503});
      const req = JSON.parse(String(init?.body));
      const matches = req.query.bool.filter[0].terms.sid.filter((id: string) => id.startsWith('ses_many_'));
      return indexHits(matches.slice(0, req.size), matches.length);
    });
    try {
      for (const scope of ['all', 'projects', 'tasks', 'sessions', undefined]) {
        const result = scope ? search(q, scope, adminBrowser) : call('search', 'POST', {browser:adminBrowser, body:{q}});
        const { body } = await expectStatus(result, 200);
        expect(body.counts).toEqual({...categoryCounts,projects:23,tasks:27,sessions:38,all:88});
        for (const [category, key] of [['projects','projects'],['tasks','tasks'],['sessions','results']]) {
          if (scope === 'all' || !scope || scope === category) expect(body[key]).toHaveLength(20);
          else expect(body[key]).toBeUndefined();
        }
      }
    } finally { upstream.mockRestore(); }
  });

  it('keeps healthy counts when a catalog category fails, and distinguishes zero from unavailable', async () => {
    const catalog = await import('../src/lib/search-catalog');
    const failure = vi.spyOn(catalog, 'searchProjectTags').mockRejectedValue(new Error('offline'));
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => indexHits([]));
    try {
      for (const scope of ['tasks', 'projects']) {
        const { body } = await expectStatus(search('no-such-record', scope, adminBrowser), scope === 'projects' ? 503 : 200);
        expect(body.counts).toEqual({...categoryCounts,projects:null,tasks:0,sessions:0,all:null});
        expect(body.categoryErrors).toEqual({projects:expect.any(String)});
      }
    } finally { failure.mockRestore(); upstream.mockRestore(); }
  });

  it('applies the same literal match predicates to a raw query and a SQL expression', async () => {
    const {sql} = await import('drizzle-orm');
    const {db} = await import('../src/lib/db');
    const {projects,tasks} = await import('../src/lib/schema');
    const {projectTagMatch,taskNameMatch} = await import('../src/lib/search-filters');
    const q = String.raw`50%_\off`;
    for (const [id, label] of [['literal', q], ['decoy', String.raw`50xx\off`]]) {
      await raw`insert into projects(id,canonical_key,display_name) values (${`prj_${id}`},${`key:${id}`},'Example')`;
      await raw`insert into project_aliases(alias_key,project_id) values (${label},${`prj_${id}`})`;
      await raw`insert into tasks(id,title) values (${`tsk_${id}`},${label})`;
    }
    for (const candidate of [q, sql`lower(${q}::text)`]) {
      expect(await db.select({id:projects.id}).from(projects).where(projectTagMatch(candidate))).toEqual([{id:'prj_literal'}]);
      expect(await db.select({id:tasks.id}).from(tasks).where(taskNameMatch(candidate))).toEqual([{id:'tsk_literal'}]);
    }
  });

  it('filters visible results, counts and suggestions using the same session associations', async () => {
    await raw`insert into projects(id,canonical_key,display_name,owner_user_id) values
      ('p_filter','name:sample-filter','Quartz Client','usr_alice'), ('p_secret','name:secret-filter','Quartz Hidden',null)`;
    await raw`insert into project_aliases(alias_key,project_id) values ('name:quartz-alias','p_filter')`;
    await raw`insert into tasks(id,title,owner_user_id) values
      ('t_filter','Quartz rollout','usr_alice'), ('t_tag','Quartz tagged','usr_alice'), ('t_secret','Quartz hidden',null)`;
    await raw`insert into task_projects(task_id,project_id) values ('t_tag','p_filter')`;
    await raw`insert into sessions(id,title,owner_user_id,project_id,task_id,device_id) values
      ('s_lap','Visible laptop','usr_alice','p_filter','t_filter','lap_1'),
      ('s_desk','Visible desktop','usr_alice','p_filter','t_filter','desktop'),
      ('s_hidden','Private shared task',null,'p_filter','t_filter','lap_2'),
      ('s_secret','Private',null,'p_secret','t_secret','lap_3')`;
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const req = JSON.parse(String(init?.body));
      expect(req.query.bool.filter[0].terms.sid).toEqual(['s_lap']);
      expect(req.query.bool.must[0].multi_match.query).toBe('visible');
      return indexHits(['s_desk', 's_lap'], 1);
    });
    try {
      const q = 'project:quartz-alias task:"Quartz rollout" device:lap';
      await expectStatus(search('project:'), 400);
      expect((await search(q)).body).toMatchObject({counts:{projects:1,tasks:1,sessions:1,all:3},results:[{id:'s_lap',device:'lap_1'}]});
      expect((await search('project:p_filter -device:desk')).body.results).toHaveLength(1);
      expect((await search('project:p_filter device:lap device:desk')).body.counts.sessions).toBe(2);
      expect((await search('project:p_filter','tasks')).body.counts.tasks).toBe(2);
      expect((await search('device:lap_2')).body.counts.all).toBe(0);
      expect((await search('device:%')).body.counts.all).toBe(0);
      if (!standalone) {
        expect(await suggest('project:quartz')).toEqual([{filter:'project',value:'Quartz Client',text:'project:"Quartz Client"'}]);
        expect(await suggest('device:lap')).toEqual([{filter:'device',value:'lap_1',text:'device:"lap_1"'}]);
        expect(await suggest('project:p_filter device:lap task:qua')).toHaveLength(1);
        expect(await suggest('project:p_filter device:lap qua','tasks')).toEqual([{text:'project:p_filter device:lap quartz',count:1}]);
      }
      expect(upstream).not.toHaveBeenCalled();
      expect((await search(`${q} visible`)).body.results).toEqual([expect.objectContaining({id:'s_lap'})]);
      expect(upstream).toHaveBeenCalledTimes(standalone ? 0 : 1);
    } finally { upstream.mockRestore(); }
  });

  it('opens the member board, persists their tasks, and refuses foreign task and session IDs', async () => {
    const opts = { browser: aliceBrowser };
    const mine = await expectStatus(call('board', 'POST', { ...opts, body: {title:'Member checklist'} }), 201);
    const id = mine.body.id;
    const list = await expectStatus(call('board','GET',opts), 200);
    expect(list.body.tasks.map((t: {id:string}) => t.id)).toContain(id);
    expect(list.body.tasks.map((t: {id:string}) => t.id)).not.toContain('tsk_search');
    expect((await call('task','GET',opts,{id})).body.task.title).toBe('Member checklist');
    if (!standalone) expect(await suggest('checkl', 'tasks')).toEqual([{text:'checklist',count:1}]);
    await expectStatus(call('task','PATCH',{...opts,body:{parent_id:id}},{id}), 400);
    await expectStatus(call('task','PATCH',{...opts, body:{completed:true}},{id}), 200);
    await expectStatus(call('task','GET',opts,{id:'tsk_search'}), 404);
    await expectStatus(call('task','DELETE',opts,{id:'tsk_search'}), 404);
    await expectStatus(call('link','POST',{...opts,body:{session_id:'ses_win_codex'}},{id}), 403);
    await expectStatus(call('board','POST',{...opts,body:{parent_id:'tsk_search'}}), 404);
    await expectStatus(call('board','GET'), 401);
    await expectStatus(call('board','POST',{browser:{...aliceBrowser,csrf:'wrong'},body:{}}), 403);
    await expectStatus(call('scopedTokens','POST',{...opts,body:{scope:'global',name:'too broad'}}), 403);
    await expectStatus(call('scopedTokens','POST',{...opts,body:{scope:'session',session_id:'ses_search',name:'mine'}}), 200);
  });

  if (!standalone) it('completes live words and counts records, without suggesting private or stale text', async () => {
    await raw`insert into projects(id,canonical_key,display_name,owner_user_id) values
      ('prj_sug','name:nebulous','Nebulous','usr_alice'), ('prj_sug_private','name:nebhidden','Nebhidden',null)`;
    await raw`insert into project_aliases(alias_key,project_id) values ('name:nebula','prj_sug')`;
    await raw`insert into tasks(id,title) values ('tsk_sug','Nebulous'), ('tsk_sug_private','Nebclassified')`;
    await raw`insert into sessions(id,title,owner_user_id) values
      ('ses_sug','Notes','usr_alice'), ('ses_sug_private','Nebconfidential',null)`;
    await seedMessage(raw,'msg_sug','ses_sug',1,'user','Nebulous nebula Nebulous');
    const upstream = vi.spyOn(globalThis,'fetch').mockImplementation(async (_url, init) => {
      const req = JSON.parse(String(init?.body));
      if (req.aggs) {
        const buckets = req.aggs.matches.filters.filters.map((f: {bool: {must: {multi_match: {query: string}}[]}}) =>
          ({ doc_count: ['nebulous','nebula'].includes(f.bool.must[0].multi_match.query) ? 1 : 0 }));
        return Response.json({ aggregations: { matches: { buckets } } });
      }
      // Even a stale/misbehaving index returning another owner's ID must not supply words.
      return Response.json({ hits: { hits: [{_id:'ses_sug'},{_id:'ses_sug_private'}] } });
    });
    try {
      expect(await suggest('neb')).toEqual([{text:'nebula',count:2},{text:'nebulous',count:2}]);
      expect(await suggest('neb', 'tasks')).toEqual([]);
      upstream.mockClear();
      expect(await suggest('neb', 'tasks', adminBrowser)).toEqual([{text:'nebclassified',count:1},{text:'nebulous',count:1}]);
      expect(await suggest('nothing neb', 'projects')).toEqual([]);
      expect(await suggest('hello.*')).toEqual([]);
      await expectStatus(call('suggest','POST',{ body:{q:'neb'} }), 401);
      expect(upstream).not.toHaveBeenCalled();
      await raw`update messages set content='redacted' where id='msg_sug'`;
      expect(await suggest('neb', 'sessions')).toEqual([]);
    } finally { upstream.mockRestore(); }
  });

  it('replaces a reviewed owner definition atomically and preserves checkout IDs and existing sessions', async () => {
    const browser = aliceBrowser;
    const local = {device_id:'win-app',device_kind:'windows',directory:'D:/work/editor',device_label:'Laptop',default_branch:'main'};
    const old = 'github.com/org/editor-old';
    const created = await expectStatus(call('projects','POST',{browser,body:{git_remotes:[old],workspace:local}}), 201);
    const id = created.body.project.id;
    await raw`INSERT INTO sessions (id,title,owner_user_id,project_id) VALUES ('ses_edit','editing','usr_alice',${id})`;
    const read = async () => (await call('project','GET',{browser},{id})).body;
    const first = await read();
    expect(first.project.editable).toBe(true);
    const remote = {device_id:'linux-editor',device_kind:'linux-remote',directory:'/srv/project',device_label:null,default_branch:null};
    const body = {revision:first.revision,display_name:'Editor',description:'Desktop and server',git_remotes:['github.com/org/editor','git.local/org/editor'],
      workspaces:[{...local,device_label:'Desktop'},remote,{...remote,directory:'/srv/second-copy'}]};
    const put = (data:unknown, signedIn=browser)=>call('project','PUT',{browser:signedIn,body:data},{id});
    await expectStatus(put(body,{...browser,csrf:'bad'}), 403);
    await expectStatus(put({...body,owner_user_id:'usr_admin'}), 400);
    await expectStatus(put({...body,workspaces:[local,local]}), 400);
    expect((await read()).revision).toEqual(first.revision);
    await expectStatus(put(body), 200);
    const saved=await read();
    expect(saved).toMatchObject({curated_remotes:true,curated_workspaces:true,project:{display_name:'Editor',canonical_key:'git:'+old,
      git_remotes:body.git_remotes,description:body.description},sessions:[{id:'ses_edit'}]});
    expect(saved.workspaces).toHaveLength(3);
    expect(saved.workspaces).toContainEqual(expect.objectContaining({id:first.workspaces[0].id,device_label:'Desktop'}));
    await expectStatus(put({...body,display_name:'stale'},adminBrowser), 409);
    const resolve = async (query: string) => (await resolveProject('?' + query)).body;
    expect(await resolve('remote='+old)).toEqual({found:false});
    expect(await resolve('remote=git.local/org/editor&device_id=win-app&directory=D:/wrong')).toEqual({found:false});
    expect(await resolve('remote=git.local/org/editor&device_id=win-app&directory=D:/work/editor/sub')).toMatchObject({found:true,project:{id}});
    await expectStatus(createProject({canonical_key:'git:'+old,git_remotes:[old]}), 409);
    await expectStatus(createProject({git_remotes:[old]}), 409);
    await expectStatus(createProject({canonical_key:'git:'+old,aliases:['name:should-rollback'],workspace:{...local,directory:'D:/other'}}), 409);
    const refreshed = await registerWorkspace(local, id);
    expect(refreshed.body.workspace).toMatchObject({id:first.workspaces[0].id,device_label:'Desktop'});
    expect((await read()).revision).toBe(saved.revision);
    const clear = {...body,revision:saved.revision,git_remotes:[],workspaces:[]};
    await expectConcurrentStatuses([put(clear,adminBrowser),put(clear,browser)], [200, 409]);
    expect(await read()).toMatchObject({project:{git_remotes:[]},workspaces:[],sessions:[{id:'ses_edit'}]});
    await expectStatus(registerWorkspace(local, id), 409);
    expect(await resolve('remote=git.local/org/editor')).toEqual({found:false});
  });

  it('resolves shared remotes using compatible nested working directories and leaves ties unassigned', async () => {
    const browser=aliceBrowser;
    const remote='github.com/org/shared-editor';
    const workspace = {device_id:'linux-dev',device_kind:'linux',directory:'/srv/work',device_label:null,default_branch:null};
    const one = await call('projects','POST',{browser,body:{git_remotes:[remote],workspace:{
      device_id:workspace.device_id,device_kind:workspace.device_kind,directory:workspace.directory,
    }}});
    const two = await call('projects','POST',{browser,body:{display_name:'Nested editor'}});
    expect(one.status).toBe(201);
    expect(two.status).toBe(201);
    const id = two.body.project.id;
    const save = async (directory:string) => {
      const detail = (await call('project','GET',{browser},{id})).body;
      const body = {revision:detail.revision,display_name:detail.project.display_name,description:null,git_remotes:[remote],workspaces:[{...workspace,directory}]};
      await expectStatus(call('project','PUT',{browser,body},{id}), 200);
    };
    await save('/srv/work/nested');
    const resolve = async (query: string) => (await resolveProject('?remote=' + remote + query)).body;
    expect(await resolve('')).toEqual({found:false});
    await expectStatus(createProject({canonical_key:'git:'+remote,git_remotes:[remote]}), 409);
    expect(await resolve('&device_id=linux-dev&directory=/srv/work/nested/app')).toMatchObject({project:{id}});
    expect(await resolve('&device_id=linux-dev&directory=/srv/work/app')).toMatchObject({project:{id:one.body.project.id}});
    await save('/srv/work');
    expect(await resolve('&device_id=linux-dev&directory=/srv/work/app')).toEqual({found:false});
  });

  it('normalizes explicit names and refuses ambiguous legacy keys without creating a third project', async () => {
    const first = await expectStatus(createProject({canonical_key:'name:Example-Folder'}), 201);
    expect(first.body.project.canonical_key).toBe('name:example-folder');
    expect((await expectStatus(createProject({display_name:'Example-Folder'}), 200)).body.project.id).toBe(first.body.project.id);
    await raw`INSERT INTO projects(id,canonical_key,display_name) VALUES ('old_case','name:Old-Case','Legacy')`;
    expect((await expectStatus(createProject({canonical_key:'name:OLD-CASE'}), 200)).body.project.id).toBe('old_case');
    await raw`INSERT INTO project_aliases(alias_key,project_id) VALUES ('name:old-case',${first.body.project.id})`;
    await expectStatus(createProject({canonical_key:'name:Old-CASE',git_remotes:['repo.test/other/legacy']}), 409);
    expect((await resolveProject('?name=old-case')).body).toEqual({found:false});
    expect(await raw`SELECT id FROM projects WHERE lower(canonical_key)='name:old-case'`).toEqual([{id:'old_case'}]);
  });

  it('protects a merged name alias, ownership and the Git target against unrelated origins', async () => {
    const workspace = {device_id:'win-alias',device_kind:'windows',directory:'D:/work/Repo'};
    const origin = 'repo.test/team/repo';
    const created = await expectStatus(createProject({git_remotes:[origin],workspace}), 201);
    const id = created.body.project.id;
    await raw`INSERT INTO projects(id,canonical_key,display_name,archived) VALUES ('alias_source','archived:alias_source','Archived duplicate',true)`;
    await raw`INSERT INTO project_workspaces(id,project_id,device_id,device_kind,directory)
      VALUES ('prior_checkout','alias_source','win-alias','windows','D:/work/Repo')`;
    await raw`INSERT INTO project_aliases(alias_key,project_id,source) VALUES ('name:Repo-Folder',${id},'prior')`;
    const canonical_key = 'name:REPO-FOLDER';
    const replay = await expectStatus(createProject({canonical_key,workspace}), 200);
    expect(replay.body).toMatchObject({created:false,project:{id},workspace:{created:false}});
    expect((await resolveProject('?name=repo-folder&remote=repo.test/other/repo')).body).toEqual({found:false});
    await expectStatus(createProject({canonical_key,git_remotes:['repo.test/other/repo'],aliases:['name:wrong-repo']}), 409);
    expect(await raw`SELECT FROM project_aliases WHERE alias_key='name:wrong-repo'`).toHaveLength(0);
    const denied = await expectStatus(call('projects','POST',{browser:aliceBrowser,body:{canonical_key}}), 409);
    expect(JSON.stringify(denied.body)).not.toContain(id);
    expect(await raw`SELECT FROM projects WHERE lower(canonical_key)='name:repo-folder'`).toHaveLength(0);
    const allowed = await expectStatus(createProject({canonical_key,git_remotes:[origin,'mirror.test/team/repo']}), 200);
    expect(allowed.body.remotes_added).toEqual(['mirror.test/team/repo']);
    await expectStatus(call('project','PATCH',{browser:adminBrowser,body:{add_git_remotes:['backup.test/team/repo']}},{id}), 200);
    expect((await resolveProject('?name=repo-folder')).body.project.git_remotes).toEqual([origin,'mirror.test/team/repo','backup.test/team/repo']);
  });

  it('rejects archived registrations and workspace writes through both APIs', async () => {
    const id = 'archived_project';
    const workspace = {device_id:'linux-archive',device_kind:'linux',directory:'/src/old'};
    await raw`INSERT INTO projects(id,canonical_key,display_name,archived) VALUES (${id},'name:archived-project','Retired',true)`;
    await raw`INSERT INTO project_aliases(alias_key,project_id) VALUES ('name:retired-alias',${id})`;
    for (const canonical_key of ['name:Archived-Project','name:RETIRED-ALIAS']) {
      await expectStatus(createProject({canonical_key,aliases:['name:bad-extension'],workspace}), 409);
    }
    await expectStatus(registerWorkspace(workspace,id), 409);
    const browser = adminBrowser;
    await expectStatus(call('project','PATCH',{browser,body:{add_aliases:['name:bad-extension']}},{id}), 409);
    await expectStatus(call('workspaces','POST',{browser,body:workspace},{id}), 409);
    expect(await raw`SELECT FROM project_aliases WHERE alias_key='name:bad-extension'`).toHaveLength(0);
    expect(await raw`SELECT FROM project_workspaces WHERE project_id=${id}`).toHaveLength(0);
  });

  it('serializes name-only checkout claims and preserves reviewed overlap, nested paths and different devices', async () => {
    const workspace = {device_id:'win-race',device_kind:'windows',directory:'D:/Sources/Shared/'};
    const normalized = {...workspace,directory:'d:\\sources\\SHARED'};
    const raced = await expectConcurrentStatuses([
      createProject({display_name:'checkout-claim-a',aliases:['name:claim-alias-a'],workspace}),
      createProject({display_name:'checkout-claim-b',aliases:['name:claim-alias-b'],workspace:normalized}),
    ], [201,409]);
    const winner = raced.find(r => r.status === 201)!.body.project.id;
    expect(await raw`SELECT id FROM projects WHERE canonical_key LIKE 'name:checkout-claim-%'`).toEqual([{id:winner}]);
    expect(await raw`SELECT project_id FROM project_aliases WHERE alias_key LIKE 'name:claim-alias-%'`).toEqual([{project_id:winner}]);
    const existing = await expectStatus(createProject({display_name:'checkout-secondary'}), 201);
    const id = existing.body.project.id;
    await expectStatus(registerWorkspace(normalized,id), 409);
    await expectStatus(createProject({display_name:'checkout-secondary',workspace}), 409);
    await expectStatus(createProject({display_name:'nested-checkout',workspace:{...workspace,directory:'D:/Sources/Shared/pkg'}}), 201);
    await expectStatus(createProject({display_name:'other-machine',workspace:{...workspace,device_id:'win-second'}}), 201);
    await expectStatus(call('workspaces','POST',{browser:adminBrowser,body:workspace},{id}), 201);
    await expectStatus(registerWorkspace(normalized,id), 200);
    await expectStatus(registerWorkspace(normalized,winner), 200);
  });

  it('rejects a duplicate folder and Git checkout in either discovery order or concurrently', async () => {
    for (const order of ['local-first','git-first','concurrent']) {
      const workspace = {device_id:'win-'+order,device_kind:'windows',directory:'D:/Sources/Tools/'};
      const folder = {canonical_key:'name:tools-'+order,display_name:'Ｔools   '+order,workspace,
        aliases:['name:folder-alias-'+order]};
      const repo = {display_name:'tools '+order,git_remotes:['repo.test/'+order+'/tools'],
        workspace:{...workspace,directory:'d:\\sources\\TOOLS'},aliases:['name:git-alias-'+order]};
      const [first,second] = order==='git-first' ? [repo,folder] : [folder,repo];
      const responses = order==='concurrent'
        ? await expectConcurrentStatuses([createProject(first),createProject(second)], [201,409])
        : [await expectStatus(createProject(first),201),await expectStatus(createProject(second),409)];
      const winner = responses.find(r=>r.status===201)!.body.project.id;
      const rejected = responses.find(r=>r.status===409)!.body;
      expect(rejected.code).toBe('PROJECT_DEFINITION_CONFLICT');
      expect(JSON.stringify(rejected)).not.toContain(winner);
      expect(await raw`SELECT id FROM projects WHERE canonical_key IN (${folder.canonical_key},${'git:'+repo.git_remotes[0]})`)
        .toEqual([{id:winner}]);
      expect(await raw`SELECT project_id FROM project_aliases WHERE alias_key IN (${folder.aliases[0]},${repo.aliases[0]})`)
        .toEqual([{project_id:winner}]);
      expect(await raw`SELECT project_id FROM project_workspaces WHERE device_id=${workspace.device_id}`)
        .toEqual([{project_id:winner}]);
    }
  });

  it('limits the reverse checkout guard to the same owner, name and exact directory', async () => {
    const workspace = {device_id:'linux-local',device_kind:'linux',directory:'/srv/local'};
    const local = {display_name:'Local catalog',workspace};
    const remote = {...local,git_remotes:['repo.test/team/catalog']};
    const browser = aliceBrowser;
    const folder = await expectStatus(call('projects','POST',{browser,body:local}),201);
    const rejected = await expectStatus(call('projects','POST',{browser,body:remote}),409);
    expect(JSON.stringify(rejected.body)).not.toContain(folder.body.project.id);
    // Reporting a remote with an explicit new folder key is still a new claim.
    await expectStatus(call('projects','POST',{browser,body:{...remote,canonical_key:'name:alternate-catalog'}}),409);
    const independent = await expectStatus(call('projects','POST',{browser:adminBrowser,body:remote}),201);
    expect(independent.body.project.id).not.toBe(folder.body.project.id);
    expect(independent.body.project.owner_user_id).toBe('usr_admin');

    const original = {...workspace,device_id:'linux-separate'};
    await expectStatus(createProject({display_name:'Shared label',workspace:original}),201);
    for (const [suffix,root] of [['nested',{...original,directory:'/srv/local/tools'}],
      ['separate',{...original,device_id:'linux-another'}],['renamed',original]] as const) {
      await expectStatus(createProject({display_name:suffix==='renamed'?'Different label':'Shared label',
        git_remotes:['repo.test/'+suffix+'/local'],workspace:root}),201);
    }
    const existing = await expectStatus(createProject({display_name:'Shared label',git_remotes:['repo.test/reviewed/local']}),201);
    const id = existing.body.project.id;
    await expectStatus(call('workspaces','POST',{browser:adminBrowser,body:original},{id}),201);
    await expectStatus(registerWorkspace(original,id),200);
  });

  it('preserves repository evidence on name-keyed projects and skips archived checkouts', async () => {
    for (const source of ['saved','alias','archived']) {
      const workspace = {device_id:'linux-'+source+'-evidence',device_kind:'linux',directory:'/srv/checkout'};
      const local = {display_name:'Checkout '+source,workspace};
      const old = 'repo.test/original/'+source;
      const folder = await expectStatus(createProject({...local,canonical_key:'name:prior-'+source,
        git_remotes:source==='saved'?[old]:[],aliases:source==='alias'?['git:'+old]:[]}),201);
      if (source==='archived') await raw`UPDATE projects SET archived=true WHERE id=${folder.body.project.id}`;
      const next = await expectStatus(createProject({...local,git_remotes:['repo.test/other/'+source]}),201);
      expect(next.body.project.id).not.toBe(folder.body.project.id);
    }
  });

  it('keeps distinct Git origins and serializes concurrent canonical and alias claims', async () => {
    const workspace = {device_id:'linux-origin',device_kind:'linux',directory:'/srv/clone'};
    const one = await expectStatus(createProject({display_name:'Clone',git_remotes:['repo.test/one/clone'],workspace}), 201);
    const two = await expectStatus(createProject({display_name:'Clone',git_remotes:['repo.test/two/clone'],workspace}), 201);
    expect(two.body.project.id).not.toBe(one.body.project.id);
    await expectStatus(createProject({display_name:'Guess',workspace}), 409);
    const [repo,folder] = await Promise.all([
      createProject({git_remotes:['repo.test/core/race'],aliases:['name:Claim-Race']}),
      createProject({canonical_key:'name:CLAIM-RACE'}),
    ]);
    expect(repo.status).toBe(201);
    expect([200,201]).toContain(folder.status);
    expect(await raw`SELECT id FROM projects WHERE canonical_key='name:claim-race'
      UNION ALL SELECT project_id FROM project_aliases WHERE alias_key='name:claim-race'`).toEqual([{id:folder.body.project.id}]);
  });

});
