import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import postgres from 'postgres';
import { STATS_BODY_BYTES, STATS_PAGE_SIZE, STATS_SESSION_LIMIT } from '../src/lib/session-stats/contract';

const base = process.env.PCP_TEST_DATABASE_URL;
const url = base ? new URL(base) : undefined;
const enabled = !!url && /test/i.test(url.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(url.hostname)
);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const credential = () => 'pcpi_' + randomBytes(32).toString('hex');
const key = (i: number) => i.toString(16).padStart(64, '0');
type Browser = {sessionValue: string};
type Auth = Browser | string;
type Run = {native_id: string; run_id: string};
type Fixture = {
  id: string; run: Run; fingerprint: string; messageId: string;
  message: {role: string; content: string; external_id: string};
};

function request(path: string, auth?: Auth, body?: object | string) {
  const headers: Record<string, string> = {'content-type': 'application/json'};
  if (typeof auth === 'string') headers.authorization = `Bearer ${auth}`;
  else if (auth) headers.cookie = `__Host-pcp_session=${auth.sessionValue}`;
  return new NextRequest(`https://pcp.test/api/v1/${path}`, {
    method: body === undefined ? 'GET' : 'POST', headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function response(result: Promise<Response>, status = 200) {
  const res = await result;
  const json = await res.json();
  expect(res.status, json.code).toBe(status);
  expect(res.headers.get('cache-control')).toContain('no-store');
  return json;
}

describe.skipIf(!enabled)('session statistics (disposable PostgreSQL)', () => {
  const database = 'pcp_test_stats_' + randomUUID().replaceAll('-', '');
  let created = false;
  let raw: ReturnType<typeof postgres>;
  let lifecycle: typeof import('../src/app/api/v1/plugin/lifecycle/route');
  let sync: typeof import('../src/app/api/v1/plugin/sync/route');
  let stats: typeof import('../src/app/api/v1/plugin/session-stats/route');
  let review: typeof import('../src/app/api/v1/sessions/[id]/stats/route');
  let owner: Browser, stranger: Browser;
  const token = credential(), otherDevice = credential(), foreign = credential();

  async function device(id: string, secret: string, user = 'owner') {
    await raw`INSERT INTO plugin_instances(id, owner_user_id, device_id, label, token_hash, desired_config, credential_expires_at)
      VALUES (${id}, ${user}, ${id}, ${id}, ${hash(secret)}, '{"schema_version":1,"sync_enabled":true,"poll_seconds":30}', now()+interval '1 day')`;
  }

  beforeAll(async () => {
    if (!enabled || !url) throw new Error('Session stats require a disposable test database');
    const admin = postgres(url.toString(), {max: 1});
    try {
      await admin.unsafe(`CREATE DATABASE "${database}"`);
      created = true;
    } finally { await admin.end(); }
    url.pathname = '/' + database;
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.stubEnv('PCP_STATS_ENABLED', 'true');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '0');
    vi.stubEnv('PCP_APP_URL', 'https://pcp.test');
    vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
    raw = postgres(url.toString(), {onnotice: () => {}});
    const env = {...process.env, PCP_ADMIN_TOKEN: randomBytes(32).toString('hex')};
    execFileSync(process.execPath, ['scripts/deploy-init.js'], {env, stdio: 'pipe', timeout: 20000});
    const {runtimeDatabaseReady} = createRequire(import.meta.url)('../deploy/jenkins/verify_runtime.js');
    const version = readFileSync('VERSION', 'utf8').trim();
    // A fresh build/preflight initializes the schema but has never started.
    expect(await raw`SELECT version FROM notification_runtime`).toHaveLength(0);
    expect(await runtimeDatabaseReady(raw, version)).toBe(false);
    execFileSync(process.execPath, ['scripts/deploy-init.js', '--startup'], {env, stdio: 'pipe', timeout: 20000});
    expect(await runtimeDatabaseReady(raw, version)).toBe(true);
    expect(await raw`SELECT to_regclass('session_stats') AS relation`).toMatchObject([{relation: 'session_stats'}]);
    // Verify both initializers and a replay against the pre-existing table.
    expect(await raw`SELECT 1 FROM schema_migrations WHERE version='048_session_stats_timing'`).toHaveLength(1);
    await raw`DELETE FROM schema_migrations WHERE version IN ('046_session_stats','048_session_stats_timing')`;
    const {ensureDatabaseSchema} = await import('../src/lib/setup-schema');
    await ensureDatabaseSchema();
    expect(await raw`SELECT 1 FROM schema_migrations WHERE version='046_session_stats'`).toHaveLength(1);
    expect(await raw`SELECT 1 FROM schema_migrations WHERE version='048_session_stats_timing'`).toHaveLength(1);
    await raw`INSERT INTO users (id, oidc_issuer, oidc_sub, display_name) VALUES
      ('owner', 'https://id.test', 'one', 'Owner'), ('other', 'https://id.test', 'two', 'Other')`;
    const {createWebSession} = await import('../src/lib/web-session');
    owner = await createWebSession('owner');
    stranger = await createWebSession('other');
    await device('desktop', token);
    await device('tablet', otherDevice);
    await device('foreign', foreign, 'other');
    lifecycle = await import('../src/app/api/v1/plugin/lifecycle/route');
    sync = await import('../src/app/api/v1/plugin/sync/route');
    stats = await import('../src/app/api/v1/plugin/session-stats/route');
    review = await import('../src/app/api/v1/sessions/[id]/stats/route');
  }, 30000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await raw?.end();
    if (!created || !base) return;
    const admin = postgres(base, {max: 1});
    try { await admin.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`); }
    finally { await admin.end(); }
  });

  const submit = (body: object | string, auth: Auth = token) =>
    stats.POST(request('plugin/session-stats', auth, body));
  const get = (id: string, auth: Auth = owner, query = '') =>
    review.GET(request(`sessions/${id}/stats${query}`, auth), {params: {id}});
  const start = (run: Run) => lifecycle.POST(request('plugin/lifecycle', token,
    {...run, action: 'start', title: 'Compare observed session timings'}));
  const send = (body: object) => sync.POST(request('plugin/sync', token, body));
  const verify = ({run, fingerprint, message: m}: Fixture) => send({
    ...run, fingerprint, messages: [], expected_ids: [m.external_id],
    expected_hash: hash(JSON.stringify([[m.external_id, m.role, m.content]])),
  });
  const event = (f: Fixture, i = 1) => ({
    key: key(i), kind: 'model', state: 'complete', message_key: f.message.external_id, sequence: i,
  });
  const batch = (f: Fixture, events: object[] = [event(f)]) => ({...f.run, fingerprint: f.fingerprint, events});
  async function fixture(verifyNow = true): Promise<Fixture> {
    const run = {native_id: randomUUID(), run_id: randomUUID()};
    const {session_id: id} = await response(start(run));
    const message = {role: 'user', content: 'Synthetic private prompt ' + randomUUID(), external_id: hash(id) + ':1'};
    const fingerprint = hash(randomUUID());
    const merged = await response(send({...run, fingerprint, messages: [message]}));
    expect(merged).not.toHaveProperty('stats_version');
    expect(merged).not.toHaveProperty('stats_timing_version');
    const [{id: messageId}] = await raw`SELECT id FROM messages WHERE session_id=${id}`;
    const f = {id, run, message, fingerprint, messageId};
    if (verifyNow) {
      const verified = await response(verify(f));
      expect(verified).toMatchObject({session_id: id, verified: true, stats_version: 1, stats_timing_version: 1});
      expect(verified.sync).not.toHaveProperty('stats_run_id');
      const [{snapshot_hash}] = await raw`SELECT snapshot_hash FROM sync_receipts WHERE session_id=${id}`;
      expect(snapshot_hash).toBe(hash(JSON.stringify([{role: message.role, content: message.content, ordinal: 1}])));
    }
    return f;
  }

  it('checks migration 048 read-only and rejects schema drift even with a ledger entry', async () => {
    const {runtimeDatabaseReady} = createRequire(import.meta.url)('../deploy/jenkins/verify_runtime.js');
    const version = readFileSync('VERSION', 'utf8').trim();
    await raw.begin(async tx => {
      await tx`SET TRANSACTION READ ONLY`;
      expect(await runtimeDatabaseReady(tx, version)).toBe(true);
      expect(await runtimeDatabaseReady(tx, 'wrong-version')).toBe(false);
    });

    // Simulate drift only in this disposable database and roll back all DDL.
    const rollback = new Error('Roll back the synthetic migration drift');
    await expect(raw.begin(async tx => {
      await tx`UPDATE schema_migrations SET checksum='stale' WHERE version='048_session_stats_timing'`;
      expect(await runtimeDatabaseReady(tx, version)).toBe(false);
      await tx`UPDATE schema_migrations SET checksum='session_stats_timing_v1' WHERE version='048_session_stats_timing'`;
      await tx`ALTER TABLE session_stats RENAME COLUMN action TO missing_action`;
      expect(await runtimeDatabaseReady(tx, version)).toBe(false);
      await tx`ALTER TABLE session_stats RENAME COLUMN missing_action TO action`;
      await tx`ALTER TABLE session_stats DROP CONSTRAINT session_stats_timing_action`;
      expect(await runtimeDatabaseReady(tx, version)).toBe(false);
      await tx`ALTER TABLE session_stats ADD CONSTRAINT session_stats_timing_action
        CHECK (action IS NULL OR length(action)>0) NOT VALID`;
      expect(await runtimeDatabaseReady(tx, version)).toBe(false);
      await tx`ALTER TABLE session_stats DROP CONSTRAINT session_stats_timing_action`;
      await tx`ALTER TABLE session_stats ADD CONSTRAINT session_stats_timing_action CHECK (kind IS NOT NULL)`;
      expect(await runtimeDatabaseReady(tx, version)).toBe(false);
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await runtimeDatabaseReady(raw, version)).toBe(true);
  });

  it('requires a valid startup marker and preserves a newer one after rollback', async () => {
    const {runtimeDatabaseReady} = createRequire(import.meta.url)('../deploy/jenkins/verify_runtime.js');
    const version = readFileSync('VERSION', 'utf8').trim();
    const rollback = new Error('Roll back synthetic startup markers');
    await expect(raw.begin(async tx => {
      await tx`DELETE FROM notification_runtime`;
      expect(await runtimeDatabaseReady(tx, version)).toBe(false);
      for (const [marker, expected] of [['invalid', false], ['0.0.1', false], [version, true], ['999.0.0', true]] as const) {
        await tx`INSERT INTO notification_runtime(id,version) VALUES ('instance_1',${marker})
          ON CONFLICT(id) DO UPDATE SET version=EXCLUDED.version`;
        expect(await runtimeDatabaseReady(tx, version)).toBe(expected);
        expect(await tx`SELECT version FROM notification_runtime`).toEqual([{version:marker}]);
      }
      await tx`UPDATE app_instance SET initialized_at=NULL WHERE id='instance_1'`;
      expect(await runtimeDatabaseReady(tx, version)).toBe(false);
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await raw`SELECT version FROM notification_runtime`).toEqual([{version}]);
  });

  it('recognizes only the enrolled writer and a human reviewer of the same session', async () => {
    const f = await fixture(false);
    expect(await response(get(f.id))).toEqual({events: [], next: null});
    await response(get('ses_missing'), 404);
    await response(get(f.id, stranger), 403);
    await response(get(f.id, token), 401);
    await response(review.GET(request(`sessions/${f.id}/stats`), {params: {id: f.id}}), 401);
    await response(submit(batch(f), owner), 401);
    await response(submit(batch(f), credential()), 401);
    await response(submit(batch(f), foreign), 403);
    await response(submit(batch(f), otherDevice), 403);
    await response(submit({...batch(f), session_id: f.id}), 400);
    expect(await response(submit(batch(f)), 409)).toMatchObject({code: 'STATS_UNVERIFIED'});
    await response(verify(f));
    await response(submit({...batch(f), run_id: randomUUID()}), 409);
    await response(submit({...batch(f), fingerprint: hash('stale')}), 409);
    const scoped = credential();
    await device('scoped', scoped);
    await raw`UPDATE plugin_instances SET scope_session_id=${f.id} WHERE id='scoped'`;
    await response(submit(batch(f), scoped), 403);
    await response(submit(batch(f)));
    await response(get(f.id, stranger), 403);
    const result = await response(get(f.id));
    expect(result).toEqual({events: [{key: key(1), state: 'complete', kind: 'model', sequence: 1, message_id: f.messageId}], next: null});
    for (const secret of [f.message.content, f.message.external_id, f.fingerprint, f.run.native_id, f.run.run_id, token]) {
      expect(JSON.stringify(result)).not.toContain(secret);
    }
    await raw`UPDATE sessions SET mode='locked' WHERE id=${f.id}`;
    await response(submit(batch(f)), 409);
    await raw`UPDATE sessions SET mode='wild', archived=true WHERE id=${f.id}`;
    await response(submit(batch(f)), 403);
    expect(await response(get(f.id))).toEqual(result);
  });

  it('disables reporting without losing ordinary sync or leaking any existing events', async () => {
    const f = await fixture();
    await response(submit(batch(f)));
    vi.stubEnv('PCP_STATS_ENABLED', 'false');
    try {
      expect(await response(get(f.id))).toEqual({events: [], next: null, disabled: true});
      expect(await response(submit(batch(f)), 409)).toMatchObject({code: 'STATS_DISABLED'});
      const verified = await response(verify(f));
      expect(verified.verified).toBe(true);
      expect(verified).not.toHaveProperty('stats_version');
      expect(verified).not.toHaveProperty('stats_timing_version');
    } finally { vi.stubEnv('PCP_STATS_ENABLED', 'true'); }
    await response(submit(batch(f)), 409);
    await response(verify(f));
    await response(submit(batch(f)));
    expect((await response(get(f.id))).events).toHaveLength(1);
  });

  it('rejects a credential revoked between authentication and the writer transaction', async () => {
    const f = await fixture();
    const {authenticatePlugin} = await import('../src/lib/plugin-auth');
    const {recordSessionStats} = await import('../src/lib/session-stats/store');
    const {statsUpload} = await import('../src/lib/session-stats/contract');
    const connection = await authenticatePlugin(request('plugin/session-stats', token, batch(f)));
    expect(connection).toBeTruthy();
    await raw`UPDATE plugin_instances SET revoked=true WHERE id='desktop'`;
    try {
      await expect(recordSessionStats(connection!, statsUpload.parse(batch(f))))
        .rejects.toMatchObject({status: 401, code: 'INSTANCE_CREDENTIAL_REJECTED'});
      expect(await response(get(f.id))).toEqual({events: [], next: null});
    } finally { await raw`UPDATE plugin_instances SET revoked=false WHERE id='desktop'`; }
  });

  it('rechecks exact membership on every page and after the upload body, preserving current admin access', async () => {
    const f = await fixture();
    const group = 'reviewers "private"';
    await raw`UPDATE users SET groups_json=jsonb_build_array(${group}::text) WHERE id='owner'`;
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', group);
    try {
      await response(submit(batch(f)));
      expect((await response(get(f.id))).events).toHaveLength(1);
      const stream = new ReadableStream({
        async pull(controller) {
          await raw`UPDATE users SET groups_json=jsonb_build_array(${group+'-other'}::text) WHERE id='owner'`;
          controller.enqueue(new TextEncoder().encode(JSON.stringify(batch(f, [event(f, 2)]))));
          controller.close();
        },
      }, {highWaterMark: 0});
      const {url, headers} = request('plugin/session-stats', token);
      const init = {method: 'POST', headers, body: stream, duplex: 'half'};
      expect(await response(stats.POST(new NextRequest(url, init)), 401))
        .toMatchObject({code: 'INSTANCE_CREDENTIAL_REJECTED'});
      expect(await raw`SELECT 1 FROM session_stats WHERE session_id=${f.id}`).toHaveLength(1);
      for (const query of ['', '?after=' + key(0)]) {
        const denied = await response(get(f.id, owner, query), 403);
        expect(denied).not.toHaveProperty('events');
        expect(denied).not.toHaveProperty('decision_waits');
        expect(JSON.stringify(denied)).not.toContain(f.messageId);
      }
      await raw`UPDATE users SET is_admin=true WHERE id='other'`;
      const page = await response(get(f.id, stranger));
      expect(page.events).toHaveLength(1);
      expect(page).not.toHaveProperty('decision_waits');
    } finally {
      vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
      await raw`UPDATE users SET groups_json='[]', is_admin=false WHERE id IN ('owner','other')`;
    }
  });

  it('rejects revoked cookies and demoted roles between browser authentication and the event snapshot', async () => {
    const f = await fixture();
    await response(submit(batch(f)));
    const {readSessionStats} = await import('../src/lib/session-stats/store');
    const {createWebSession, destroyWebSession} = await import('../src/lib/web-session');
    const revoked = await createWebSession('owner');
    await destroyWebSession(revoked.sessionValue);
    const actor = {kind: 'user', userId: 'owner', displayName: 'Owner', isAdmin: false} as const;
    await expect(readSessionStats(actor, f.id, undefined, hash(revoked.sessionValue)))
      .rejects.toMatchObject({status: 401, code: 'SESSION_EXPIRED'});
    await expect(readSessionStats({...actor, userId: 'other', isAdmin: true}, f.id, undefined, hash(stranger.sessionValue)))
      .rejects.toMatchObject({status: 403, code: 'FORBIDDEN'});
  });

  it('checks opt-out after the last request bytes arrive, before storing any event', async () => {
    const f = await fixture();
    const stream = new ReadableStream({
      async pull(controller) {
        await raw`UPDATE users SET component_preferences='{"contextstats":false}' WHERE id='owner'`;
        controller.enqueue(new TextEncoder().encode(JSON.stringify(batch(f))));
        controller.close();
      },
    }, {highWaterMark: 0});
    const {url, headers} = request('plugin/session-stats', token);
    const init = {method: 'POST', headers, body: stream, duplex: 'half'};
    try {
      expect(await response(stats.POST(new NextRequest(url, init)), 409)).toMatchObject({code: 'STATS_DISABLED'});
      expect(await raw`SELECT 1 FROM session_stats WHERE session_id=${f.id}`).toHaveLength(0);
    } finally { await raw`UPDATE users SET component_preferences='{}' WHERE id='owner'`; }
  });

  it('honors per-account opt-out and keeps the transcript usable through a settings failure', async () => {
    const f = await fixture();
    await raw`UPDATE users SET component_preferences='{"contextstats":false}' WHERE id='owner'`;
    try {
      expect(await response(get(f.id))).toHaveProperty('disabled', true);
      expect(await response(submit(batch(f)), 409)).toMatchObject({code: 'STATS_DISABLED'});
      expect(await response(verify(f))).not.toHaveProperty('stats_version');
    } finally { await raw`UPDATE users SET component_preferences='{}' WHERE id='owner'`; }
    const settings = await import('../src/lib/component-settings');
    const lookup = vi.spyOn(settings, 'componentEnabled').mockRejectedValue(new Error('synthetic settings outage'));
    try {
      expect(await response(get(f.id))).toHaveProperty('disabled', true);
      expect(await response(submit(batch(f)), 409)).toMatchObject({code: 'STATS_DISABLED'});
      const verified = await response(verify(f));
      expect(verified.verified).toBe(true);
      expect(verified).not.toHaveProperty('stats_version');
    } finally { lookup.mockRestore(); }
    expect(await response(verify(f))).toHaveProperty('stats_version', 1);
  });

  it('rechecks live human visibility for links, unlinks and group boundaries on every page', async () => {
    const f = await fixture();
    await response(submit(batch(f)));
    await raw`UPDATE sessions SET principal='test:stats' WHERE id=${f.id}`;
    await raw`INSERT INTO identities(principal, user_id, link_method) VALUES ('test:stats','other','admin')`;
    expect((await response(get(f.id, stranger))).events).toHaveLength(1);
    await raw`DELETE FROM identities WHERE principal='test:stats'`;
    await response(get(f.id, stranger, `?after=${key(1)}`), 403);
    await raw`UPDATE sessions SET class='group' WHERE id=${f.id}`;
    await response(get(f.id), 403);
    await response(submit(batch(f)), 403);
  });

  it('requires fresh verification for each new lease, role/content change and later receipt', async () => {
    const f = await fixture();
    const ended = lifecycle.POST(request('plugin/lifecycle', token, {...f.run, action: 'end'}));
    await response(ended);
    await response(submit(batch(f)), 409);
    const resumed = {...f, run: {...f.run, run_id: randomUUID()}};
    await response(start(resumed.run));
    expect(await response(submit(batch(resumed)), 409)).toMatchObject({code: 'STATS_UNVERIFIED'});
    await response(verify(resumed));
    await response(submit(batch(resumed)));
    await raw`UPDATE messages SET content='Edited by reviewer' WHERE id=${f.messageId}`;
    expect(await response(submit(batch(resumed)), 409)).toMatchObject({code: 'STATS_UNVERIFIED'});
    await raw`UPDATE messages SET content=${f.message.content} WHERE id=${f.messageId}`;
    await response(send({...resumed.run, fingerprint: f.fingerprint, messages: []}));
    await response(submit(batch(resumed)), 409);
    await response(verify(resumed));
    await raw`UPDATE session_writer_locks SET expires_at=now()-interval '1 second' WHERE session_id=${f.id}`;
    expect(await response(submit(batch(resumed)), 409)).toMatchObject({code: 'SESSION_LOCK_REQUIRED'});
  });

  it('rejects malformed, oversized and sensitive input without reflecting any extra fields', async () => {
    const f = await fixture();
    await response(submit('{'), 400);
    await response(submit(' '.repeat(STATS_BODY_BYTES + 1)), 413);
    const secret = 'private tool parameter';
    const rejected = await response(submit(batch(f, [{...event(f), args: secret}])), 400);
    expect(JSON.stringify(rejected)).not.toContain(secret);
    for (const query of ['?after=bad', '?after=', '?before=abc', `?after=${key(1)}&after=${key(2)}`]) {
      await response(get(f.id, owner, query), 400);
    }
    expect(await response(get(f.id))).toEqual({events: [], next: null});
  });

  it('accepts replays and enrichment, rolls back conflicts, and preserves zero-valued fields', async () => {
    const f = await fixture();
    const start_ms = 1_700_000_000_000;
    const first = {...event(f), kind: 'message', state: 'running', start_ms, usage: {input: 8, cached: 0}};
    const final = {...event(f), kind: 'message', end_ms: start_ms, usage: {output: 0, total: 8}};
    const tool = {...event(f, 2), kind: 'tool', tool: 'mcp', duration_ms: 2_678_400_000};
    expect(await response(submit(batch(f, [first, tool])))).toEqual({accepted: 2});
    await response(submit(batch(f, [final])));
    expect(await response(submit(batch(f, [first, tool])))).toEqual({accepted: 2});
    for (const change of [{usage: {input: 9}}, {state: 'failed'}, {key: key(4)}]) {
      expect(await response(submit(batch(f, [event(f, 3), {...final, ...change}])), 409))
        .toMatchObject({code: 'STATS_EVENT_CONFLICT'});
    }
    const page = await response(get(f.id));
    expect(page.events).toHaveLength(2);
    expect(page.events[0]).toMatchObject({
      state: 'complete', start_ms, end_ms: start_ms, usage: {input: 8, cached: 0, output: 0, total: 8},
    });
    expect(page.events[1]).toMatchObject({tool: 'mcp', duration_ms: 2_678_400_000});
    await raw.unsafe(readFileSync('drizzle/046_session_stats.sql', 'utf8'));
    expect(await response(get(f.id))).toEqual(page);
  });

  it('persists optional timing labels, rejects conflicting evidence and preserves labels on downgrade', async () => {
    const f = await fixture();
    const start_ms = 1_700_000_000_000, end_ms = start_ms + 250;
    const tool = (i: number) => ({...event(f, i), kind: 'tool', tool: 'other', start_ms});
    const old = [tool(1), tool(2), tool(3), {...tool(4), tool: 'write_stdin'}];
    await response(submit(batch(f, old)));
    const enhanced = [
      {...old[0], end_ms, tool: 'agent', action: 'agent_wait'},
      {...old[1], end_ms, tool: 'approval', action: 'user_wait'},
      {...old[2], end_ms, action: 'sleep'},
      {...old[3], end_ms, action: 'command_poll'},
      {...event(f, 5), start_ms, end_ms, action: 'turn_ttft'},
      {...event(f, 6), end_ms, action: 'compaction'},
    ];
    await response(submit(batch(f, enhanced)));
    await response(submit(batch(f, old)));
    const expected = enhanced.map(({message_key: _, ...e}) => ({...e, message_id: f.messageId}));
    expect((await response(get(f.id))).events).toEqual(expected);
    await response(submit(batch(f, [{...old[0], tool: 'mcp'}])), 409);
    await response(submit(batch(f, [{...enhanced[4], action: 'api_retry'}])), 409);
    await response(submit(batch(f, [{...enhanced[4], usage: {total: 1}}])), 400);
    await response(submit(batch(f, [{...enhanced[0], action: 'sleep'}])), 400);
    await expect(raw`UPDATE session_stats SET action='user_wait' WHERE session_id=${f.id} AND event_key=${key(1)}`)
      .rejects.toMatchObject({code: '23514'});
    await expect(raw`UPDATE session_stats SET input_tokens=1 WHERE session_id=${f.id} AND event_key=${key(5)}`)
      .rejects.toMatchObject({code: '23514'});
    await raw.unsafe(readFileSync('drizzle/048_session_stats_timing.sql', 'utf8'));
    expect((await response(get(f.id))).events).toEqual(expected);
  });

  it('serializes concurrent retries, keeps one terminal outcome, and isolates identical keys in other sessions', async () => {
    const f = await fixture();
    const other = await fixture();
    const running = {...event(f), kind: 'round', state: 'running', round_key: key(1)};
    const finals = ['complete', 'failed'].map(state => ({...running, state}));
    await Promise.all([response(submit(batch(f, [running]))), response(submit(batch(f, [running])))]);
    const raced = await Promise.all(finals.map(e => submit(batch(f, [e]))));
    expect(raced.map(r => r.status).sort()).toEqual([200, 409]);
    const winner = finals[raced.findIndex(r => r.status === 200)].state;
    await response(submit(batch(other)));
    expect((await response(get(f.id))).events).toMatchObject([{message_id: f.messageId, kind: 'round', state: winner}]);
    expect((await response(get(other.id))).events).toMatchObject([{message_id: other.messageId, kind: 'model'}]);
    const mismatched = {...event(f, 2), message_key: other.message.external_id};
    expect(await response(submit(batch(f, [mismatched])), 409)).toMatchObject({code: 'STATS_ANCHOR_NOT_FOUND'});
    // Even a malformed imported reference cannot make another session visible.
    await raw`UPDATE session_stats SET message_id=${other.messageId} WHERE session_id=${f.id}`;
    expect(await response(get(f.id))).toEqual({events: [], next: null});
    await response(submit(batch(f, [running])), 409);
  });

  it('reads imported message aliases, hides stale aliases and removes metrics with their anchor', async () => {
    const f = await fixture(false);
    await raw`UPDATE messages SET external_message_id=NULL WHERE id=${f.messageId}`;
    await raw`INSERT INTO message_sync_keys (session_id, external_id, message_id)
      VALUES (${f.id}, ${f.message.external_id}, ${f.messageId})`;
    await response(verify(f));
    await response(submit(batch(f)));
    expect((await response(get(f.id))).events).toMatchObject([{message_id: f.messageId}]);
    await raw`UPDATE message_sync_keys SET external_id=${key(90) + ':1'} WHERE session_id=${f.id}`;
    expect(await response(get(f.id))).toEqual({events: [], next: null});
    await response(submit(batch(f)), 409);
    await raw`DELETE FROM messages WHERE id=${f.messageId}`;
    expect(await raw`SELECT 1 FROM session_stats WHERE session_id=${f.id}`).toHaveLength(0);
    expect(await response(get(f.id))).toEqual({events: [], next: null});
    await response(submit(batch(f)), 409);
  });

  it('paginates in bytewise key order, excludes the cursor and never counts a hidden anchor', async () => {
    const f = await fixture();
    const events = Array.from({length: STATS_PAGE_SIZE}, (_, i) => event(f, i + 1));
    await response(submit(batch(f, events.slice().reverse())));
    expect((await response(get(f.id))).next).toBeNull();
    await response(submit(batch(f, [event(f, STATS_PAGE_SIZE + 1)])));
    const first = await response(get(f.id));
    expect(first.events.map((e: {key: string}) => e.key)).toEqual(events.map(e => e.key));
    expect(first.next).toBe(key(STATS_PAGE_SIZE));
    const last = await response(get(f.id, owner, `?after=${first.next}`));
    expect(last.next).toBeNull();
    expect(last.events).toMatchObject([{key: key(STATS_PAGE_SIZE + 1)}]);
    expect(await response(get(f.id, owner, `?after=${last.events[0].key}`))).toEqual({events: [], next: null});
    await raw`UPDATE session_stats SET message_key=${key(90) + ':2'}
      WHERE session_id=${f.id} AND event_key=${key(3)}`;
    const filtered = await response(get(f.id));
    expect(filtered.next).toBeNull();
    expect(filtered.events).toHaveLength(STATS_PAGE_SIZE);
    expect(filtered.events[2].key).toBe(key(4));
  });

  it('caps new records atomically without evicting earlier events or blocking valid retries', async () => {
    const f = await fixture();
    await raw`INSERT INTO session_stats(session_id, event_key, message_id, message_key, kind, state, sequence)
      SELECT ${f.id}, lpad(to_hex(i), 64, '0'), ${f.messageId}, ${f.message.external_id}, 'model', 'complete', i
      FROM generate_series(1, ${STATS_SESSION_LIMIT}::integer) AS series(i)`;
    await response(submit(batch(f)));
    expect(await response(submit(batch(f, [event(f), event(f, STATS_SESSION_LIMIT + 1)])), 409))
      .toMatchObject({code: 'STATS_SESSION_LIMIT'});
    const [{size}] = await raw`SELECT count(*)::int AS size FROM session_stats WHERE session_id=${f.id}`;
    expect(size).toBe(STATS_SESSION_LIMIT);
  }, 20000);
});
