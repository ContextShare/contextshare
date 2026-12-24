import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import postgres from 'postgres';

const base = process.env.PCP_TEST_DATABASE_URL;
const enabled = Boolean(base && /test/i.test(new URL(base).pathname));
const subscriptions = ['session.connection_lost', 'session.completed', 'task.created', 'task.renamed', 'task.updated', 'task.moved'];

describe.skipIf(!enabled)('Bark notifications (PostgreSQL)', () => {
  let raw: ReturnType<typeof postgres>;
  type Login = { sessionValue: string; csrfValue: string };
  let owner: Login, other: Login;
  let settings: typeof import('../src/app/api/v1/notifications/route');
  let plugin: typeof import('../src/app/api/v1/plugin/presence/route');
  let checkin: typeof import('../src/app/api/v1/plugin/check-in/route');
  let enroll: typeof import('../src/app/api/v1/plugin-instances/route');
  let presence: typeof import('../src/app/api/v1/presence/route');
  let delivery: typeof import('../src/lib/notification-dispatch');
  let authorize: typeof import('../src/lib/bark').authorizeNotificationWorker;
  const secret = 'notification-test-instance-secret-only';
  const deviceKey = 'bark-test-device-key';

  function request(method: string, auth?: Login | string, body?: object, csrf = true) {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (typeof auth === 'string') headers.set('Authorization', `Bearer ${auth}`);
    else if (auth) {
      headers.set('Cookie', `__Host-pcp_session=${auth.sessionValue}`);
      if (csrf) headers.set('X-PCP-CSRF', auth.csrfValue);
    }
    return new NextRequest('https://pcp.test/', { method, headers, body: body ? JSON.stringify(body) : undefined });
  }

  beforeAll(async () => {
    const root = new URL(base!);
    const name = `${root.pathname.slice(1)}_notifications`;
    const admin = postgres(root.toString(), { onnotice: () => {} });
    await admin`DROP DATABASE IF EXISTS ${admin(name)} WITH (FORCE)`;
    await admin`CREATE DATABASE ${admin(name)}`;
    await admin.end();
    root.pathname = `/${name}`;
    process.env.DATABASE_URL = root.toString();
    process.env.PCP_INSTANCE_SECRET = secret;
    raw = postgres(root.toString(), { onnotice: () => {} });
    // Exercise the setup path first, then the Docker/production bootstrap path.
    const { ensureDatabaseSchema } = await import('../src/lib/setup-schema');
    await ensureDatabaseSchema();
    execFileSync('node', ['scripts/deploy-init.js'], { env: { ...process.env, PCP_ADMIN_TOKEN: 'x'.repeat(40) }, stdio: 'pipe' });
    await raw`INSERT INTO users (id, oidc_issuer, oidc_sub, display_name)
      VALUES ('owner', 'https://idp.test', 'owner', 'Owner'), ('other', 'https://idp.test', 'other', 'Other')`;
    const { createWebSession } = await import('../src/lib/web-session');
    [owner, other] = await Promise.all([createWebSession('owner'), createWebSession('other')]);
    settings = await import('../src/app/api/v1/notifications/route');
    enroll = await import('../src/app/api/v1/plugin-instances/route');
    checkin = await import('../src/app/api/v1/plugin/check-in/route');
    plugin = await import('../src/app/api/v1/plugin/presence/route');
    presence = await import('../src/app/api/v1/presence/route');
    delivery = await import('../src/lib/notification-dispatch');
    ({ authorizeNotificationWorker: authorize } = await import('../src/lib/bark'));
  }, 30_000);

  afterAll(async () => { await raw?.end(); });

  it('stores encrypted user preferences behind login and CSRF', async () => {
    expect((await settings.GET(request('GET'))).status).toBe(401);
    expect((await settings.PUT(request('PUT', owner, { device_key: deviceKey, subscriptions }, false))).status).toBe(403);
    expect(await (await settings.PUT(request('PUT', owner, { device_key: deviceKey, subscriptions }))).json()).toEqual({ configured: true, subscriptions });
    expect(await (await settings.GET(request('GET', other))).json()).toEqual({ configured: false, subscriptions: [] });
    expect((await raw`SELECT bark_key FROM notification_settings WHERE user_id = 'owner'`)[0].bark_key).not.toContain(deviceKey);
    await settings.PUT(request('PUT', other, { device_key: 'different-device-key', subscriptions }));
    expect(authorize(`Bearer ${'0'.repeat(64)}`)).toBe(false);
    expect(authorize(`Bearer ${createHmac('sha256', secret).update('pcp:notification-worker:v1').digest('hex')}`)).toBe(true);
  });

  it('records actual task changes atomically and enforces access before sending', async () => {
    await raw`INSERT INTO topics (id, title) VALUES ('topic', 'Test category')`;
    await raw`INSERT INTO tasks (id, title, owner_user_id) VALUES ('task', 'Original', 'owner')`;
    await raw`UPDATE tasks SET title = 'Secret task', topic_id = 'topic', priority = 2,
      due_at = now(), completed = true WHERE id = 'task'`;
    await raw`UPDATE tasks SET title = title, position = 9 WHERE id = 'task'`;
    await expect(raw.begin(async tx => {
      await tx`UPDATE tasks SET title = 'Rollback' WHERE id = 'task'`;
      throw new Error('rollback');
    })).rejects.toThrow('rollback');
    const queue = await raw`SELECT kind, user_id, fields FROM notification_deliveries ORDER BY id`;
    expect(queue.map(row => row.kind)).toEqual(['task.created', 'task.renamed', 'task.moved', 'task.updated']);
    expect(queue.every(row => row.user_id === 'owner')).toBe(true);
    expect(queue[3].fields).toEqual(['deadline', 'importance', 'stage']);
    // Race two dispatchers. Each row is claimed once and sends with the owner's key.
    const sent: string[][] = [];
    const send = async (...args: string[]) => { sent.push(args); return 'sent' as const; };
    expect((await Promise.all([delivery.dispatchNotifications(send), delivery.dispatchNotifications(send)])).reduce((a, b) => a + b)).toBe(4);
    expect(sent).toHaveLength(4);
    expect(sent.every(([key, , body]) => key === deviceKey && body.startsWith('Secret task'))).toBe(true);
    await raw`UPDATE tasks SET description = 'Changed' WHERE id = 'task'`;
    await raw`UPDATE tasks SET owner_user_id = 'other' WHERE id = 'task'`;
    await delivery.dispatchNotifications(send);
    expect(sent).toHaveLength(4);
  });

  it('accepts only bound sessions, reports local status and deduplicates loss and completion', async () => {
    const native = randomUUID(), run = randomUUID();
    const config = { schema_version: 1, sync_enabled: true, poll_seconds: 30 };
    await raw`INSERT INTO sessions (id, title, owner_user_id, external_key) VALUES ('session', 'Local session', 'owner', ${`device:codex:${native}`})`;
    const registered = await enroll.POST(request('POST', owner, { label: 'Test device', device_id: 'device', config, purpose:'upload', session_id:'session', expires_in:'24h' }));
    expect(registered.status).toBe(201);
    const { token } = await registered.json();
    const report = (lease: { run: string; start: boolean; state: string; activity?: string }, completions: string[] = []) =>
      plugin.POST(request('POST', token, { native_id: native, lease, completions, source_fingerprint: 'b'.repeat(64) }));
    expect((await plugin.POST(request('POST', token, { native_id: randomUUID(), completions: ['turn'] }))).status).toBe(404);
    expect((await report({ run, start: true, state: 'synced', activity: 'working' })).status).toBe(200);
    const snapshot = async (login = owner) => (await presence.GET(request('GET', login))).json();
    expect((await snapshot()).connection.session).toBe('working');
    expect((await snapshot()).sessions.session).toBe('problem'); // No matching sync receipt.
    expect((await snapshot(other)).connection.session).toBeUndefined();
    expect((await snapshot(other)).leases).toEqual([]);
    await raw`UPDATE site_settings SET cutoff_seconds=60, refresh_seconds=3 WHERE id=1`;
    expect(await (await report({ run, start: false, state: 'synced', activity: 'working' })).json())
      .toEqual({ lease_accepted: true, cutoffSeconds: 60 });
    await raw`UPDATE session_presence SET seen_at=now()-interval '31 seconds' WHERE session_id='session'`;
    expect(await snapshot()).toMatchObject({ cutoffSeconds: 60, refreshSeconds: 3, connection: { session: 'working' } });
    await delivery.expireSessionConnections();
    expect(await raw`SELECT id FROM notification_deliveries WHERE kind='session.connection_lost'`).toHaveLength(0);
    await raw`UPDATE site_settings SET cutoff_seconds=30, refresh_seconds=5 WHERE id=1`;
    expect(await snapshot()).toMatchObject({ cutoffSeconds: 30, refreshSeconds: 5, connection: { session: 'lost' }, leases: [] });
    expect(await (await report({ run, start: false, state: 'synced', activity: 'working' })).json())
      .toEqual({ lease_accepted: true, cutoffSeconds: 30 });
    expect((await snapshot()).connection.session).toBe('working');
    await report({ run, start: false, state: 'unsynced', activity: 'idle' }, ['turn-1']);
    await report({ run, start: false, state: 'unsynced', activity: 'idle' }, ['turn-1']);
    expect((await snapshot()).connection.session).toBe('idle');
    await raw`INSERT INTO session_presence (session_id, reporter, run_id, state) VALUES ('session', 'opencode', ${randomUUID()}, 'synced')`;
    await raw`UPDATE session_presence SET seen_at = now() - interval '31 seconds' WHERE reporter = 'codex'`;
    await delivery.expireSessionConnections();
    expect((await snapshot()).connection.session).toBe('connected');
    await raw`UPDATE session_presence SET seen_at = now() - interval '31 seconds' WHERE reporter = 'opencode'`;
    await Promise.all([delivery.expireSessionConnections(), delivery.expireSessionConnections()]);
    expect((await snapshot()).connection.session).toBe('lost');
    expect((await raw`SELECT kind, user_id FROM notification_deliveries ORDER BY id`)).toEqual([
      { kind: 'session.completed', user_id: 'owner' }, { kind: 'session.connection_lost', user_id: 'owner' },
    ]);
    await raw`DELETE FROM session_presence WHERE reporter = 'opencode'`;
    await report({ run, start: false, state: 'closed' });
    expect((await snapshot()).connection.session).toBe('closed');
    expect(await (await report({ run, start: true, state: 'unsynced' })).json()).toEqual({ lease_accepted: false, cutoffSeconds: 30 });
    await delivery.expireSessionConnections();
    expect((await raw`SELECT id FROM notification_deliveries`).length).toBe(2);
    expect((await settings.DELETE(request('DELETE', owner))).status).toBe(200);
    expect((await raw`SELECT id FROM notification_deliveries`).length).toBe(0);
  });

  it('refreshes visible recordings without a heartbeat and invalidates incremental reads on correction', async () => {
    const { GET: review } = await import('../src/app/api/v1/sessions/[id]/review/route');
    const { GET: catalog } = await import('../src/app/api/v1/sessions/route');
    const read = (login: Login, after = 0, cursor = '') => {
      const query = new URLSearchParams({ after: String(after), cursor });
      return review(new NextRequest('https://pcp.test/review?' + query, {
        headers: request('GET', login).headers,
      }), { params: { id: 'recording' } });
    };
    const revisions = async (login: Login) => {
      const response = await presence.GET(request('GET', login));
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toContain('no-store');
      return {
        sessions: response.headers.get('X-PCP-Sessions-Revision'),
        tasks: response.headers.get('X-PCP-Tasks-Revision'),
      };
    };
    const start = await revisions(owner);
    const hidden = await revisions(other);
    await raw`INSERT INTO tasks (id, title, owner_user_id) VALUES ('live-task', 'Live task', 'owner')`;
    await raw`INSERT INTO sessions (id, title, task_id, owner_user_id, last_message_at)
      VALUES ('recording', 'Live recording', 'live-task', 'owner', now())`;
    await raw`INSERT INTO messages (id, session_id, ordinal, role, content, observed_at)
      VALUES ('first', 'recording', 1, 'user', 'Input', now())`;
    const first = await revisions(owner);
    expect(first.sessions).not.toEqual(start.sessions);
    expect(first.tasks).not.toEqual(start.tasks);
    const response = await read(owner);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    const snapshot = await response.json();
    expect(snapshot).toMatchObject({ append: false, messages: [{ id: 'first' }] });
    expect(snapshot.cursor).toMatch(/^[a-f0-9]{64}$/);
    await raw`INSERT INTO messages (id, session_id, ordinal, role, content, observed_at)
      VALUES ('second', 'recording', 2, 'assistant', 'Response', now())`;
    await raw`UPDATE sessions SET last_message_at = last_message_at + interval '1 second' WHERE id = 'recording'`;
    const appended = await revisions(owner);
    expect(appended.sessions).not.toEqual(first.sessions);
    expect(await revisions(other)).toEqual(hidden);
    const next = await (await read(owner, 1, snapshot.cursor)).json();
    expect(next).toMatchObject({ append: true, messages: [{ id: 'second' }] });
    expect(await (await read(owner, 2, next.cursor)).json()).toMatchObject({ append: true, messages: [] });
    expect((await read(other, 2, next.cursor)).status).toBe(403);
    await raw`INSERT INTO session_presence (session_id, reporter, run_id, state)
      VALUES ('recording', 'codex', ${randomUUID()}, 'synced')`;
    expect(await revisions(owner)).toEqual(appended);
    await raw`UPDATE messages SET content = 'Corrected' WHERE id = 'first'`;
    const edited = await revisions(owner);
    expect(edited.sessions).not.toEqual(appended.sessions);
    const rows = (await (await catalog(request('GET', owner))).json()).sessions;
    expect(rows.find((row: { id: string }) => row.id === 'recording').review_generation).toBeGreaterThan(0);
    const replacement = await (await read(owner, 2, next.cursor)).json();
    expect(replacement).toMatchObject({ append: false, messages: [{ content: 'Corrected' }, { id: 'second' }] });
    await raw`DELETE FROM messages WHERE id = 'first'`;
    expect((await revisions(owner)).sessions).not.toEqual(edited.sessions);
    expect(await (await read(owner, 2, replacement.cursor)).json()).toMatchObject({ append: false, messages: [{ id: 'second' }] });
    expect(await revisions(other)).toEqual(hidden);
    await raw`UPDATE sessions SET owner_user_id = 'other' WHERE id = 'recording'`;
    expect((await read(owner, 2, next.cursor)).status).toBe(403);
    expect((await revisions(owner)).sessions).toEqual(start.sessions);
  });

  it('marks outdated plugin instances and queues one release notification per version', async () => {
    const devices = await import('../src/app/api/v1/notifications/devices/route');
    const config = { schema_version: 1, sync_enabled: true, poll_seconds: 30 };
    const token = 'pcpi_' + 'a'.repeat(64);
    await raw`INSERT INTO plugin_instances (id, owner_user_id, device_id, label, token_hash, desired_config, credential_expires_at)
      VALUES ('pin_old','owner','old-codex','Old Codex',${createHash('sha256').update(token).digest('hex')},${raw.json(config)},now()+interval '1 day')`;
    const report = { protocol: 1, plugin_version: '0.4.3', agent_version: 'fixture', platform: 'linux',
      capabilities: [], applied_revision: 1, config_state: 'applied', effective_model: null, diagnostics: [] };
    const first = await checkin.POST(request('POST', token, report));
    expect(first.status).toBe(200);
    const checkinResult = await first.json();
    expect(checkinResult.release.update_available).toBe(true);
    const availableVersion = checkinResult.release.version;
    expect(await raw`SELECT * FROM plugin_update_notifications`).toHaveLength(0);
    for (const [login, nickname] of [[owner, 'phone'], [owner, 'tablet'], [other, 'outsider']] as const) {
      expect((await devices.POST(request('POST', login, { nickname, device_key: `fixture-${nickname}`, subscriptions: ['plugin.outdated'] }))).status).toBe(201);
    }
    await raw`INSERT INTO plugin_update_notifications VALUES ('pin_old','0.1.0')`;
    const poll = (plugin_version = report.plugin_version) => checkin.POST(request('POST', token, { ...report, plugin_version }));
    await Promise.all([poll(), poll()]);
    const queue = await raw`SELECT user_id, object_id, event_id FROM notification_deliveries WHERE kind = 'plugin.outdated'`;
    expect(queue).toHaveLength(2);
    expect(queue.every(row => row.user_id === 'owner' && row.object_id === 'pin_old' && row.event_id === queue[0].event_id)).toBe(true);
    const listed = await (await enroll.GET(request('GET', owner))).json();
    expect(listed.instances.find((row: { device_id: string }) => row.device_id === 'old-codex').outdated).toBe(true);
    const sent: string[][] = [];
    expect(await delivery.dispatchNotifications(async (...args: string[]) => { sent.push(args); return 'retry' as const; })).toBe(2);
    expect(sent.map(args => args[0]).sort()).toEqual(['fixture-phone','fixture-tablet']);
    expect(sent[0][2]).toContain('Old Codex');
    expect(sent[0][2]).toContain(`Installed: 0.4.3 · Available: ${availableVersion}`);
    expect(sent[0][2]).toContain(checkinResult.release.url);
    await poll();
    expect((await (await poll(availableVersion)).json()).release.update_available).toBe(false);
    await raw`UPDATE notification_deliveries SET available_at = now()`;
    expect(await delivery.dispatchNotifications(async () => { throw Error('obsolete push'); })).toBe(2);
    expect(await raw`SELECT id FROM notification_history WHERE event_id = ${queue[0].event_id} AND status = 'skipped'`).toHaveLength(2);
    await poll();
    expect(await raw`SELECT id FROM notification_deliveries WHERE kind='session.connection_lost'`).toHaveLength(0);
  });
});
