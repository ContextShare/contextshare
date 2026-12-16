import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import type { StatsOverview } from '../src/lib/stats-overview';

const base = process.env.PCP_TEST_DATABASE_URL;
const url = base ? new URL(base) : undefined;
const enabled = !!url && /test/i.test(url.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(url.hostname)
);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const epoch = Date.UTC(2020, 0, 1);
const unknown = {input: null, output: null, cached: null, reasoning: null, total: null};
const noGaps = {missing_total: 0, total_without_pair: 0, input_without_output: 0,
  output_without_input: 0, cached_without_input: 0, reasoning_without_output: 0};
type Browser = {id: string; sessionValue: string};
type Event = {
  kind: 'round' | 'message' | 'tool' | 'model';
  state?: string; tool?: string; action?: string; start?: number; end?: number; duration?: number;
  input?: number; output?: number; cached?: number; reasoning?: number; total?: number;
};

describe.skipIf(!enabled)('personal Stats overview (isolated PostgreSQL)', () => {
  const database = 'pcp_test_overview_' + randomUUID().replaceAll('-', '');
  const adminToken = randomBytes(32).toString('hex');
  let created = false;
  let raw: ReturnType<typeof postgres>;
  let route: typeof import('../src/app/api/v1/stats/route');
  let web: typeof import('../src/lib/web-session');

  beforeAll(async () => {
    if (!enabled || !url) throw new Error('Stats overview requires a disposable test database');
    const admin = postgres(url.toString(), {max: 1});
    try {
      await admin.unsafe(`CREATE DATABASE "${database}"`);
      created = true;
    } finally { await admin.end(); }
    url.pathname = '/' + database;
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.stubEnv('PCP_STATS_ENABLED', 'true');
    vi.stubEnv('PCP_APPROVAL_ENABLED', 'true');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '0');
    vi.stubEnv('PCP_APP_URL', 'https://pcp.test');
    vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
    const env = {...process.env, PCP_ADMIN_TOKEN: adminToken};
    execFileSync(process.execPath, ['scripts/deploy-init.js'], {env, stdio: 'pipe', timeout: 20000});
    raw = postgres(url.toString(), {onnotice: () => {}});
    web = await import('../src/lib/web-session');
    route = await import('../src/app/api/v1/stats/route');
  }, 30000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await raw?.end();
    if (!created || !base) return;
    const admin = postgres(base, {max: 1});
    try { await admin.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`); }
    finally { await admin.end(); }
  });

  async function account(id: string): Promise<Browser> {
    await raw`INSERT INTO users(id, oidc_issuer, oidc_sub, display_name)
      VALUES (${id}, 'https://id.test', ${id}, ${id})`;
    return {id, ...await web.createWebSession(id)};
  }
  async function read(auth?: Browser | string, query = '', status = 200) {
    const headers: Record<string, string> = {};
    if (typeof auth === 'string') headers.authorization = 'Bearer ' + auth;
    else if (auth) headers.cookie = web.SESSION_COOKIE + '=' + auth.sessionValue;
    const res = await route.GET(new NextRequest('https://pcp.test/api/v1/stats' + query, {headers}));
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const result = await res.json();
    expect(res.status, result.code).toBe(status);
    return result;
  }
  const load = (user: Browser, query?: string): Promise<StatsOverview> => read(user, query);
  async function session(owner: Browser, id: string, events: Event[] = []) {
    await raw`INSERT INTO sessions(id, title, owner_user_id) VALUES (${id}, ${'Title ' + id}, ${owner.id})`;
    if (!events.length) return;
    const external = hash(id) + ':1';
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,external_message_id,observed_at)
      VALUES (${'m-' + id},${id},1,'assistant','Private transcript content',${external},now())`;
    const rows = events.map((e, i) => ({...e, seq: i, key: hash(String(i))}));
    await raw`INSERT INTO session_stats (session_id, event_key, message_id, message_key, kind, state, sequence,
        tool, action, start_ms, end_ms, duration_ms, input_tokens, output_tokens, cached_tokens, reasoning_tokens, total_tokens)
      SELECT ${id}, key, ${'m-' + id}, ${external}, kind, coalesce(state, 'complete'), seq, tool, action,
        ${epoch}::bigint + "start", ${epoch}::bigint + "end", duration, input, output, cached, reasoning, total
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) AS e(seq int,key text,kind text,state text,tool text,
        action text,"start" bigint,"end" bigint,duration bigint,input int,output int,cached int,reasoning int,total int)`;
  }

  it('validates a real browser cookie, exact day choices and both Stats switches on every read', async () => {
    const user = await account('switches');
    await read(undefined, '', 401);
    await read('plugin-token', '', 401);
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '1');
    try { await read(adminToken, '', 403); }
    finally { vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '0'); }
    for (const query of ['?days=', '?days=07', '?days=8', '?days=30&days=30', '?days=90&x=1', '?user_id=other',
      '?limit=20', '?page=0', '?page=001', '?page=1000000000', '?sort=tool', '?order=DESC', '?page=1&page=2']) {
      await read(user, query, 400);
    }
    expect(await read(user)).toMatchObject({days: 30, page: 1, limit: 10, total: 0, has_more: false,
      sort: 'recent', order: 'desc', sessions: [], actions: [], trend: {projects: []},
      efficiency: {projects: [], overall: {sessions: 0, usage_events: 0,
        complete: {count: 0, fresh: null, cached: null, output: null}, turns: {count: 0, p50_ms: null, p95_ms: null}}},
      summary: {timed_ms: null, wait_ms: null, usage: unknown, partial: noGaps, coverage: {timed: 0, total: 0}}});
    await raw`UPDATE users SET component_preferences='{"contextstats":false}' WHERE id=${user.id}`;
    expect(await read(user)).toEqual({disabled: true});
    await raw`UPDATE users SET component_preferences='{}' WHERE id=${user.id}`;
    vi.stubEnv('PCP_STATS_ENABLED', 'false');
    try { expect(await read(user)).toEqual({disabled: true}); }
    finally { vi.stubEnv('PCP_STATS_ENABLED', 'true'); }
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', 'withdrawn');
    try { await read(user, '', 403); }
    finally { vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', ''); }
    await web.destroyWebSession(user.sessionValue);
    await read(user, '', 401);
  });

  it('keeps titles and totals personal for members and admins, excluding linked, grouped and archived sessions', async () => {
    const user = await account('reader'), foreign = await account('other');
    await session(user, 'blank');
    await session(user, 'group', [{kind: 'message', total: 20}]);
    await session(user, 'archived', [{kind: 'message', total: 30}]);
    await session(foreign, 'foreign', [{kind: 'tool', tool: 'web', start: 100, end: 300}]);
    await raw`UPDATE sessions SET class='group' WHERE id='group'`;
    await raw`UPDATE sessions SET archived=true WHERE id='archived'`;
    await raw`UPDATE sessions SET principal='test:shared' WHERE id='foreign'`;
    await raw`INSERT INTO identities(principal,user_id,link_method) VALUES ('test:shared',${user.id},'admin')`;
    for (const admin of [false, true]) {
      await raw`UPDATE users SET is_admin=${admin} WHERE id=${user.id}`;
      const overview = await load(user);
      expect(overview.sessions).toEqual([{
        id: 'blank', title: 'Title blank', project_name: null, last_active: expect.any(String),
        elapsed_ms: null, timed_ms: null, wait_ms: null, unmeasured_ms: null,
        usage: unknown, partial: noGaps, tools: null, failures: null, retries: null,
      }]);
      expect(overview.actions).toEqual([]);
      expect(overview.efficiency.overall).toMatchObject({sessions: 1, usage_events: 0,
        failures: {known: 0, reported: 0, count: null}, coverage: {count: 0, elapsed_ms: null}});
      expect(overview.efficiency.projects).toMatchObject([{id: null, earlier: null, recent: {sessions: 1}}]);
    }
    expect((await load(foreign)).sessions.map(s => s.id)).toEqual(['foreign']);
    await raw`UPDATE sessions SET owner_user_id=${foreign.id} WHERE id='blank'`;
    expect((await load(user)).sessions).toEqual([]);
  });

  it('pages by latest activity with stable ties and full-cohort chart totals across pages', async () => {
    const user = await account('dates');
    await raw`INSERT INTO sessions(id,title,owner_user_id,created_at,last_message_at) VALUES
      ('active','Active',${user.id},now()-interval '120 days',now()-interval '1 hour'),
      ('created','Created',${user.id},now()-interval '2 days',now()-interval '10 days'),
      ('month','Month',${user.id},now()-interval '15 days',NULL),
      ('quarter','Quarter',${user.id},now()-interval '60 days',NULL),
      ('old','Old',${user.id},now()-interval '100 days',NULL)`;
    const ids = async (query: string) => (await load(user, query)).sessions.map(s => s.id);
    expect(await ids('?days=7')).toEqual(['active','created']);
    expect(await ids('?days=30')).toEqual(['active','created','month']);
    expect(await ids('?days=90')).toEqual(['active','created','month','quarter']);
    await session(user, 'overflow', [{kind: 'message', total: 99}]);
    await raw`UPDATE sessions SET created_at=now()-interval '5 minutes',last_message_at=NULL WHERE id='overflow'`;
    await raw`INSERT INTO sessions(id,title,owner_user_id)
      SELECT 'recent-'||lpad(i::text,3,'0'), 'Recent', ${user.id} FROM generate_series(1,200) t(i)`;
    const overview = await load(user);
    expect(overview).toMatchObject({total: 204, has_more: true, page: 1, limit: 10,
      summary: {usage: {total: 99}, coverage: {total: 1}}});
    expect(overview.sessions.map(s => s.id)).toEqual(Array.from({length: 10}, (_,i) => 'recent-' + String(i+1).padStart(3,'0')));
    expect(overview.actions).toEqual([{lane: 'messages', count: 1, timed: 0, duration_ms: null}]);
    const next = await load(user, '?page=2&limit=25');
    expect(next.sessions).toHaveLength(25);
    expect(next.sessions[0].id).toBe('recent-026');
    const last = await load(user, '?page=999999999&limit=50');
    expect(last).toMatchObject({page: 5, total: 204, has_more: false, summary: overview.summary, actions: overview.actions});
    expect(last.efficiency).toEqual(overview.efficiency);
    expect(last.sessions.map(s => s.id)).toEqual(['overflow','active','created','month']);
    expect((await ids('?sort=tokens&order=asc'))[0]).toBe('overflow');
    expect((await ids('?sort=tokens&order=desc'))[0]).toBe('overflow');
    expect((await ids('?sort=title&order=asc'))[0]).toBe('active');
  });

  it('groups dated events by project in UTC, keeping unknown dates and future samples out of the trend', async () => {
    const user = await account('trend');
    const [{day}] = await raw`SELECT (now() AT TIME ZONE 'UTC')::date::text AS day`;
    const midnight = Date.parse(day + 'T00:00:00Z');
    const ago = (n: number) => midnight - n * 86400000 - epoch;
    const iso = (n: number) => new Date(epoch + ago(n)).toISOString().slice(0,10);
    await raw`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
      VALUES ('p-trend','key-trend','Daily project',${user.id}),('p-hidden','key-hidden','Old name',${user.id})`;
    await session(user, 'trend1', [
      {kind: 'message', input: 3, output: 4, cached: 1, reasoning: 2, start: ago(3)-1, end: ago(3)},
      {kind: 'model', input: 8, start: ago(6)}, {kind: 'model', total: 71},
      {kind: 'model', total: 12, start: ago(6)-1}, {kind: 'model', total: 77, end: ago(-1)},
    ]);
    await session(user, 'trend2', [{kind: 'model', total: 5, end: ago(3)}]);
    await session(user, 'trend3', [{kind: 'message', total: 0, start: ago(1)}]);
    await raw`UPDATE sessions SET project_id='p-trend' WHERE id IN ('trend1','trend2')`;
    await raw`UPDATE sessions SET project_id='p-hidden' WHERE id='trend3'`;
    await raw`UPDATE projects SET archived=true WHERE id='p-hidden'`;
    const overview = await load(user, '?days=7&sort=tokens');
    expect(overview.sessions.map(r => r.project_name)).toEqual(['Daily project','Daily project',null]);
    expect(overview.summary).toMatchObject({usage: {total: 172, input: 11}, coverage: {total: 3, input: 1}});
    expect(overview.trend).toEqual({start_day: iso(6), end_day: day, projects: [
      {id:'p-trend', name:'Daily project', days: [
        {day: iso(6), usage: {...unknown, input: 8}},
        {day: iso(3), usage: {input: 3, output: 4, cached: 1, reasoning: 2, total: 12}},
      ]},
      {id: null, name:'Unassigned', days: [{day: iso(1), usage: {...unknown, total: 0}}]},
    ]});
    expect(JSON.stringify(overview)).not.toContain('Old name');
  });

  it('reports partial counters per event even when totals reconcile and sessions report every field', async () => {
    const user = await account('partial');
    await session(user, 'mixed-subsets', [
      {kind: 'message', input: 10, output: 10},
      {kind: 'model', cached: 95},
      {kind: 'model', reasoning: 60},
    ]);
    const one = await load(user);
    expect(one.summary.coverage).toMatchObject({input: 1, output: 1, cached: 1, reasoning: 1, total: 1});
    expect(one.summary.usage).toEqual({input: 10, output: 10, total: 20, cached: 95, reasoning: 60});
    const subsetGaps = {...noGaps, missing_total: 2, cached_without_input: 1, reasoning_without_output: 1};
    expect(one.summary.partial).toEqual(subsetGaps);
    expect(one.efficiency.overall).toMatchObject({usage_events: 3,
      cache: {count: 0, input: null, cached: null}, output: {count: 1, tokens: 10},
      complete: {count: 0, fresh: null, cached: null, output: null}});
    expect(one.sessions[0].partial).toEqual(subsetGaps);

    await session(user, 'unpaired', [
      {kind: 'model', input: 3}, {kind: 'model', output: 0}, {kind: 'model', total: 3},
      {kind: 'tool', tool: 'other', start: 1, end: 3},
    ]);
    await raw`INSERT INTO sessions(id,title,owner_user_id)
      SELECT 'filler-' || i, 'Z', ${user.id} FROM generate_series(1,10) AS t(i)`;
    const first = await load(user, '?sort=title&order=asc');
    const next = await load(user, '?sort=title&order=asc&page=2');
    expect(first.sessions.find(s => s.id === 'unpaired')).toMatchObject({
      usage: {...unknown, input: 3, output: 0, total: 3},
      partial: {...noGaps, missing_total: 2, input_without_output: 1, output_without_input: 1, total_without_pair: 1},
    });
    expect(next.sessions[0].partial).toEqual(noGaps);
    expect(next.summary.usage).toEqual({input: 13, output: 10, total: 23, cached: 95, reasoning: 60});
    expect(next.summary.partial).toEqual({...subsetGaps, missing_total: 4, input_without_output: 1,
      output_without_input: 1, total_without_pair: 1});
    expect(first.summary).toEqual(next.summary);
  });

  it('compares whole sessions by project and keeps usage events, turn samples and session intervals distinct', async () => {
    const user = await account('efficiency');
    await raw`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
      VALUES ('p-efficiency','key-efficiency','Builds',${user.id})`;
    await session(user, 'earlier', [
      {kind: 'round', duration: 100}, {kind: 'round', duration: 300},
      {kind: 'round', duration: 900, state: 'cancelled'}, {kind: 'round', start: 1000},
      {kind: 'model', action: 'turn_ttft', start: 0, end: 20},
      {kind: 'model', action: 'turn_ttft', start: 40, end: 100},
      {kind: 'model', action: 'model_wait', start: 0, end: 50},
      {kind: 'model', action: 'compaction', end: 400},
      {kind: 'tool', tool: 'other', state: 'failed', start: 0, end: 200},
      {kind: 'tool', tool: 'web', state: 'running'},
      {kind: 'message', input: 100, cached: 40, output: 50, reasoning: 10, total: 150},
      {kind: 'model', input: 8, cached: 2}, {kind: 'model', input: 17, output: 8},
      {kind: 'model', cached: 10}, {kind: 'model', output: 6, reasoning: 4}, {kind: 'model', total: 400},
    ]);
    await session(user, 'recent', [
      {kind: 'model', input: 0, cached: 0, output: 0},
      {kind: 'tool', tool: 'read_file', start: 100, end: 400},
    ]);
    await raw`UPDATE sessions SET project_id='p-efficiency' WHERE owner_user_id=${user.id}`;
    await raw`UPDATE sessions SET created_at=now()-interval '20 days', last_message_at=NULL WHERE id='earlier'`;
    const {efficiency, summary} = await load(user);
    expect(efficiency.overall).toEqual({
      sessions: 2, usage_events: 7, cache: {count: 3, input: 108, cached: 42}, output: {count: 4, tokens: 64},
      complete: {count: 2, fresh: 60, cached: 40, output: 50},
      turns: {reported: 4, count: 2, p50_ms: 200, p95_ms: 290},
      ttft: {reported: 2, count: 2, p50_ms: 40, p95_ms: 58},
      failures: {count: 1, known: 12, reported: 13}, compactions: {count: 1, sessions: 1},
      waiting: {count: 1, timed_ms: 200, wait_ms: 100},
      coverage: {count: 2, elapsed_ms: 1300, unmeasured_ms: 800},
    });
    expect(efficiency.overall.waiting).toEqual(summary.paired);
    expect(efficiency.projects).toMatchObject([{
      id: 'p-efficiency', name: 'Builds',
      earlier: {sessions: 1, usage_events: 6, complete: {count: 1, fresh: 60, cached: 40, output: 50}},
      recent: {sessions: 1, usage_events: 1, complete: {count: 1, fresh: 0, cached: 0, output: 0},
        waiting: {count: 0, timed_ms: null, wait_ms: null}, failures: {known: 2, count: 0},
        compactions: {count: null, sessions: 0}, ttft: {count: 0, p50_ms: null, p95_ms: null}},
    }]);
    expect((await load(user, '?days=7')).efficiency.overall).toEqual(efficiency.projects[0].recent);
    expect((await load(user, '?days=90')).efficiency.projects[0]).toMatchObject({
      earlier: null, recent: efficiency.overall,
    });
  });

  it('unions recorded intervals within a session and lane, excluding turns, while preserving token subsets', async () => {
    const user = await account('clock');
    const agent: Event = {kind: 'tool', tool: 'agent', action: 'agent_wait', start: 0, end: 500};
    await session(user, 'primary', [
      {kind: 'round', start: 0, end: 1200},
      agent, {...agent, start: 200, end: 700, state: 'failed'},
      {kind: 'tool', tool: 'read_file', start: 400, end: 800},
      {kind: 'tool', tool: 'list_dir', duration: 100, end: 850},
      {kind: 'tool', tool: 'read_file', start: 870},
      {kind: 'model', action: 'api_retry', start: 650, duration: 100},
      {kind: 'model', action: 'turn_ttft', start: 200, end: 250},
      {kind: 'tool', tool: 'write_stdin', action: 'command_poll', start: 950, end: 1100},
      {kind: 'model', action: 'compaction', end: 900},
      {kind: 'message', input: 10, output: 3, cached: 4, reasoning: 2},
      {kind: 'model', input: 8, output: 0, cached: 3, reasoning: 0, total: 8},
    ]);
    await session(user, 'concurrent', [agent]);
    const overview = await load(user);
    expect(overview.sessions.find(s => s.id === 'primary')).toEqual({
      id: 'primary', title: 'Title primary', project_name: null, last_active: expect.any(String),
      elapsed_ms: 1200, timed_ms: 1000, unmeasured_ms: 200, wait_ms: 900,
      tools: 6, retries: 1, failures: 1, usage: {input: 18, output: 3, cached: 7, reasoning: 2, total: 21},
      partial: noGaps,
    });
    expect(overview.sessions.find(s => s.id === 'concurrent')).toMatchObject({timed_ms: 500, wait_ms: 500, usage: unknown});
    expect(overview.summary).toMatchObject({timed_ms: 1500, wait_ms: 1400,
      paired: {timed_ms: 1500, wait_ms: 1400, count: 2}, coverage: {timed: 2, waiting: 2, total: 1}});
    const lanes = new Map(overview.actions.map(a => [a.lane, a]));
    expect(lanes.has('turns')).toBe(false);
    expect(lanes.has('unmeasured')).toBe(false);
    expect(lanes.get('agent_wait')).toEqual({lane: 'agent_wait', count: 3, timed: 3, duration_ms: 1200});
    expect(lanes.get('read')).toEqual({lane: 'read', count: 3, timed: 2, duration_ms: 450});
    expect(lanes.get('compaction')).toEqual({lane: 'compaction', count: 1, timed: 0, duration_ms: null});
    expect(lanes.get('api_retry')).toMatchObject({count: 1, timed: 1, duration_ms: 100});
    expect(lanes.get('model')).toMatchObject({count: 1, timed: 0, duration_ms: null});
    expect(JSON.stringify(overview)).not.toContain('Private transcript');
    expect(JSON.stringify(overview)).not.toContain(hash('primary'));
    expect(JSON.stringify(overview)).not.toContain(hash('0'));
  });

  it('distinguishes explicit zero, a measured parent only, an unplaced duration and absent counters', async () => {
    const user = await account('nullable');
    await session(user, 'zero', [{kind: 'tool', tool: 'other', action: 'sleep', start: 20, end: 20},
      {kind: 'model', total: 0}]);
    await session(user, 'parent', [{kind: 'round', start: 100, end: 350}, {kind: 'tool', tool: 'web', duration: 123}]);
    await session(user, 'point', [{kind: 'message', start: 100, input: 0}]);
    const overview = await load(user);
    const byId = new Map(overview.sessions.map(s => [s.id,s]));
    expect(byId.get('zero')).toMatchObject({timed_ms: 0, elapsed_ms: 0, unmeasured_ms: 0, wait_ms: 0,
      usage: {...unknown, total: 0}, tools: 1, failures: 0, retries: null});
    expect(byId.get('parent')).toMatchObject({timed_ms: null, elapsed_ms: 250, unmeasured_ms: 250, wait_ms: null});
    expect(byId.get('point')).toMatchObject({timed_ms: null, elapsed_ms: null, wait_ms: null,
      usage: {...unknown, input: 0}, tools: null, failures: null, retries: null});
    expect(overview.actions.find(a => a.lane === 'web')).toMatchObject({count: 1, timed: 0, duration_ms: null});
  });

  it('checks current anchor keys, imported aliases and foreign message references before counting', async () => {
    const user = await account('anchors');
    await session(user, 'original', [{kind: 'message', total: 4}]);
    await session(user, 'another', [{kind: 'message', total: 9}]);
    const total = async () => (await load(user)).sessions.find(s => s.id === 'original')!.usage.total;
    expect(await total()).toBe(4);
    await raw`UPDATE messages SET external_message_id=NULL WHERE id='m-original'`;
    expect(await total()).toBeNull();
    await raw`INSERT INTO message_sync_keys(session_id, external_id, message_id)
      VALUES ('original', ${hash('original') + ':1'}, 'm-original')`;
    expect(await total()).toBe(4);
    await raw`UPDATE messages SET external_message_id=${hash('new') + ':2'} WHERE id='m-original'`;
    expect(await total()).toBeNull();
    await raw`UPDATE session_stats SET message_id='m-another',message_key=${hash('another') + ':1'} WHERE session_id='original'`;
    expect(await total()).toBeNull();
  });

  it('combines owner-only board waits with overlapping tools without exposing any decision material', async () => {
    const user = await account('board');
    await session(user, 'board-session', [{kind: 'tool', tool: 'agent', action: 'agent_wait', start: 0, end: 500}]);
    await raw`INSERT INTO tasks (id, title, owner_user_id) VALUES ('board-task', 'Private task', ${user.id})`;
    const native = randomUUID(), requestId = randomUUID(), external = 'device:codex:' + native;
    await raw`UPDATE sessions SET task_id='board-task', agent_name='codex', device_id='device',
      external_key=${external} WHERE id='board-session'`;
    await raw`INSERT INTO plugin_instances (id, owner_user_id, device_id, label, token_hash, desired_config, credential_expires_at)
      VALUES ('plugin', ${user.id}, 'device', 'Private device', ${hash(randomUUID())},
        '{"schema_version":1,"sync_enabled":true,"poll_seconds":30}',now()+interval '1 day')`;
    await raw`INSERT INTO connection_sessions(instance_id,session_id,purpose,local_key)
      VALUES ('plugin','board-session','upload',${external})`;
    const history = [
      {action: 'create', revision: 1, at: new Date(epoch + 100).toISOString(), text: 'Private question'},
      {action: 'answer', revision: 1, at: new Date(epoch + 600).toISOString(), text: 'Private answer'},
    ];
    await raw`INSERT INTO approval_questions (id,owner_id,session_id,task_id,instance_id,device_id,agent,
        native_id,run_id,grant_created_at,state,can_clarify,request_hash,question,history,expires_at)
      SELECT ${requestId},${user.id},session_id,'board-task',instance_id,'device','codex',
        ${native},${randomUUID()},created_at,'consumed',false,'secret','{"title":"Private title"}',${JSON.stringify(history)}::text::jsonb,now()
      FROM connection_sessions WHERE instance_id='plugin'`;
    const visible = await load(user);
    expect(visible.sessions[0]).toMatchObject({timed_ms: 600, wait_ms: 600, elapsed_ms: 600});
    expect(visible.efficiency.overall.waiting).toEqual({count: 1, wait_ms: 600, timed_ms: 600});
    expect(visible.actions.find(a => a.lane === 'decision')).toEqual({lane: 'decision', count: 1, timed: 1, duration_ms: 500});
    for (const privateValue of [requestId, native, 'Private', 'board-task']) expect(JSON.stringify(visible)).not.toContain(privateValue);
    await raw`UPDATE users SET component_preferences='{"contextapproval":false}' WHERE id=${user.id}`;
    const hidden = await load(user);
    expect(hidden.actions.map(a => a.lane)).toEqual(['agent_wait']);
    expect(hidden.sessions[0]).toMatchObject({timed_ms: 500, wait_ms: 500});
    expect(hidden.efficiency.overall.waiting).toEqual({count: 1, wait_ms: 500, timed_ms: 500});
    await raw`UPDATE users SET component_preferences='{}' WHERE id=${user.id}`;
    await raw`UPDATE plugin_instances SET revoked=true WHERE id='plugin'`;
    expect(await load(user)).toEqual(hidden);
  });
});
