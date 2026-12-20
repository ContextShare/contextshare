import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import type { SmtpConnection } from '../src/lib/notifications/smtp-config';
import type { NotificationHistoryGroup, NotificationInbox, NotificationsProviders } from '../src/lib/notification-types';

const base = process.env.PCP_TEST_DATABASE_URL;
const url = base ? new URL(base) : undefined;
const enabled = url && /test/i.test(url.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(url.hostname)
);
type Login = {sessionValue: string; csrfValue: string};
type History = {history: NotificationHistoryGroup[]; next_cursor: string | null};
const send = vi.hoisted(() => ({
  smtp: vi.fn<typeof import('../src/lib/notifications/smtp').sendSmtp>(),
  bark: vi.fn<typeof import('../src/lib/bark').sendBark>(),
}));
vi.mock('../src/lib/notifications/smtp', async () => ({
  ...await vi.importActual<typeof import('../src/lib/notifications/smtp')>('../src/lib/notifications/smtp'),
  sendSmtp: send.smtp,
}));
vi.mock('../src/lib/bark', async () => ({
  ...await vi.importActual<typeof import('../src/lib/bark')>('../src/lib/bark'),
  sendBark: send.bark,
}));

const address = 'inbox@example.test';
const connection: SmtpConnection = {
  host: 'smtp.example.test', port: 587, tls: 'starttls', username: 'synthetic_account',
  password: 'synthetic_password', sender: 'sender@example.test',
};
function request(method: string, login?: Login | string, body?: object, query = '') {
  const headers = new Headers({'content-type': 'application/json'});
  if (typeof login === 'string') headers.set('authorization', 'Bearer ' + login);
  else if (login) {
    headers.set('cookie', '__Host-pcp_session=' + login.sessionValue);
    headers.set('x-pcp-csrf', login.csrfValue);
  }
  return new NextRequest('https://pcp.test/api/v1/notifications' + query, {
    method, headers, body: body && JSON.stringify(body),
  });
}

async function response<T>(pending: Promise<Response>, status = 200): Promise<T> {
  const result = await pending;
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  const value = await result.json();
  expect(result.status, value.code).toBe(status);
  return value;
}

