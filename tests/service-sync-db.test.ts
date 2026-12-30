/**
 * Service credentials, turn grants, sync and recall against real PostgreSQL.
 *
 * Uses a fresh database on the disposable PostgreSQL test server (requires CREATEDB).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { browserFor, expectStatus, expectJson, request, routeCaller, loginPair, type Browser, type Routes } from './route-request';
import { postgresSuite } from './isolated-postgres';
import { standalone } from '../src/lib/component-mode';

postgresSuite('service_sync', 'service credentials, turn grants, sync and recall (database)', fixture => {
  let call: ReturnType<typeof routeCaller>;
  let lib: {
    db: typeof import('../src/lib/db')['db'];
    sql: typeof import('drizzle-orm')['sql'];
  };
  let openclaw = '';
  let astrbot = '';
  let other = '';
  let adminBrowser: Browser, aliceBrowser: Browser;

  const grant = (bearer: string, body: Record<string, unknown>) => call('grants', 'POST', { bearer, body });
  const directGrant = (bearer: string, session_key: string, principal: string) => grant(bearer, { session_key, principal, chat: 'direct' });
  const channel = (route: 'sync' | 'search' | 'recall', body: object) => call(route, 'POST', { bearer: openclaw, body });

  beforeAll(async () => {
    await fixture.create({PCP_BREAK_GLASS_ADMIN_LOGIN: undefined});

    const { db } = await import('../src/lib/db');
    const { sql } = await import('drizzle-orm');
    const { ensureDatabaseSchema } = await import('../src/lib/setup-schema');
    const { createServiceCredential } = await import('../src/lib/service-auth');
    lib = { db, sql };
    await ensureDatabaseSchema();
    await db.execute(sql.raw(`TRUNCATE synced_turns, turn_grants, service_credentials, claim_attempts, claims, identities,
      web_sessions, oidc_login_states, session_links, scoped_tokens, session_tokens, messages, compactions, events, sessions, topics, users CASCADE`));

    await db.execute(sql`INSERT INTO users (id, oidc_issuer, oidc_sub, display_name, is_admin) VALUES
      ('usr_alice', 'https://idp.test', 'alice', 'alice', false),
      ('usr_bob', 'https://idp.test', 'bob', 'bob', false),
      ('usr_admin', 'https://idp.test', 'admin', 'admin', true)`);
    await db.execute(sql`INSERT INTO identities (principal, user_id, link_method) VALUES
      ('telegram:111', 'usr_alice', 'admin'), ('openclaw-weixin:aaa', 'usr_alice', 'admin'), ('telegram:222', 'usr_bob', 'admin')`);
    await db.execute(sql`INSERT INTO sessions (id, title, owner_user_id, class) VALUES
      ('ses_alice_notes', 'alice notes', 'usr_alice', 'trusted'),
      ('ses_bob_notes', 'bob notes', 'usr_bob', 'trusted'),
      ('ses_unowned', 'imported', NULL, 'unattributed')`);
    await db.execute(sql`INSERT INTO messages (id, session_id, ordinal, role, content, observed_at) VALUES
      ('msg_b1', 'ses_bob_notes', 1, 'user', 'bob secret plan', now()),
      ('msg_a1', 'ses_alice_notes', 1, 'user', 'alice remembers the blue door', now())`);

    [adminBrowser, aliceBrowser] = await loginPair(browserFor, 'usr_admin', 'usr_alice');
    astrbot = (await createServiceCredential('astrbot ingress', ['astrbot:'], null, { kind: 'ingress' })).token;
    other = (await createServiceCredential('other channel', ['discord:'], null)).token;

    call = routeCaller({
      identities: await import('../src/app/api/v1/identities/route'),
      creds: await import('../src/app/api/v1/service-credentials/route'),
      grants: await import('../src/app/api/v1/service/grants/route'),
      sync: await import('../src/app/api/v1/service/sync/route'),
      recall: await import('../src/app/api/v1/service/recall/route'),
      attachment: await import('../src/app/api/v1/service/attachments/content/route'),
      search: await import('../src/app/api/v1/service/search/route'),
      sessions: await import('../src/app/api/v1/sessions/route'),
      agentMessages: await import('../src/app/api/v1/agent/sessions/[id]/messages/route'),
    } as unknown as Routes);
  });

  it('only admins can mint service credentials; the token is shown once', async () => {
    await expectStatus(call('creds', 'POST', { body: { name: 'x', principal_prefixes: ['telegram:'] } }), 401);
    await expectStatus(call('creds', 'POST', { browser: aliceBrowser, body: { name: 'x', principal_prefixes: ['telegram:'] } }), 403);
    await expectStatus(call('creds', 'POST', { browser: adminBrowser, body: { name: 'x', principal_prefixes: ['tele'] } }), 400);
    const body = { name: 'openclaw-pcp', principal_prefixes: ['telegram:', 'openclaw-weixin:'] };
    const minted = await expectStatus(call('creds', 'POST', { browser: adminBrowser, body }), 200);
    openclaw = minted.body.token;
    expect(openclaw).toMatch(/^pcps_[0-9a-f]{64}$/);
    const list = await call('creds', 'GET', { browser: adminBrowser });
    expect(list.body.credentials).toContainEqual(expect.objectContaining({ name: 'openclaw-pcp', kind: 'channel' }));
    expect(JSON.stringify(list.body)).not.toContain(openclaw);
    expect(JSON.stringify(list.body)).not.toContain('token_hash');
  });

  it('bounds identity unlink to the displayed owner and revision', async () => {
    const { db, sql } = lib;
    const principal = 'telegram:stale';
    await db.execute(sql`INSERT INTO identities (principal, user_id, link_method) VALUES ('telegram:stale','usr_alice','admin')`);
    const current = async () => {
      const response = await expectStatus(call('identities', 'GET', { browser: adminBrowser }), 200);
      const link = response.body.identities.find((row: {principal: string}) => row.principal === principal);
      expect(link.revision).toEqual(expect.any(String));
      return { principal, expected_user_id: link.user_id, expected_revision: link.revision };
    };
    const first = await current();
    await db.execute(sql`UPDATE identities SET linked_at=linked_at+interval '1 microsecond' WHERE principal='telegram:stale'`);
    await expectStatus(call('identities', 'DELETE', { browser: adminBrowser, body: first }), 409);
    const second = await current();
    await db.execute(sql`UPDATE identities SET user_id='usr_bob' WHERE principal='telegram:stale'`);
    await expectStatus(call('identities', 'DELETE', { browser: adminBrowser, body: second }), 409);
    const latest = await current();
    await expectStatus(call('identities', 'DELETE', { browser: aliceBrowser, body: latest }), 409);
    await expectStatus(call('identities', 'DELETE', { browser: adminBrowser, body: latest }), 200);
    const audit = await db.execute(sql`SELECT details_json->>'user_id' AS owner FROM events
      WHERE action='identity.unlinked' AND details_json->>'principal'='telegram:stale'`);
    expect(audit).toHaveLength(1);
    expect(audit[0].owner).toBe('usr_bob');
  });

  it('service routes need a valid service credential, and service credentials are nothing else', async () => {
    await expectStatus(directGrant('', 'k', 'telegram:111'), 401);
    await expectStatus(directGrant('pcps_' + '0'.repeat(64), 'k', 'telegram:111'), 401);
    // Not a web UI login (admin) ...
    await expectStatus(call('sessions', 'GET', { bearer: openclaw }), 401);
    // ... and not an agent recording token.
    await expectStatus(call('agentMessages', 'POST', { bearer: openclaw, body: { messages: [{ role: 'user', content: 'x' }] } }, { id: 'ses_alice_notes' }), 401);
  });

  it('authenticates before reading the service body and distinguishes size, syntax and schema failures', async () => {
    const { POST } = await import('../src/app/api/v1/service/recall/route');
    const send = (bearer: string, rawBody: string) => request('/api/v1/service/recall', {method: 'POST', bearer, rawBody});
    const denied = send('invalid', '{');
    await expectStatus(POST(denied), 401);
    expect(denied.bodyUsed).toBe(false);
    for (const [raw, status, code] of [
      ['{', 400, 'INVALID_BODY'], [' '.repeat(12 * 1024 * 1024 + 1), 413, 'INVALID_BODY'], ['{}', 400, 'VALIDATION_ERROR'],
    ] as const) expect((await expectJson(POST(send(openclaw, raw)), status)).code).toBe(code);
  });

  it('a credential may only assert principals of its own platforms', async () => {
    const res = await expectStatus(directGrant(openclaw, 'agent:main:qq', 'astrbot:qq:1'), 403);
    expect(res.body.code).toBe('PRINCIPAL_NOT_ALLOWED');
    await expectStatus(directGrant(other, 'k', 'telegram:111'), 403);
    await expectStatus(directGrant(openclaw, 'k', 'telegram:group:-100'), 400);
    // The AstrBot ingress credential is not a channel credential: /service/* refuses it outright.
    await expectStatus(directGrant(astrbot, 'k', 'astrbot:qq:1'), 401);
    // astrbot: is reserved for the ingress kind: the admin API will not mint it as a channel prefix.
    await expectStatus(call('creds', 'POST', { browser: adminBrowser, body: { name: 'fake astrbot', principal_prefixes: ['astrbot:'] } }), 400);
  });

  it('a linked DM principal reads the owner\'s sessions across channels, never other users\' or group sessions', async () => {
    const tg = await expectStatus(directGrant(openclaw, 'agent:main:telegram:111', 'telegram:111'), 200);
    expect(tg.body.linked).toBe(true);
    expect(tg.body.claim).toBeNull();
    const tgHome = tg.body.session_id as string;
    const owner = await lib.db.execute(lib.sql`SELECT owner_user_id, class, principal FROM sessions WHERE id = ${tgHome}`);
    expect(owner[0]).toMatchObject({ owner_user_id: 'usr_alice', class: 'trusted', principal: 'telegram:111' });
    expect(tg.body.readable_session_ids).toEqual(expect.arrayContaining([tgHome, 'ses_alice_notes']));
    expect(tg.body.readable_session_ids).not.toContain('ses_bob_notes');
    expect(tg.body.readable_session_ids).not.toContain('ses_unowned');

    const synced = await expectStatus(channel('sync', {
      session_key: 'agent:main:telegram:111', external_key: 'tg-turn-1',
      messages: [{ role: 'user', content: 'the launch codename is HERON' }, { role: 'assistant', content: 'noted' }],
    }), 200);
    expect(synced.body).toMatchObject({ duplicate: false, session_id: tgHome, first_ordinal: 1, message_count: 2 });

    // OpenClaw-WeChat DM of the same person recalls the Telegram topic.
    const wx = await directGrant(openclaw, 'agent:main:weixin:aaa', 'openclaw-weixin:aaa');
    expect(wx.body.readable_session_ids).toContain(tgHome);
    const recalled = await expectStatus(channel('recall', { session_key: 'agent:main:weixin:aaa' }), 200);
    expect(JSON.stringify(recalled.body.messages)).toContain('HERON');
    expect(JSON.stringify(recalled.body.messages)).not.toContain('bob secret plan');
    const found = await channel('search', { session_key: 'agent:main:weixin:aaa', query: 'heron' });
    expect(found.body.results.map((r: { session_id: string }) => r.session_id)).toEqual([tgHome]);
    expect((await channel('search', { session_key: 'agent:main:weixin:aaa', query: 'secret plan' })).body.results).toEqual([]);
    await expectStatus(channel('recall', { session_key: 'agent:main:weixin:aaa', session_id: 'ses_bob_notes' }), 403);
    const reads = await lib.db.execute(lib.sql`SELECT action, details_json AS details FROM events
      WHERE session_id=${wx.body.session_id} AND action IN ('grant.recall','grant.search')
      AND actor LIKE 'service:%' AND details_json->>'grant_id'=${wx.body.grant_id}`);
    const grant_id = wx.body.grant_id;
    expect(reads).toHaveLength(3);
    expect(reads).toEqual(expect.arrayContaining([
      {action: 'grant.recall', details: {grant_id, session_ids: wx.body.readable_session_ids.length, returned: recalled.body.messages.length}},
      {action: 'grant.search', details: {grant_id, returned: 1}},
      {action: 'grant.search', details: {grant_id, returned: 0}},
    ]));
  });

  it('checks grant visibility before reporting attachment type and preserves media rejection codes', async () => {
    const session_key = 'agent:main:telegram:111';
    await lib.db.execute(lib.sql`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,size_bytes,mime_type,filename)
      SELECT id,sid,mid,id,repeat('a',64),repeat('b',64),4,'audio/wav','test.wav' FROM (VALUES
        ('own-voice','ses_alice_notes','msg_a1'), ('other-voice','ses_bob_notes','msg_b1')) a(id,sid,mid)`);
    for (const [attachment_id,status] of [['own-voice',415], ['other-voice',403], ['absent',403]] as const) {
      await expectStatus(call('attachment','POST',{bearer: openclaw, body: {session_key, attachment_id}}),status);
    }
    const rejected = await expectStatus(channel('sync', {session_key, external_key: 'bad-image',
      messages: [{role:'user',content:'image'}], media: [{message_index:0,name:'test.png',data:'YWJj'}]}),415);
    expect(rejected.body.code).toBe('MEDIA_DECODE_FAILED');
  });

  it('owner-bound WeChat: the linked owner reads Telegram, QQ (relay-owner) and WeChat turns both ways; another WeChat principal reads only its own', async () => {
    // The owner's QQ DM session, as the broker records it (principal astrbot:qq:<id>, unowned until a grant runs).
    await lib.db.execute(lib.sql`INSERT INTO identities (principal, user_id, link_method) VALUES ('astrbot:qq:333', 'usr_alice', 'admin')`);
    await lib.db.execute(lib.sql`INSERT INTO sessions (id, external_key, title, principal, class) VALUES
      ('ses_alice_qq', 'pcp:dm:astrbot:qq:333', 'Chat astrbot:qq:333', 'astrbot:qq:333', 'trusted')`);
    await lib.db.execute(lib.sql`INSERT INTO messages (id, session_id, ordinal, role, content, observed_at) VALUES
      ('msg_q1', 'ses_alice_qq', 1, 'user', 'qq owner turn: the parcel code is OSPREY', now())`);

    const wx = await expectStatus(directGrant(openclaw, 'agent:main:direct:owner', 'openclaw-weixin:aaa'), 200);
    expect(wx.body).toMatchObject({ linked: true, claim: null });
    const wxHome = wx.body.session_id as string;
    const wxRow = await lib.db.execute(lib.sql`SELECT owner_user_id, principal FROM sessions WHERE id = ${wxHome}`);
    expect(wxRow[0]).toMatchObject({ owner_user_id: 'usr_alice', principal: 'openclaw-weixin:aaa' });
    expect(wx.body.readable_session_ids).toEqual(expect.arrayContaining([wxHome, 'ses_alice_qq']));
    const fromWx = await channel('recall', { session_key: 'agent:main:direct:owner', limit: 50 });
    expect(JSON.stringify(fromWx.body.messages)).toContain('HERON');
    expect(JSON.stringify(fromWx.body.messages)).toContain('OSPREY');
    expect(JSON.stringify(fromWx.body.messages)).not.toContain('bob secret plan');
    expect((await channel('sync', {
      session_key: 'agent:main:direct:owner', external_key: 'wx-turn-1', messages: [{ role: 'user', content: 'wechat owner turn: KESTREL' }],
    })).body.session_id).toBe(wxHome);

    // Telegram owner (same OpenClaw key, next turn) sees the WeChat turn.
    const tg = await directGrant(openclaw, 'agent:main:direct:owner', 'telegram:111');
    const fromTg = await channel('search', { session_key: 'agent:main:direct:owner', query: 'kestrel' });
    expect(fromTg.body.results.map((r: { session_id: string }) => r.session_id)).toEqual([wxHome]);

    // The shared OpenClaw routing key must not make the two receipts collide.
    const tgHome = tg.body.session_id as string;
    expect(tgHome).not.toBe(wxHome);
    for (const duplicate of [false, true]) {
      const synced = await expectStatus(channel('sync', {
        session_key: 'agent:main:direct:owner', external_key: 'tg-owner-turn', messages: [{ role: 'user', content: 'telegram owner turn' }],
      }), 200);
      expect(synced.body).toMatchObject({ session_id: tgHome, duplicate });
    }
    const receipts = await lib.db.execute(lib.sql`SELECT session_id FROM sync_receipts
      WHERE session_id IN (${wxHome}, ${tgHome}) AND state = 'synced'`);
    expect(receipts).toHaveLength(2);

    // Any other openclaw-weixin principal is an ordinary unlinked sender.
    const stranger = await directGrant(openclaw, 'agent:main:direct:bbb', 'openclaw-weixin:bbb');
    expect(stranger.body.linked).toBe(false);
    expect(stranger.body.readable_session_ids).toEqual([stranger.body.session_id]);
    for (const query of ['kestrel', 'osprey', 'heron']) {
      expect((await channel('search', { session_key: 'agent:main:direct:bbb', query })).body.results).toEqual([]);
    }
  });

  it('sync is idempotent by external key', async () => {
    const body = { session_key: 'agent:main:telegram:111', external_key: 'tg-turn-1', messages: [{ role: 'user', content: 'the launch codename is HERON' }] };
    const again = await expectStatus(channel('sync', body), 200);
    expect(again.body).toMatchObject({ duplicate: true, first_ordinal: 1, message_count: 2 });
    const count = await lib.db.execute(lib.sql`SELECT count(*)::int AS n FROM messages WHERE content LIKE '%HERON%'`);
    expect(count[0].n).toBe(1);
  });

  it('a group turn reads only the group\'s own session', async () => {
    const session_key = 'agent:relay:telegram:group:-100';
    const g = await expectStatus(grant(openclaw, { session_key, principal: 'telegram:111', chat: 'group', group_id: '-100' }), 200);
    expect(g.body.readable_session_ids).toEqual([g.body.session_id]);
    expect(g.body.claim).toBeNull();
    const cls = await lib.db.execute(lib.sql`SELECT class, principal, owner_user_id FROM sessions WHERE id = ${g.body.session_id}`);
    expect(cls[0]).toMatchObject({ class: 'group', principal: 'telegram:group:-100', owner_user_id: null });

    await expectStatus(channel('recall', { session_key, session_id: 'ses_alice_notes' }), 403);
    expect((await channel('search', { session_key, query: 'HERON' })).body.results).toEqual([]);
    // Alice (non-admin) cannot see the group session in the web UI either.
    const aliceList = await call('sessions', 'GET', { browser: aliceBrowser });
    expect(aliceList.body.sessions.map((s: { id: string }) => s.id)).not.toContain(g.body.session_id);
  });

  it('linked admin DMs read globally while admin groups remain isolated', async () => {
    await lib.db.execute(lib.sql`INSERT INTO identities (principal, user_id, link_method) VALUES ('telegram:333', 'usr_admin', 'admin')`);
    await lib.db.execute(lib.sql`INSERT INTO sessions (id, title, class, archived) VALUES
      ('ses_admin_group', 'group archive', 'group', false),
      ('ses_archived', 'archived', 'unattributed', true)`);
    const dm = await expectStatus(directGrant(openclaw, 'agent:main:telegram:direct:333', 'telegram:333'), 200);
    expect(dm.body.readable_session_ids).toEqual(expect.arrayContaining(['ses_alice_notes', 'ses_bob_notes', 'ses_unowned', 'ses_admin_group']));
    expect(dm.body.readable_session_ids).not.toContain('ses_archived');
    const found = await channel('search', { session_key: 'agent:main:telegram:direct:333', query: 'bob secret plan' });
    expect(found.body.results.map((r: { session_id: string }) => r.session_id)).toContain('ses_bob_notes');
    const group = await grant(openclaw, { session_key: 'agent:main:telegram:group:admin-test', principal: 'telegram:333', chat: 'group', group_id: 'admin-test' });
    expect(group.body.readable_session_ids).toEqual([group.body.session_id]);
    await expectStatus(channel('recall', { session_key: 'agent:main:telegram:group:admin-test', session_id: 'ses_bob_notes' }), 403);
  });

  it('an unlinked DM reads only its own session and can get a claim code', async () => {
    const body = { session_key: 'agent:main:telegram:999', principal: 'telegram:999', chat: 'direct', issue_claim: true };
    const u = await expectStatus(grant(openclaw, body), 200);
    expect(u.body.linked).toBe(false);
    expect(u.body.readable_session_ids).toEqual([u.body.session_id]);
    expect(u.body.claim.code).toMatch(/^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
    expect(u.body.claim.claim_url).toContain('/claim?code=');
  });

  it('grants are bound to the credential and expire', async () => {
    // Another credential cannot use OpenClaw's grant.
    await expectStatus(call('recall', 'POST', { bearer: other, body: { session_key: 'agent:main:telegram:111' } }), 403);
    await expectStatus(call('recall', 'POST', { bearer: astrbot, body: { session_key: 'agent:main:telegram:111' } }), 401);

    await lib.db.execute(lib.sql`UPDATE turn_grants SET expires_at = now() - interval '1 second' WHERE session_key = 'agent:main:telegram:111'`);
    const expired = await expectStatus(channel('recall', { session_key: 'agent:main:telegram:111' }), 403);
    expect(expired.body.code).toBe('GRANT_REQUIRED');
    await expectStatus(channel('sync', { session_key: 'agent:main:telegram:111', external_key: 'late', messages: [{ role: 'user', content: 'x' }] }), 403);
  });

  it('a new grant replaces the previous one and grants can be ended', async () => {
    await directGrant(openclaw, 'agent:main:weixin:aaa', 'openclaw-weixin:aaa');
    const live = await lib.db.execute(lib.sql`SELECT count(*)::int AS n FROM turn_grants WHERE session_key = 'agent:main:weixin:aaa' AND revoked_at IS NULL`);
    expect(live[0].n).toBe(1);
    expect((await call('grants', 'DELETE', { bearer: openclaw, body: { session_key: 'agent:main:weixin:aaa' } })).body.ended).toBe(1);
    await expectStatus(channel('recall', { session_key: 'agent:main:weixin:aaa' }), 403);
  });

  describe('OpenClaw channel measurements', () => {
    const start = Date.UTC(2026, 2, 13);
    const report = [
      { kind: 'round', index: 0, state: 'complete', start_ms: start, end_ms: start + 800 },
      { kind: 'tool', index: 0, state: 'complete', tool: 'exec_command', duration_ms: 100,
        detail: { name: 'exec', commands: ['ls', 'npm test'] } },
      { kind: 'tool', index: 0, state: 'complete', tool: 'web',
        detail: { name: 'web_search', sources: ['https://example.org/guide'] } },
      { kind: 'model', index: 1, state: 'complete', action: 'response_elapsed',
        start_ms: start + 400, end_ms: start + 750, usage: { input: 10, cached: 3, output: 6, total: 16 } },
    ];
    const direct = { principal: 'telegram:222', chat: 'direct' };
    const sync = (session_key: string, external_key: string, measurements: unknown = report) =>
      channel('sync', { session_key, external_key, measurements,
        messages: [{ role: 'user', content: 'question' }, { role: 'assistant', content: 'answer' }] });
    const counts = (key: string) => lib.db.execute(lib.sql`
      SELECT count(DISTINCT m.id)::int AS messages, count(DISTINCT k.message_id)::int AS anchors,
        count(s.event_key)::int AS measurements FROM messages m
      LEFT JOIN message_sync_keys k ON k.message_id=m.id
      LEFT JOIN session_stats s ON s.message_id=m.id
      WHERE m.metadata_json->>'external_key'=${key}`);
    const messagesOnly = { messages: 2, anchors: 0, measurements: 0 };

    it('assigns offsets to the new private messages and ignores a changed replay', async () => {
      const session_key = 'agent:main:telegram:direct:222';
      const key = 'oc:linked:1';
      const g = await expectStatus(grant(openclaw, { ...direct, session_key }), 200);
      expect(g.body.stats_version).toBe(standalone ? undefined : 1);
      const first = await sync(session_key, key);
      expect(first.body).toMatchObject({ duplicate: false, session_id: g.body.session_id, message_count: 2 });
      const retry = await sync(session_key, key, [report[0]]);
      expect(retry.body).toMatchObject({ duplicate: true, first_ordinal: first.body.first_ordinal });
      expect((await counts(key))[0]).toEqual(standalone ? messagesOnly : { messages: 2, anchors: 2, measurements: 4 });
      if (standalone) return;
      const rows = await lib.db.execute(lib.sql`
        SELECT s.kind, m.role, s.event_key, s.round_key, s.action, s.detail, s.total_tokens
        FROM session_stats s JOIN messages m ON m.id=s.message_id
        JOIN message_sync_keys k ON k.message_id=m.id AND k.external_id=s.message_key
        WHERE s.session_id=${g.body.session_id} AND m.metadata_json->>'external_key'=${key} ORDER BY s.sequence`);
      expect(rows.map(r => [r.kind, r.role])).toEqual([
        ['round', 'user'], ['tool', 'user'], ['tool', 'user'], ['model', 'assistant'],
      ]);
      expect(rows.every(r => r.round_key === rows[0].event_key)).toBe(true);
      expect(rows[1].detail).toEqual(report[1].detail);
      expect(rows[2].detail).toEqual(report[2].detail);
      expect(rows[3]).toMatchObject({ action: 'response_elapsed', total_tokens: 16 });
    });

    it('ignores unsolicited measurements from unlinked direct and linked group senders', async () => {
      for (const sender of [
        { principal: 'telegram:881', chat: 'direct' },
        { principal: 'telegram:222', chat: 'group', group_id: 'stats-group' },
      ]) {
        const key = 'oc:excluded:' + sender.chat;
        const g = await expectStatus(grant(openclaw, { ...sender, session_key: key }), 200);
        expect(g.body.stats_version).toBeUndefined();
        await expectStatus(sync(key, key), 200);
        expect((await counts(key))[0]).toEqual(messagesOnly);
      }
    });

    it('checks the owner preference at both grant and upload, including an existing grant', async () => {
      const key = 'oc:disabled:1';
      await expectStatus(grant(openclaw, { ...direct, session_key: key }), 200);
      const { db, sql } = lib;
      try {
        await db.execute(sql`UPDATE users SET component_preferences='{"contextstats":false}' WHERE id='usr_bob'`);
        const next = await expectStatus(grant(openclaw, { ...direct, session_key: key + ':new' }), 200);
        expect(next.body.stats_version).toBeUndefined();
        await expectStatus(sync(key, key), 200);
        expect((await counts(key))[0]).toEqual(messagesOnly);
      } finally {
        await db.execute(sql`UPDATE users SET component_preferences='{}' WHERE id='usr_bob'`);
      }
    });

    it('rejects the entire optional report for malformed, oversized or client-linked data while retaining the turn', async () => {
      const session_key = 'oc:bad-metadata';
      await expectStatus(grant(openclaw, { ...direct, session_key }), 200);
      const invalid = [
        { unexpected: 'payload' }, Array(201).fill(report[1]), [report[0], { ...report[3], index: 2 }],
        [report[0], { ...report[1], message_id: 'msg_b1' }],
        [{ ...report[0], event_key: 'a'.repeat(64) }], [report[0], { ...report[1], detail: { name: 'exec', commands: ['ls /private'] } }],
        [report[0], { ...report[2], detail: { name: 'web_search', sources: ['https://example.org/guide?query=private'] } }],
        [report[0], { ...report[3], usage: { input: 4, output: 1, total: 7 } }],
      ];
      for (const [i, malformed] of invalid.entries()) {
        const key = session_key + ':' + i;
        await expectStatus(sync(session_key, key, malformed), 200);
        expect((await counts(key))[0]).toEqual(messagesOnly);
      }
    });
  });

  it('a revoked credential stops working immediately', async () => {
    const list = await call('creds', 'GET', { browser: adminBrowser });
    const id = list.body.credentials.find((c: { name: string }) => c.name === 'openclaw-pcp').id;
    await expectStatus(call('creds', 'DELETE', { browser: adminBrowser, body: { id } }), 200);
    await expectStatus(directGrant(openclaw, 'k2', 'telegram:111'), 401);
  });
});
