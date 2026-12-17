import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import config from '../search/config.json';

const base = process.env.PCP_TEST_DATABASE_URL;
const url = base ? new URL(base) : undefined;
const enabled = !!url && /test/i.test(url.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(url.hostname)
);
type Browser = {sessionValue: string; csrfValue: string};
type Handler = (request: NextRequest) => Promise<Response>;

describe.skipIf(!enabled)('Search index boundaries (isolated PostgreSQL)', () => {
  const database = 'pcp_test_search_' + randomUUID().replaceAll('-', '');
  let raw: ReturnType<typeof postgres>;
  let created = false;
  let user: Browser, admin: Browser;
  let handlers: Record<string, Handler>;
  const group = 'search "members"';

  beforeAll(async () => {
    if (!enabled || !url) throw new Error('Search tests require a disposable database');
    const root = postgres(url.toString(), {max: 1});
    try {
      await root.unsafe(`CREATE DATABASE "${database}"`);
      created = true;
    } finally { await root.end(); }
    url.pathname = '/' + database;
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.stubEnv('PCP_SEARCH_ENABLED', 'true');
    vi.stubEnv('PCP_SEARCH_URL', 'http://search.test');
    vi.stubEnv('PCP_TEST_SEARCH_INDEX', '');
    vi.stubEnv('PCP_SEARCH_DASHBOARDS_URL', 'https://dash.test/');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', group);
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '0');
    vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
    const env = {...process.env, PCP_ADMIN_TOKEN: randomBytes(32).toString('hex')};
    execFileSync(process.execPath, ['scripts/deploy-init.js'], {env, stdio: 'pipe', timeout: 20000});
    raw = postgres(url.toString(), {onnotice() {}});
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin,groups_json) VALUES
      ('owner','https://id.test','one','Owner',false,jsonb_build_array(${group}::text)),
      ('admin','https://id.test','two','Admin',true,'[]')`;
    await raw`INSERT INTO identities(principal,user_id,link_method) VALUES ('test:mine','owner','admin')`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,class,principal) VALUES
      ('mine','Live title','owner','trusted',NULL),
      ('linked','Linked session','admin','trusted','test:mine'),
      ('hidden','Private','admin','trusted',NULL),
      ('group','Group','owner','group',NULL)`;
    await raw`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
      VALUES ('linked-project','name:linked-project','Linked project','admin')`;
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('linked-task','Linked task','admin')`;
    await raw`UPDATE sessions SET project_id='linked-project', task_id='linked-task' WHERE id='linked'`;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at) VALUES
      ('m1','mine',1,'assistant','Private source',now()), ('m2','hidden',1,'user','Other message',now())`;
    const {createWebSession} = await import('../src/lib/web-session');
    user = await createWebSession('owner');
    admin = await createWebSession('admin');
    handlers = {
      status: (await import('../src/app/api/v1/search/status/route')).GET,
      quick: (await import('../src/app/api/v1/search/quick/route')).POST,
      search: (await import('../src/app/api/v1/search/route')).POST,
      suggestions: (await import('../src/app/api/v1/search/suggestions/route')).POST,
    };
  }, 30000);

  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    vi.unstubAllEnvs();
    await raw?.end();
    if (!created || !base) return;
    const root = postgres(base, {max: 1});
    try { await root.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`); }
    finally { await root.end(); }
  });

  async function call(route: string, status: number, browser: Browser | null = user,
    body: {q: string; scope?: string; mode?: string} = {q: 'sample'}) {
    const req = new NextRequest('https://pcp.test/api/v1/search/' + route, {
      method: route === 'status' ? 'GET' : 'POST',
      headers: browser ? {cookie: '__Host-pcp_session=' + browser.sessionValue, 'X-PCP-CSRF': browser.csrfValue} : {},
      body: route === 'status' ? undefined : JSON.stringify(body),
    });
    const response = await handlers[route](req);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const json = await response.json();
    expect(response.status, json.code).toBe(status);
    return json;
  }
  const coverage = () => Response.json({timed_out: false, _shards: {failed: 0}, hits: {total: {relation: 'eq', value: 1}},
    aggregations: {messages: {value: 1}, ready: {doc_count: 1}}, private: 'Internal metadata'});

  it('allows owned and linked sessions, checks current group membership and never exposes index text', async () => {
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect(body.query.bool.filter[0].terms.sid.sort()).toEqual(['linked','mine']);
      expect(body._source).toBe(false);
      if (!body.size) return coverage();
      return Response.json({timed_out: false, _shards: {failed: 0}, hits: {hits: [
        {_id: 'hidden'}, {_id: 'mine', _source: {title: 'Old title'}}, {_id: 'group'}, {_id: 'linked'}, {_id: 'gone'},
      ]}});
    });
    expect(await call('status', 200)).toEqual({state: 'available', checked_at: expect.any(String), limited: false,
      visible: {sessions: 2, messages: 1}, indexed: {sessions: 1, messages: 1, ready: 1}});
    expect(await call('quick', 200)).toEqual({limited: false, enhanced: true,
      results: [{id: 'mine', title: 'Live title'}, {id: 'linked', title: 'Linked session'}]});
    await raw`UPDATE users SET groups_json='[]' WHERE id='owner'`;
    try { await call('status', 403); }
    finally { await raw`UPDATE users SET groups_json=jsonb_build_array(${group}::text) WHERE id='owner'`; }
    vi.stubGlobal('fetch', async () => coverage());
    expect(await call('status', 200, admin)).toMatchObject({
      visible: {sessions: 4, messages: 2}, dashboards_url: 'https://dash.test/',
    });
  });

  it('keeps scoped coverage when monitoring is denied and checks live admin status before release', async () => {
    let demote = false;
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'POST') return coverage();
      if (!url.includes('/_cluster/')) return new Response('private operating details', {status: 403});
      if (demote) await raw`UPDATE users SET is_admin=false WHERE id='admin'`;
      return Response.json({timed_out: false, indices: {[config.index]: {status: 'green', active_shards: 1,
        number_of_shards: 1, number_of_replicas: 0, unassigned_shards: 0}}});
    });
    vi.stubGlobal('fetch', fetch);
    expect(await call('status', 200)).not.toHaveProperty('operations');
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1].method).toBe('POST');
    const result = await call('status', 200, admin);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(result).toMatchObject({state: 'available', indexed: {sessions: 1, messages: 1, ready: 1}});
    expect(result.operations).toEqual({health: 'green', active_shards: 1, total_shards: 1, unassigned_shards: 0,
      store_bytes: null, documents: null, deleted_documents: null, search_queries: null, index_operations: null});
    expect(JSON.stringify(result)).not.toContain('private operating details');
    demote = true;
    try {
      const denied = await call('status', 403, admin);
      expect(denied).toMatchObject({code: 'SEARCH_FORBIDDEN'});
      expect(denied).not.toHaveProperty('operations');
      expect(denied).not.toHaveProperty('dashboards_url');
    } finally { await raw`UPDATE users SET is_admin=true WHERE id='admin'`; }
  });

  it('rejects unauthorized, invalid, disabled and CSRF-free requests before contacting the engine', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await call('status', 401, null);
    await call('quick', 403, {...user, csrfValue: 'wrong'});
    await call('quick', 400, user, {q: '   '});
    await call('quick', 400, user, {q: 'x'.repeat(501)});
    for (const server of [false, true]) {
      if (server) vi.stubEnv('PCP_SEARCH_ENABLED', 'false');
      else await raw`UPDATE users SET component_preferences='{"contextsearch":false}' WHERE id='owner'`;
      try {
        expect(await call('status', 503)).toMatchObject({code: 'SEARCH_DISABLED'});
        expect(await call('quick', 200, user, {q: 'Private source'})).toMatchObject({
          enhanced: false, results: [{id:'mine',title:'Live title'}],
        });
        expect(await call('search', 200, user, {q:'Linked'})).toMatchObject({
          enhanced: false, counts: {projects: 1, tasks: 1, sessions: 1},
        });
        expect((await call('search', 200, user, {q:'Other message'})).counts.sessions).toBe(0);
        await call('suggestions', 200, user, {q:'lin'});
      } finally {
        vi.stubEnv('PCP_SEARCH_ENABLED', 'true');
        await raw`UPDATE users SET component_preferences='{}' WHERE id='owner'`;
      }
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  // Move the only linked grant atomically while keeping the same number of
  // visible sessions. Simply comparing before/after cardinality is unsafe.
  async function moveLink(revoke: boolean) {
    await raw`UPDATE sessions SET principal=CASE WHEN id=${revoke ? 'hidden' : 'linked'} THEN 'test:mine' END
      WHERE id IN ('linked','hidden')`;
  }

  it('drops revoked session totals, names and related catalog data even on count-only requests', async () => {
    const observed: string[][] = [];
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      observed.push(body.query.bool.filter[0].terms.sid.sort());
      await moveLink(true);
      return Response.json({timed_out: false, _shards: {failed: 0},
        hits: {total: {relation: 'eq', value: 1}, hits: body.size ? [{_id: 'linked'}] : []}});
    });
    vi.stubGlobal('fetch', fetch);
    for (const scope of ['all', 'projects', 'sessions']) {
      try {
        const result = await call('search', scope === 'sessions' ? 503 : 200, user, {q: 'linked', scope, mode: 'keyword'});
        expect(result.counts).toMatchObject({projects: 0, tasks: 0, sessions: null, all: null});
        expect(result.categoryErrors).toEqual({sessions: expect.any(String)});
        expect(result).not.toHaveProperty('results');
        expect(JSON.stringify(result)).not.toMatch(/Linked|linked-project|linked-task/);
      } finally { await moveLink(false); }
    }
    expect(observed).toEqual(Array.from({length: 3}, () => ['linked','mine']));
  });

  it('retains authorized Postgres categories on outages and rechecks them after failed index reads', async () => {
    const query = {q: 'linked', scope: 'all', mode: 'keyword'};
    vi.stubGlobal('fetch', async () => { throw new Error('private engine'); });
    const ok = await call('search', 200, user, query);
    expect(ok).toMatchObject({counts: {projects: 1, tasks: 1, sessions: 1},
      projects: [{title: 'Linked project'}], tasks: [{title: 'Linked task'}], results: [{id: 'linked'}]});
    expect(JSON.stringify(ok)).not.toContain('private engine');
    vi.stubGlobal('fetch', async () => {
      await moveLink(true);
      throw new Error('private engine');
    });
    try {
      expect(await call('search', 200, user, query)).toMatchObject({
        counts: {projects: 0, tasks: 0, sessions: null, all: null}, projects: [], tasks: [],
      });
    } finally { await moveLink(false); }
  });

  it('discards a completion and its count if the supporting grant changes during the final aggregation', async () => {
    const query = {q: 'lin', scope: 'sessions'};
    let revoke = false;
    const aggregates: string[][] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (body.size) return Response.json({hits: {hits: [{_id: 'linked'}]}});
      aggregates.push(body.query.terms.sid.sort());
      if (revoke) await moveLink(true);
      return Response.json({timed_out: false, _shards: {failed: 0},
        aggregations: {matches: {buckets: [{doc_count: 1}]}}});
    });
    expect(await call('suggestions', 200, user, query)).toEqual({suggestions: [{text: 'linked', count: 1}]});
    revoke = true;
    try {
      const stale = await call('suggestions', 503, user, query);
      expect(stale).not.toHaveProperty('suggestions');
      expect(JSON.stringify(stale)).not.toMatch(/linked/i);
      expect(aggregates).toEqual([['linked','mine'],['linked','mine']]);
    } finally { await moveLink(false); }
  });

  it('suppresses stale counters or results after revocation while the index is responding', async () => {
    vi.stubGlobal('fetch', async () => {
      await raw`DELETE FROM identities WHERE principal='test:mine'`;
      return coverage();
    });
    try { expect(await call('status', 503)).not.toHaveProperty('indexed'); }
    finally { await raw`INSERT INTO identities(principal,user_id,link_method) VALUES ('test:mine','owner','admin')`; }
    vi.stubGlobal('fetch', async () => {
      await raw`UPDATE users SET component_preferences='{"contextsearch":false}' WHERE id='owner'`;
      return Response.json({timed_out: false, _shards: {failed: 0}, hits: {hits: [{_id: 'mine'}]}});
    });
    try { expect(await call('quick', 503)).not.toHaveProperty('results'); }
    finally { await raw`UPDATE users SET component_preferences='{}' WHERE id='owner'`; }
    vi.stubGlobal('fetch', async () => new Response('private index address', {status: 503}));
    const status = await call('status', 200);
    expect(status).toMatchObject({state: 'unavailable', indexed: null, visible: {sessions: 2, messages: 1}});
    expect(JSON.stringify(status)).not.toContain('private index address');
  });

  async function taskIndex(status: number, query = 'task_id=linked-task') {
    const {GET} = await import('../src/app/api/v1/search/task-index/route');
    const response = await GET(new NextRequest('https://pcp.test/api/v1/search/task-index?' + query,
      {headers: {cookie: '__Host-pcp_session=' + user.sessionValue}}));
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.status).toBe(status);
    return response.json();
  }

  const document = () => Response.json({timed_out: false, _shards: {failed: 0},
    hits: {total: {value: 1, relation: 'eq'}}, aggregations: {sessions: {sum_other_doc_count: 0,
      buckets: [{key: 'linked', doc_count: 1, messages: {value: 7}, passages: {doc_count: 3},
        ready: {doc_count: 1}, title: 'stale index text'}]}}});

  it('reports exact task index coverage and never sends hidden or unrelated IDs', async () => {
    const requests: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)));
      return document();
    });
    await taskIndex(400, 'task_id=linked-task&page=-2');
    await taskIndex(404, 'task_id=missing');
    await raw`UPDATE users SET component_preferences='{"contextsearch":false}' WHERE id='owner'`;
    try { await taskIndex(503); }
    finally { await raw`UPDATE users SET component_preferences='{}' WHERE id='owner'`; }
    expect(requests).toEqual([]);
    const [before] = await raw`SELECT task_id FROM sessions WHERE id='hidden'`;
    await raw`UPDATE sessions SET task_id='linked-task' WHERE id='hidden'`;
    try {
      const data = await taskIndex(200);
      expect(data).toMatchObject({total: 1, state: 'available'});
      expect(data.rows).toEqual([{id: 'linked', title: 'Linked session', messages: 0,
        indexed: {messages: 7, passages: 3, ready: true}}]);
      expect(requests).toEqual([expect.objectContaining({size: 0, _source: false,
        query: {bool: {filter: [{terms: {sid: ['linked']}}, {ids: {values: ['linked']}}]}}})]);
      expect((await taskIndex(200, 'task_id=linked-task&page=2')).rows).toEqual([]);
      expect(requests).toHaveLength(1);
    } finally { await raw`UPDATE sessions SET task_id=${before.task_id} WHERE id='hidden'`; }
  });

  it('falls back to core counts during outages and withholds results after a grant moves', async () => {
    vi.stubGlobal('fetch', async () => new Response('private index', {status: 503}));
    expect(await taskIndex(200)).toMatchObject({state: 'unavailable', total: 1,
      rows: [{id: 'linked', messages: 0, indexed: null}]});
    vi.stubGlobal('fetch', async () => {
      await moveLink(true);
      return document();
    });
    try { expect(await taskIndex(404)).not.toHaveProperty('rows'); }
    finally { await moveLink(false); }
  });
});