describe.skipIf(!enabled)('Personal notification providers (PostgreSQL)', () => {
  let db: ReturnType<typeof postgres>;
  let owner: Login, other: Login;
  let providers: typeof import('../src/app/api/v1/notifications/providers/route');
  let testMail: typeof import('../src/app/api/v1/notifications/providers/test/route');
  let verify: typeof import('../src/app/api/v1/notifications/providers/verify/route');
  let inbox: typeof import('../src/app/api/v1/notifications/inbox/route');
  let history: typeof import('../src/app/api/v1/notifications/history/route');
  let devices: typeof import('../src/app/api/v1/notifications/devices/route');
  let device: typeof import('../src/app/api/v1/notifications/devices/[id]/route');
  let barkTest: typeof import('../src/app/api/v1/notifications/devices/[id]/test/route');
  let legacy: typeof import('../src/app/api/v1/notifications/route');
  let dispatch: typeof import('../src/lib/notification-dispatch').dispatchNotifications;
  const database = 'pcp_test_providers_' + randomUUID().replaceAll('-', '');
  let created = false;
  beforeAll(async () => {
    if (!url || !enabled) throw new Error('Notification tests require a disposable PostgreSQL test database.');
    const admin = postgres(url.toString(), {max: 1});
    try {
      await admin.unsafe('CREATE DATABASE "' + database + '"');
      created = true;
    } finally { await admin.end(); }
    url.pathname = '/' + database;
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '0');
    db = postgres(url.toString(), {onnotice() {}});
    const {ensureDatabaseSchema} = await import('../src/lib/setup-schema');
    await ensureDatabaseSchema();
    await db`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,email,is_admin) VALUES
      ('owner','https://example.test','owner','Owner',${address},false),
      ('other','https://example.test','admin','Other',NULL,true)`;
    const {createWebSession} = await import('../src/lib/web-session');
    owner = await createWebSession('owner');
    other = await createWebSession('other');
    providers = await import('../src/app/api/v1/notifications/providers/route');
    testMail = await import('../src/app/api/v1/notifications/providers/test/route');
    verify = await import('../src/app/api/v1/notifications/providers/verify/route');
    inbox = await import('../src/app/api/v1/notifications/inbox/route');
    history = await import('../src/app/api/v1/notifications/history/route');
    devices = await import('../src/app/api/v1/notifications/devices/route');
    device = await import('../src/app/api/v1/notifications/devices/[id]/route');
    barkTest = await import('../src/app/api/v1/notifications/devices/[id]/test/route');
    legacy = await import('../src/app/api/v1/notifications/route');
    ({dispatchNotifications: dispatch} = await import('../src/lib/notification-dispatch'));
  }, 30000);

  beforeEach(async () => {
    vi.stubEnv('PCP_SMTP_ALLOWED_HOSTS', connection.host);
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    send.smtp.mockReset().mockResolvedValue('sent');
    send.bark.mockReset().mockResolvedValue('sent');
    await db`TRUNCATE notification_settings,notification_smtp_rate,notification_deliveries,
      notification_inbox,notification_history,notification_runtime`;
    await db`DELETE FROM tasks`;
    await db`UPDATE users SET email=${address}, groups_json='[]', is_admin=false WHERE id='owner'`;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await db?.end();
    if (!created || !base) return;
    const admin = postgres(base, {max: 1});
    try { await admin.unsafe('DROP DATABASE "' + database + '" WITH (FORCE)'); }
    finally { await admin.end(); }
  });
  const read = (login = owner) => response<NotificationsProviders>(providers.GET(request('GET', login)));
  const events = (query = '', login = owner) => response<NotificationInbox>(inbox.GET(request('GET', login, undefined, query)));
  const activity = (query = '', login = owner) => response<History>(history.GET(
    request('GET', login, undefined, '?group_by=event' + query)));
  const web = (subscriptions: string[], login = owner) => response(providers.PUT(request('PUT', login, {provider:'web', subscriptions})));
  const email = (enabled: boolean, config?: SmtpConnection, subscriptions = ['task.created'], login = owner) =>
    providers.PUT(request('PUT', login, {provider:'smtp', enabled, connection:config, subscriptions}));
  const test = (login = owner) => testMail.POST(request('POST', login, {provider:'smtp'}));
  const confirm = (code: string, login = owner) => verify.POST(request('POST', login, {code}));
  const remove = () => providers.DELETE(request('DELETE', owner, undefined, '?provider=smtp'));
  const mark = (change: object, login = owner) => inbox.PATCH(request('PATCH', login, change));
  const bark = (subscriptions: string[], login = owner) => response<{device:{id:string}}>(devices.POST(request('POST', login,
    {nickname:'Phone', device_key:'synthetic-device-key', subscriptions})), 201);
  const create = (id: string, title = 'Test task', ownerId = 'owner') =>
    db`INSERT INTO tasks(id,title,owner_user_id) VALUES(${id},${title},${ownerId})`;
  const unlock = () => db`UPDATE notification_smtp_rate SET last_test_at=now()-interval '2 minutes'`;
  async function challenge() {
    expect(await response(test())).toEqual({ok:true, verification_required:true});
    const calls = send.smtp.mock.calls;
    const code = /\b(\d{6})\b/.exec(calls.at(-1)![3])?.[1];
    expect(code).toBeDefined();
    return code!;
  }
  async function enroll() {
    await response(email(false, connection));
    await response(confirm(await challenge()));
    await response(email(true));
    send.smtp.mockClear();
  }

  it('requires a personal login, current group and CSRF for every new write', async () => {
    for (const get of [providers.GET, inbox.GET, history.GET]) {
      await response(get(request('GET')), 401);
      await response(get(request('GET', 'pcpi_' + 'a'.repeat(64))), 401);
    }
    const stale = {...owner, csrfValue: other.csrfValue};
    await response(providers.PUT(request('PUT', stale, {provider:'web', subscriptions:[]})), 403);
    await response(providers.DELETE(request('DELETE', stale, undefined, '?provider=smtp')), 403);
    await response(mark({all:true}, stale), 403);
    await response(test(stale), 403);
    await response(confirm('000000', stale), 403);
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', 'members');
    await response(providers.GET(request('GET', owner)), 403);
    await response(inbox.GET(request('GET', owner)), 403);
    expect((await read(other)).smtp.account_email_available).toBe(false);
    await db`UPDATE users SET groups_json='["members"]' WHERE id='owner'`;
    expect(await read()).toMatchObject({web:{subscriptions:[]}, bark:{devices:[]}, smtp:{configured:false}});
    expect(send.smtp).not.toHaveBeenCalled();
    expect(send.bark).not.toHaveBeenCalled();
  });

  it('rejects unsupported events, oversized requests, invalid cursors and arbitrary test recipients', async () => {
    for (const body of [{provider:'other', subscriptions:[]}, {provider:'web', subscriptions:['unknown']},
      {provider:'web', subscriptions:['a'.repeat(17 * 1024)]}, {provider:'web', subscriptions:[], user_id:'other'},
      {provider:'smtp', enabled:false, subscriptions:[], connection:{...connection, host:'127.0.0.1'}}]) {
      await response(providers.PUT(request('PUT', owner, body)), 400);
    }
    for (const query of ['?before=0', '?before=9223372036854775808', '?before=3&before=4', '?limit=51', '?limit=1.5']) {
      for (const get of [inbox.GET, history.GET]) await response(get(request('GET', owner, undefined, query)), 400);
    }
    await response(mark({all:true, id:'1'}), 400);
    await response(mark({read:true, id:'0'}), 400);
    await response(testMail.POST(request('POST', owner, {provider:'smtp', to:'other@example.test'})), 400);
    await response(providers.DELETE(request('DELETE', owner, undefined, '?provider=web')), 400);
    expect(await db`SELECT 1 FROM notification_settings`).toHaveLength(0);
    expect(send.smtp).not.toHaveBeenCalled();
  });

  it('keeps web, SMTP and Bark registrations independent, including legacy routes and migration replays', async () => {
    await web(['task.created', 'task.created']);
    await response(email(false, connection));
    await response(legacy.PUT(request('PUT', owner, {device_key:'legacy-device-key', subscriptions:['task.created']})));
    await create('before');
    await dispatch();
    await create('after');
    const snapshot = async () => [
      await db`SELECT * FROM notification_settings ORDER BY id`, await db`SELECT * FROM notification_inbox ORDER BY event_id`,
      await db`SELECT * FROM notification_deliveries ORDER BY id`, await db`SELECT * FROM notification_history ORDER BY id`,
    ];
    const previous = await snapshot();
    const migration = readFileSync('drizzle/052_notification_providers.sql', 'utf8');
    await db.unsafe(migration);
    await db.unsafe(migration);
    expect(await snapshot()).toEqual(previous);
    expect(JSON.stringify(previous[0])).not.toContain(connection.password);
    const view = await read();
    expect(view.web.subscriptions).toEqual(['task.created']);
    expect(view.smtp).toMatchObject({configured:true, enabled:false, verified:false});
    expect(view.bark.devices.map(row => row.id)).toEqual(['legacy']);
    for (const secret of [address, connection.username, connection.password, connection.sender, 'legacy-device-key']) {
      expect(JSON.stringify(view)).not.toContain(secret);
    }
    expect(await response(devices.GET(request('GET', owner)))).toEqual({devices:view.bark.devices});
    for (const id of ['smtp','web']) {
      await response(device.DELETE(request('DELETE', owner), {params:{id}}), 404);
      await response(device.PUT(request('PUT', owner, {nickname:'Try', subscriptions:[]}), {params:{id}}), 404);
      await response(barkTest.POST(request('POST', owner), {params:{id}}), 404);
    }
    await response(legacy.DELETE(request('DELETE', owner)));
    expect(await read()).toMatchObject({bark:{devices:[]}, smtp:{configured:true}, web:view.web});
    expect(await db`SELECT 1 FROM notification_deliveries`).toHaveLength(0);
    expect(await db`SELECT 1 FROM notification_inbox`).toHaveLength(2);
    expect(send.bark).toHaveBeenCalledTimes(1);
    expect(send.smtp).not.toHaveBeenCalled();
  });

  it('paginates inbox references and scopes read receipts, counts and titles to the current owner', async () => {
    await web(['task.created','task.renamed']);
    await web(['task.created'], other);
    await bark(['task.created'], other);
    await create('first', 'Private title');
    await create('second', 'Project token=private_value pcpi_' + 'a'.repeat(64));
    await create('third', 'Other title', 'other');
    await expect(db.begin(async tx => {
      await tx`UPDATE tasks SET title='Never committed' WHERE id='first'`;
      throw new Error('rollback');
    })).rejects.toThrow('rollback');
    const first = await events('?limit=1');
    expect(first).toMatchObject({unread:2, items:[{href:'/tasks/second', kind:'task.created', read_at:null}]});
    expect(first.items[0].body).toContain('<REDACTED>');
    expect(first.items[0].body).not.toContain('private_value');
    expect(first.items[0].body).not.toContain('pcpi_');
    expect(first.next_cursor).toBe(first.items[0].id);
    const previous = await events('?limit=1&before=' + first.next_cursor);
    expect(previous).toMatchObject({unread:2, items:[{href:'/tasks/first'}], next_cursor:null});
    expect(await events('?before=' + previous.items[0].id)).toEqual({unread:2, items:[], next_cursor:null});
    const id = first.items[0].id;
    await response(mark({id, read:true}, other), 404);
    await response(mark({id, read:true}));
    const stamp = (await events()).items[0].read_at;
    expect(stamp).toBeTruthy();
    await response(mark({id, read:true}));
    expect((await events()).items[0].read_at).toBe(stamp);
    expect((await events()).unread).toBe(1);
    await response(mark({id, read:false}));
    expect((await events()).unread).toBe(2);
    await db`UPDATE tasks SET owner_user_id='other' WHERE id='first'`;
    expect(await events()).toMatchObject({unread:1, items:[{id}]});
    await response(mark({id:previous.items[0].id, read:true}), 404);
    await response(mark({all:true}));
    expect((await events()).unread).toBe(0);
    expect(await events('',other)).toMatchObject({unread:1, items:[{href:'/tasks/third'}]});
    expect(await db`SELECT object_id FROM notification_inbox WHERE read_at IS NULL ORDER BY object_id`)
      .toEqual([{object_id:'first'}, {object_id:'third'}]);
    expect(await db`SELECT object_id FROM notification_deliveries`).toEqual([{object_id:'third'}]);
    await web([]);
    await create('unsubscribed');
    expect((await events()).items).toHaveLength(1);
  });

  it('requires a one-time verification of the signed-in recipient before opt-in and records no code or password', async () => {
    await response(email(true, connection), 409);
    await response(email(false, connection));
    await response(email(true), 409);
    expect(send.smtp).not.toHaveBeenCalled();
    await create('before');
    expect(await dispatch()).toBe(0);
    const code = await challenge();
    expect(send.smtp).toHaveBeenCalledWith(connection, address, 'Verify PCP email notifications', expect.stringContaining(code));
    await response(test(), 429);
    await response(confirm(code, other), 400);
    const [entry] = await db`SELECT challenge_hash,challenge_attempts FROM notification_settings WHERE provider='smtp'`;
    expect(entry.challenge_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(entry.challenge_attempts).toBe(0);
    const delivered = (await activity()).history[0].attempts[0];
    expect(delivered).toMatchObject({status:'sent', provider:'smtp', device_id:'smtp', kind:'notification.test'});
    expect(delivered.body).not.toContain(code);
    expect(JSON.stringify(delivered)).not.toContain(connection.password);
    expect(JSON.stringify(delivered)).not.toContain(address);
    await response(confirm(code));
    await response(confirm(code), 400);
    expect((await read()).smtp).toMatchObject({verified:true, enabled:false});
    await response(email(true));
    expect((await read()).smtp).toMatchObject({verified:true, enabled:true});
    await unlock();
    expect(await response(test())).toEqual({ok:true, verification_required:false});
    expect(send.smtp).toHaveBeenCalledTimes(2);
    await response(remove());
    await response(email(false, connection));
    await response(test(), 429);
    await response(confirm(code), 400);
    await response(email(true), 409);
  });

  it('limits wrong guesses, expires old codes and invalidates a rotated connection even after successful delivery', async () => {
    await response(email(false, connection));
    const first = await challenge();
    const wrong = first === '123456' ? '654321' : '123456';
    await Promise.all(Array.from({length:5}, () => response(confirm(wrong), 400)));
    await response(confirm(first), 400);
    await unlock();
    const expired = await challenge();
    await db`UPDATE notification_settings SET challenge_expires=clock_timestamp()-interval '1 second'`;
    await response(confirm(expired), 400);
    await unlock();
    const previous = await challenge();
    await response(email(false, {...connection, password:'changed-app-password'}));
    await response(confirm(previous), 400);
    await unlock();
    send.smtp.mockImplementationOnce(async () => {
      // A provider response may arrive after another browser saves a new credential.
      await response(email(false, connection));
      return 'sent' as const;
    });
    await response(test(), 409);
    expect(await db`SELECT challenge_hash FROM notification_settings`).toEqual([{challenge_hash:null}]);
    await unlock();
    send.smtp.mockResolvedValueOnce('auth');
    await response(test(), 502);
    expect((await activity()).history[0].attempts[0]).toMatchObject({status:'failed', provider:'smtp'});
    await response(email(true), 409);
    await response(test(other), 409);
  });

  it('fans out once to enabled destinations and groups pending and retry history under the same event', async () => {
    await enroll();
    await web(['task.created']);
    const {device: phone} = await bark(['task.created']);
    await bark(['session.completed']);
    await create('first','Visible task token=private_value');
    const [entry] = (await events()).items;
    const before = await activity('&limit=1');
    expect(before.history[0].event_id).toBe(entry.id);
    expect(before.history[0].attempts.map(row => row.status)).toEqual(['queued','queued']);
    expect(before.next_cursor).toBe(entry.id);
    const older = await activity('&limit=1&before=' + entry.id);
    expect(older.history[0].attempts[0].kind).toBe('notification.test');
    expect(older.next_cursor).toBeNull();
    send.smtp.mockResolvedValueOnce('retry');
    expect((await Promise.all([dispatch(),dispatch()])).reduce((a,b) => a+b)).toBe(2);
    expect(send.bark).toHaveBeenCalledTimes(1);
    expect(send.smtp).toHaveBeenCalledTimes(1);
    expect(send.bark.mock.calls[0][0]).toBe('synthetic-device-key');
    expect(send.smtp.mock.calls[0][1]).toBe(address);
    expect(send.smtp.mock.calls[0][3]).not.toContain('private_value');
    expect(send.bark.mock.calls[0][2]).not.toContain('private_value');
    const attempts = (await activity()).history[0].attempts;
    expect(attempts).toHaveLength(2);
    expect(attempts).toEqual(expect.arrayContaining([
      expect.objectContaining({device_id:phone.id, status:'sent', provider:'bark'}),
      expect.objectContaining({device_id:'smtp', status:'retrying', provider:'smtp'}),
    ]));
    expect(await dispatch()).toBe(0);
    await db`UPDATE notification_deliveries SET available_at=now()`;
    expect(await dispatch()).toBe(1);
    expect((await activity('&device_id=smtp')).history[0].attempts.map(row => row.status)).toEqual(['sent','retrying']);
    expect((await activity('&device_id=' + phone.id)).history[0].attempts).toHaveLength(1);
    const flat = await response<{history:{provider:string}[]}>(history.GET(request('GET', owner, undefined, '?limit=1')));
    expect(flat.history[0].provider).toBe('smtp');
    expect((await activity('',other)).history).toEqual([]);
    await db`UPDATE tasks SET owner_user_id='other' WHERE id='first'`;
    expect((await activity()).history).toEqual(older.history);
    expect((await events()).items).toHaveLength(0);
    expect((await activity('',other)).history).toEqual([]);
  });

  it('cancels pending work on unsubscribe, credential replacement, email changes and removal', async () => {
    await enroll();
    const {device:phone} = await bark(['task.created']);
    await create('subscription');
    await response(email(true, undefined, []));
    await response(device.PUT(request('PUT', owner, {nickname:'Phone', subscriptions:[]}), {params:phone}));
    expect(await dispatch()).toBe(0);
    await response(email(true));
    await response(device.PUT(request('PUT', owner, {nickname:'Phone', subscriptions:['task.created']}), {params:phone}));
    await create('credentials');
    await response(device.PUT(request('PUT', owner, {nickname:'Phone', subscriptions:[], device_key:'rotated-key'}), {params:phone}));
    await response(email(false, connection));
    expect(await dispatch()).toBe(0);
    expect(send.smtp).not.toHaveBeenCalled();
    expect(send.bark).not.toHaveBeenCalled();
    await unlock();
    await enroll();
    await create('email');
    await db`UPDATE users SET email='changed@example.test' WHERE id='owner'`;
    await db`UPDATE users SET email=${address} WHERE id='owner'`;
    await response(email(true), 409);
    expect((await read()).smtp).toMatchObject({verified:false,enabled:false});
    expect(await dispatch()).toBe(0);
    await unlock();
    await enroll();
    await create('removed');
    await response(remove());
    expect(await dispatch()).toBe(0);
    expect(send.smtp).not.toHaveBeenCalled();
  });

  it('rechecks ownership, group and server allowlist on each delivery, even with admin visibility', async () => {
    await enroll();
    await bark(['task.created']);
    await create('moved');
    await db`UPDATE users SET is_admin=true WHERE id='owner'`;
    await db`UPDATE tasks SET owner_user_id='other' WHERE id='moved'`;
    expect(await dispatch()).toBe(2);
    await db`UPDATE users SET is_admin=false WHERE id='owner'`;
    await create('group');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', 'members');
    expect(await dispatch()).toBe(2);
    expect(send.bark).not.toHaveBeenCalled();
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    await create('server');
    vi.stubEnv('PCP_SMTP_ALLOWED_HOSTS', '');
    expect(await dispatch()).toBe(2);
    expect(send.bark).toHaveBeenCalledTimes(1);
    expect(send.smtp).not.toHaveBeenCalled();
    expect((await read()).smtp).toMatchObject({verified:false,enabled:false});
    expect((await activity('&device_id=smtp')).history[0].attempts[0].status).toBe('failed');
  });

  const {recordStartup} = createRequire(import.meta.url)('../scripts/deploy-init.js') as {
    recordStartup: (tx:postgres.TransactionSql<{}>, version:string, group:string) => Promise<boolean>;
  };
  const boot = (version:string, group = '') => db.begin(tx => recordStartup(tx,version,group));

  it('announces a real version increase once across concurrent starts, without duplicate or downgrade alerts', async () => {
    await enroll();
    await response(email(true, undefined, ['pcp.upgraded']));
    await web(['pcp.upgraded']);
    await web(['pcp.upgraded'],other);
    await bark(['pcp.upgraded']);
    await bark(['plugin.outdated']);
    expect(await boot('0.4.9')).toBe(false);
    expect(await boot('0.4.9')).toBe(false);
    expect(await boot('0.4.8')).toBe(false);
    expect(await boot('bad.version')).toBe(false);
    expect(await events()).toEqual({items:[], unread:0, next_cursor:null});
    expect(await db`SELECT 1 FROM notification_deliveries`).toHaveLength(0);
    await expect(db.begin(async tx => {
      await recordStartup(tx, '0.4.10', '');
      throw new Error('startup aborted');
    })).rejects.toThrow('startup aborted');
    expect(await db`SELECT version FROM notification_runtime`).toEqual([{version:'0.4.9'}]);
    expect(await db`SELECT 1 FROM notification_inbox`).toHaveLength(0);
    const starts = await Promise.all([boot('0.4.10'), boot('0.4.10'), boot('0.4.10')]);
    expect(starts.filter(Boolean)).toHaveLength(1);
    expect(await boot('0.4.9')).toBe(false);
    expect(await boot('0.4.10')).toBe(false);
    const current = await events();
    expect(current).toMatchObject({unread:1,items:[{
      title:'PCP upgraded', body:'PCP was upgraded to version 0.4.10.', href:'/settings#diagnostics', kind:'pcp.upgraded',
    }]});
    expect((await events('',other)).items[0].id).not.toBe(current.items[0].id);
    const pending = (await activity()).history[0];
    expect(pending.event_id).toBe(current.items[0].id);
    expect(pending.attempts.map(row => row.provider).sort()).toEqual(['bark','smtp']);
    expect(send.smtp).not.toHaveBeenCalled();
    expect(send.bark).not.toHaveBeenCalled();
    expect(await dispatch()).toBe(2);
    expect(send.smtp.mock.calls[0][3]).toBe(current.items[0].body);
    expect(send.bark.mock.calls[0][2]).toBe(current.items[0].body);
  });

  it('honors prerelease progression, required group and opt-ins without backfilling missed upgrades', async () => {
    expect(await boot('1.0.0-rc.9')).toBe(false);
    expect(await boot('1.0.0-rc.10')).toBe(true);
    await web(['pcp.upgraded']);
    expect(await boot('1.0.0-rc.10')).toBe(false);
    expect(await boot('1.0.0-rc.1')).toBe(false);
    expect((await events()).unread).toBe(0);
    expect(await boot('1.0.0', 'members')).toBe(true);
    expect((await events()).unread).toBe(0);
    await db`UPDATE users SET groups_json='["members"]' WHERE id='owner'`;
    expect(await boot('1.0.0-rc.11', 'members')).toBe(false);
    expect(await boot('1.0.1', 'members')).toBe(true);
    expect((await events()).unread).toBe(1);
  });

  it('uses the active provider membership policy when queuing startup notifications', async () => {
    await web(['pcp.upgraded']);
    await db`UPDATE users SET groups_json='["members"]' WHERE id='owner'`;
    await db`UPDATE oidc_provider_settings SET required_group='replacement',encrypted_config='test'`;
    try {
      expect(await boot('1.0.0','members')).toBe(false);
      expect(await boot('1.0.1','members')).toBe(true);
      expect(await db`SELECT FROM notification_inbox`).toHaveLength(0);
      await db`UPDATE users SET groups_json='["replacement"]' WHERE id='owner'`;
      expect(await boot('1.0.2','members')).toBe(true);
      expect(await db`SELECT object_id FROM notification_inbox`).toEqual([{object_id:'1.0.2'}]);
    } finally {
      await db`UPDATE oidc_provider_settings SET required_group=NULL,encrypted_config=NULL`;
    }
  });

  it('reserves the installed upgrade for npm start even after a separate build or preflight', async () => {
    const version = readFileSync('VERSION','utf8').trim();
    const scripts = JSON.parse(readFileSync('package.json','utf8')).scripts;
    expect(scripts.build).not.toContain('--startup');
    expect(scripts.start).toContain('deploy-init.js --startup');
    await web(['pcp.upgraded']);
    await db`INSERT INTO notification_runtime(id,version) VALUES('instance_1','0.0.1')`;
    const run = (...args:string[]) => execFileSync(process.execPath,['scripts/deploy-init.js',...args], {
      env: {...process.env,PCP_ADMIN_TOKEN:randomBytes(32).toString('hex')}, stdio:'pipe', timeout:15000,
    });
    run();
    expect(await db`SELECT version FROM notification_runtime`).toEqual([{version:'0.0.1'}]);
    expect((await events()).unread).toBe(0);
    run('--startup');
    run('--startup');
    expect(await db`SELECT version FROM notification_runtime`).toEqual([{version}]);
    expect(await db`SELECT object_id FROM notification_inbox`).toEqual([{object_id:version}]);
  }, 45000);
});
