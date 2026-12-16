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

const bytes = (data: unknown) => Buffer.byteLength(JSON.stringify(data), 'utf8');
const root = 'https://pcp.test/api/v1/stats/context-usage';

describe.skipIf(!safe)('core context bandwidth and private Stats reports (isolated PostgreSQL)', () => {
  const name = 'pcp_test_usage_' + randomUUID().replaceAll('-', '');
  const token = randomBytes(32).toString('hex');
  let created = false;
  let sql: ReturnType<typeof postgres>;
  let route: typeof import('../src/app/api/v1/stats/context-usage/route');
  let web: typeof import('../src/lib/web-session');
  let usage: typeof import('../src/lib/context-usage');
  let owner: string, admin: string;

  beforeAll(async () => {
    if (!safe || !target || !base) throw new Error('Context usage tests require an isolated test database');
    const bootstrap = postgres(base, {max:1});
    try {
      await bootstrap`CREATE DATABASE ${bootstrap(name)}`;
      created = true;
    } finally { await bootstrap.end(); }
    target.pathname = '/' + name;
    vi.stubEnv('DATABASE_URL', target.href);
    vi.stubEnv('PCP_STATS_ENABLED', 'true');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '1');
    vi.stubEnv('PCP_ADMIN_TOKEN', token);
    vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
    execFileSync(process.execPath, ['scripts/deploy-init.js'], {env:process.env, stdio:'pipe', timeout:20_000});
    sql = postgres(target.href, {onnotice: () => {}});
    await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin) VALUES
      ('owner','https://id.test','one','One',false),('other','https://id.test','two','Two',true)`;
    await sql`INSERT INTO tasks(id,title,owner_user_id)
      SELECT id,'Private title','owner' FROM unnest(ARRAY['eligible','gates','data','warnings','safe','later','legacy']) t(id)`;
    await sql`INSERT INTO tasks(id,title,owner_user_id) VALUES ('foreign','Hidden','other')`;
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id,archived,class,mode) VALUES
      ('mine','Private','eligible','owner',false,'trusted','wild'),
      ('group','Private','eligible','owner',false,'group','wild'),
      ('archived','Private','eligible','owner',true,'trusted','wild'),
      ('locked','Private','eligible','owner',false,'trusted','locked'),
      ('theirs','Private','foreign','other',false,'trusted','wild')`;
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id)
      SELECT id,'Private',task,'owner' FROM (VALUES
        ('discovery','gates'),('gate','gates'),('one','data'),('two','data'),('breadth','warnings'),('volume','warnings'),
        ('share','warnings'),('low','safe'),('small','safe'),('moved','later'),('old','legacy'),
        ('mixed','eligible'),('empty_pages','eligible'),('earlier','eligible')) t(id,task)`;
    web = await import('../src/lib/web-session');
    route = await import('../src/app/api/v1/stats/context-usage/route');
    usage = await import('../src/lib/context-usage');
    owner = (await web.createWebSession('owner')).sessionValue;
    admin = (await web.createWebSession('other')).sessionValue;
  }, 30000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql?.end();
    if (!created || !base) return;
    const bootstrap = postgres(base, {max:1});
    try { await bootstrap`DROP DATABASE ${bootstrap(name)} WITH (FORCE)`; }
    finally { await bootstrap.end(); }
  });

  async function read(query = '', status = 200, cookie: string | null = owner, bearer?: string) {
    const headers: Record<string,string> = {};
    if (cookie) headers.cookie = web.SESSION_COOKIE+'='+cookie;
    if (bearer) headers.authorization = 'Bearer '+bearer;
    const res = await route.GET(new NextRequest(root+query,{headers}));
    const data = await res.json();
    expect(res.status, data.code).toBe(status);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    return data;
  }

  async function event(sessionId: string, taskId: string, total: number, other: number, targets: string[]) {
    const details = {
      v:2, task_id:taskId, kind:'detail', level:'direct', bytes:total, other_task_bytes:other,
      content_bytes:total, external_content_bytes:other, read_tasks:targets, read_sessions:[],
      other_session_bytes:0, other_tasks:targets, other_sessions:[],
    };
    await sql`INSERT INTO events(id,session_id,actor,action,details_json)
      VALUES (${randomUUID()},${sessionId},'user:owner','context.usage',${sql.json(details)})`;
  }

  it('requires current owner credentials and rejects foreign, group, locked and archived homes', async () => {
    await read('',401,null);
    await read('',403,null,token);
    await read('',401,(await web.createWebSession('owner', new Date(0))).sessionValue);
    await read('?session_id=mine',404,admin);
    await read('?task_id=eligible',404,admin);
    await read('?task_id=foreign',404);
    for (const id of ['theirs','group','archived','locked','missing']) {
      await read('?session_id='+id,404);
      await read('?session_id='+id+'&task_id=eligible',404);
    }
    await read('?session_id=mine&task_id=foreign',404);
    await read('?session_id=mine&task_id=missing',404);
    await read('?session_id=mine&task_id=eligible',404,admin);
    for (const invalid of ['?days=', '?days=01', '?days=-1', '?days=366', '?days=7&days=7', '?session_id=',
      '?session_id=mine&task_id=', '?session_id=mine&task_id=..', '?session_id=mine&task_id=a%2Fb',
      '?session_id=mine&task_id=eligible&session_id=one', '?task_id=eligible&task_id=eligible', '?owner_id=owner',
      '?warning_page=', '?warning_page=0', '?warning_page=01', '?warning_page=-1', '?warning_page=1.5',
      '?warning_page=1000000000', '?warning_page=1&warning_page=2']) {
      await read(invalid,400);
    }
    expect(await read('?session_id=mine&days=365')).toMatchObject({days:365,status:'unmeasured',requests:0,reasons:[]});
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP','members');
    try { await read('',403); }
    finally { vi.stubEnv('PCP_OIDC_REQUIRED_GROUP',''); }
    const entry = {ownerId:'owner',taskId:'eligible',sessionId:'mine',kind:'L1',level:'L1',response:{},references:[]} as const;
    for (const sessionId of ['theirs','group','archived','locked','missing']) await usage.recordContextUsage({...entry,sessionId});
    await usage.recordContextUsage({...entry,taskId:'foreign'});
    await usage.recordContextUsage({...entry,ownerId:'other'});
    expect(await read('?task_id=eligible')).toMatchObject({status:'unmeasured',requests:0});
    await usage.recordContextUsage(entry);
    expect(await read('?task_id=eligible')).toMatchObject({status:'measured',requests:1,bytes:2});
    expect(await read('',200,admin)).toMatchObject({status:'unmeasured',requests:0});
    await sql`UPDATE sessions SET owner_user_id='other',task_id='foreign' WHERE id='mine'`;
    expect(await read('?task_id=eligible')).toMatchObject({status:'unmeasured',requests:0});
    expect(await read('?session_id=mine',200,admin)).toMatchObject({status:'unmeasured',requests:0});
  });

  it('keeps core measurements when Stats is off and resumes displaying them on re-enable', async () => {
    const data = {ownerId:'owner',taskId:'gates',sessionId:'gate',kind:'L1',level:'L1',response:{},references:[]} as const;
    vi.stubEnv('PCP_STATS_ENABLED','false');
    try {
      await usage.recordContextUsage(data);
      expect(await read('?task_id=gates')).toEqual({disabled:true});
    } finally { vi.stubEnv('PCP_STATS_ENABLED','true'); }
    await sql`UPDATE users SET component_preferences='{"contextstats":false}' WHERE id='owner'`;
    try {
      await usage.recordContextUsage(data);
      expect(await read('?session_id=gate')).toEqual({disabled:true});
    } finally { await sql`UPDATE users SET component_preferences='{}' WHERE id='owner'`; }
    expect(await read('?session_id=gate')).toMatchObject({days:30,requests:2,bytes:4,status:'measured'});
  });

  it('measures empty L1 checks separately from missing data and preserves the JSON Rules savings', async () => {
    const sessionId = 'receipt';
    const path = '?session_id='+sessionId+'&warning_page=1';
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id) VALUES ('receipt','Receipt','eligible','owner')`;
    expect(await read(path)).toMatchObject({status:'unmeasured',requests:0,bytes:0,l1:null});
    const response = {unchanged:true,rules_unchanged:true,history:[],revision:'private-receipt'};
    const withRules = {...response,rules_unchanged:false,rules:'私有 rules'};
    const full = {...withRules,unchanged:false,history:['Private history 📎']};
    const l1 = {full,withRules,result:'unchanged',noContent:true} as const;
    const check = {ownerId:'owner',taskId:'eligible',sessionId,kind:'L1',level:'L1',response,references:[],l1} as const;
    const rules = bytes(withRules)-bytes(response);
    const history = bytes(full)-bytes(withRules);
    await usage.recordContextUsage(check);
    const [row] = await sql`SELECT details_json AS d FROM events WHERE session_id=${sessionId} AND action='context.usage'`;
    expect(row.d).toMatchObject({bytes:0,l1:{result:'unchanged',no_content:true,full_bytes:bytes(full),
      rules_saved_bytes:rules,history_saved_bytes:history+bytes(response)}});
    expect(JSON.stringify(row.d)).not.toMatch(/private|私有|📎/i);
    const empty = await read(path);
    expect(empty).toMatchObject({
      status:'measured',requests:1,bytes:0,legacy_requests:0,home_sessions:1,content_reads:0,
      warning_sessions:0,warning_page:{page:1,items:[]},reasons:[],
      l1:{requests:1,bytes:0,history:0,last_history_at:null,rules_only:0,unchanged:1,
        full_bytes:bytes(full),history_saved_bytes:history+bytes(response),rules_saved_bytes:rules},
      by_kind:[{kind:'L1',requests:1,bytes:0}],by_level:[{level:'L1',requests:1,bytes:0}],
    });
    await usage.recordContextUsage({...check,l1:{...l1,noContent:false}});
    const mixed = await read(path);
    expect(mixed).toMatchObject({status:'measured',requests:2,bytes:bytes(response),
      l1:{requests:2,bytes:bytes(response),unchanged:2,full_bytes:2*bytes(full),
        rules_saved_bytes:2*rules,history_saved_bytes:2*history+bytes(response)}});
    expect(mixed.l1.bytes+mixed.l1.rules_saved_bytes+mixed.l1.history_saved_bytes).toBe(mixed.l1.full_bytes);
  });

  it('ignores empty-body hints on other operations, changed L1 responses and referenced checks', async () => {
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id) VALUES ('regular','Regular','eligible','owner')`;
    const response = {unchanged:true};
    const l1 = {full:response,withRules:response,result:'unchanged',noContent:true} as const;
    const check = {ownerId:'owner',taskId:'eligible',sessionId:'regular',kind:'L1',level:'L1',response,references:[],l1} as const;
    await usage.recordContextUsage({...check,kind:'list'});
    await usage.recordContextUsage({...check,l1:{...l1,result:'history'}});
    await usage.recordContextUsage({...check,l1:{...l1,result:'rules_only'}});
    await usage.recordContextUsage({...check,references:[{taskId:'eligible',value:response}]});
    expect(await read('?session_id=regular')).toMatchObject({requests:4,bytes:4*bytes(response),
      l1:{requests:3,history:1,rules_only:1,unchanged:1,history_saved_bytes:0,rules_saved_bytes:0}});
    await usage.recordContextUsage(check);
    expect(await read('?session_id=regular')).toMatchObject({requests:5,bytes:4*bytes(response),
      l1:{requests:4,unchanged:2,history_saved_bytes:bytes(response),rules_saved_bytes:0}});
  });

  it('rejects malformed or unmarked zero-byte rows even when other counters balance', async () => {
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id) VALUES ('malformed','Malformed','eligible','owner')`;
    const receipt = {result:'unchanged',full_bytes:180,history_saved_bytes:120,rules_saved_bytes:60};
    const l1 = {...receipt,no_content:true};
    const base = {v:2,kind:'L1',level:'L1',task_id:'eligible',bytes:0,other_task_bytes:0,other_session_bytes:0,
      content_bytes:0,external_content_bytes:0,other_tasks:[],other_sessions:[],read_tasks:[],read_sessions:[]};
    const invalid = [
      base, {...base,l1:receipt}, {...base,l1,v:1}, {...base,l1,kind:'list'}, {...base,l1,level:'L2'},
      {...base,l1:{...l1,no_content:false}}, {...base,l1:{...l1,no_content:'true'}},
      {...base,l1:{...l1,result:'rules_only'}}, {...base,l1:{...l1,result:'history'}},
      {...base,l1:{...l1,full_bytes:181}}, {...base,l1:{...l1,full_bytes:60,history_saved_bytes:0}},
      {...base,bytes:1,l1:{...l1,full_bytes:181}}, {...base,l1,other_task_bytes:1},
      ...['other_tasks','other_sessions','read_tasks','read_sessions'].map(key=>({...base,l1,[key]:['ref']})),
    ];
    await sql`INSERT INTO events(id,session_id,actor,action,details_json)
      SELECT gen_random_uuid()::text,'malformed','user:owner','context.usage',d
      FROM jsonb_array_elements(${JSON.stringify(invalid)}::text::jsonb) AS invalid_event(d)`;
    expect(await read('?session_id=malformed')).toMatchObject({
      status:'unmeasured',requests:0,bytes:0,l1:null,home_sessions:0,by_kind:[],by_level:[],
    });
  });

  it('measures UTF-8 JSON and disjoint references once without logging response text or source identifiers', async () => {
    const home = {ownerId:'owner',taskId:'data',sessionId:'one'};
    const same = {text:'Private 📎'}, sibling = {text:'å'}, remote = {text:'源'}, task = {title:'Hidden'};
    const response = {messages:[same,sibling,remote,task],cursor:'private-cursor'};
    const references = [
      {taskId:'data',sessionId:'one',value:same}, {taskId:'data',sessionId:'two',value:sibling},
      {taskId:'sensitive-task',sessionId:'sensitive-session',value:remote}, {taskId:'sensitive-task',value:task},
    ];
    await usage.recordContextUsage({...home,kind:'list',level:'L2',response,references});
    const other = {taskId:'sensitive-task',sessionId:'sensitive-session',value:remote,content:[remote.text]};
    await usage.recordContextUsage({...home,kind:'history',level:'direct',response:remote,references:[other]});
    await usage.recordContextUsage({...home,sessionId:'two',kind:'search',level:'L3',response:remote,references:[other]});
    const first = await read('?session_id=one');
    expect(first).toEqual({
      days:30,status:'measured',reasons:[],home_sessions:1,warning_sessions:0,
      legacy_requests:0,l1:null,content_reads:1,content_sessions:1,content_bytes:3,external_content_bytes:3,
      requests:2,bytes:bytes(response)+bytes(remote),
      other_task_bytes:bytes(task)+2*bytes(remote),other_session_bytes:bytes(sibling)+2*bytes(remote),
      other_tasks:1,other_sessions:2,
      by_kind:[{kind:'history',requests:1,bytes:bytes(remote)},{kind:'list',requests:1,bytes:bytes(response)}],
      by_level:expect.arrayContaining([{level:'direct',requests:1,bytes:bytes(remote)},{level:'L2',requests:1,bytes:bytes(response)}]),
    });
    expect(await read('?task_id=data')).toMatchObject({
      home_sessions:2,other_tasks:1,other_sessions:2,requests:3,bytes:bytes(response)+2*bytes(remote),
    });
    const stored = await sql`SELECT details_json FROM events WHERE action='context.usage' AND session_id IN ('one','two')`;
    expect(stored).toHaveLength(3);
    expect(JSON.stringify(stored)).not.toMatch(/sensitive|private|messages|cursor|title|Hidden|📎|å|源/i);
    expect(stored[0].details_json.other_tasks[0]).toMatch(/^[a-f0-9]{64}$/);
  });

  it('separates discovery bandwidth from reading several sessions under a single task', async () => {
    const entries = Array.from({length:6},(_,i)=>({value:'x'.repeat(46000),taskId:'listed-'+i}));
    const who = {ownerId:'owner',taskId:'gates',sessionId:'discovery'};
    await usage.recordContextUsage({...who,kind:'list',level:'L3',response:entries,references:entries});
    expect(await read('?session_id=discovery')).toMatchObject({status:'measured',other_tasks:6,reasons:[]});
    const references=entries.slice(0,5).map((_,i)=>({taskId:'gates',sessionId:'session-'+i,value:'preview',content:['preview']}));
    await usage.recordContextUsage({...who,kind:'detail',level:'direct',response:references,references});
    expect(await read('?session_id=discovery')).toMatchObject({
      status:'warning',reasons:['breadth'],other_sessions:5,other_session_bytes:45,
    });
  });

  it('counts mixed external reads once and excludes metadata from both sides of the share', async () => {
    const scope = {ownerId:'owner',sessionId:'mixed',taskId:'eligible',level:'direct'} as const;
    const text = (n:number) => 'x'.repeat(n*1024);
    const refs = [
      {taskId:'outside', value:text(150)},
      {taskId:'eligible', sessionId:'other', value:text(140)},
      {taskId:'outside', sessionId:'both', value:text(10)},
      {taskId:'eligible', sessionId:'mixed', value:text(300)},
    ];
    await usage.recordContextUsage({...scope,kind:'detail',response:refs.map(r=>r.value),
      references:refs.map(r=>({...r,content:[r.value]}))});
    await usage.recordContextUsage({...scope,kind:'search',response:{title:text(400)},references:[]});
    expect(await read('?session_id=mixed')).toMatchObject({
      requests:2,status:'warning',reasons:['volume','share'],content_reads:1,
      content_bytes:600*1024,external_content_bytes:300*1024,
    });
  });

  it('keeps empty transcripts and title-only session previews in traffic without raising drift', async () => {
    const scope = {ownerId:'owner',sessionId:'empty_pages',taskId:'eligible',level:'direct'} as const;
    const references = Array.from({length:6},(_,i)=>({
      taskId:'outside-'+i,sessionId:'empty-'+i,value:{title:'x'.repeat(48000),recent:[]},content:[],
    }));
    await usage.recordContextUsage({...scope,kind:'detail',response:references.map(r=>r.value),references});
    for (const ref of references) {
      const response = {source:ref.value,messages:[]};
      await usage.recordContextUsage({...scope,kind:'history',response,references:[{...ref,value:response,content:[null,'','   ']}]});
    }
    expect(await read('?session_id=empty_pages')).toMatchObject({
      requests:7,status:'measured',reasons:[],other_tasks:6,other_sessions:6,
      content_reads:0,content_bytes:0,external_content_bytes:0,
    });
  });

  it('retains prior traffic without inventing history or savings for v1 measurements', async () => {
    const earlier = {v:1,task_id:'eligible',kind:'history',level:'direct',bytes:500000,
      other_task_bytes:490000,other_session_bytes:490000,other_tasks:['a','b','c','d','e'],other_sessions:['s']};
    await sql`INSERT INTO events(id,session_id,actor,action,details_json)
      VALUES (${randomUUID()},'earlier','user:owner','context.usage',${sql.json(earlier)})`;
    expect(await read('?session_id=earlier')).toMatchObject({
      requests:1,legacy_requests:1,bytes:500000,l1:null,status:'measured',reasons:[],content_reads:0,
    });
  });

  it('evaluates breadth, total volume and share within each session and warns without denying reads', async () => {
    await event('breadth','warnings',100,15,['a','b','c']);
    await event('breadth','warnings',100,12,['b','d','e']);
    await event('volume','warnings',600000,262144,['a']);
    await event('share','warnings',32768,16384,['a']);
    expect(await read('?session_id=breadth')).toMatchObject({status:'warning',reasons:['breadth'],other_tasks:5});
    expect(await read('?session_id=volume')).toMatchObject({status:'warning',reasons:['volume']});
    expect(await read('?session_id=share')).toMatchObject({status:'warning',reasons:['share']});
    expect(await read('?task_id=warnings')).toMatchObject({
      status:'warning',reasons:['breadth','volume','share'],requests:4,home_sessions:3,warning_sessions:3,
      other_tasks:5,other_sessions:0,other_task_bytes:278555,other_session_bytes:0,
    });
    await event('small','safe',32767,32000,['a','b','c']);
    await event('low','safe',524288,262143,['d','e','f']);
    // Combined totals cross all three thresholds. Neither session does.
    expect(await read('?task_id=safe')).toMatchObject({
      status:'measured',reasons:[],home_sessions:2,warning_sessions:0,other_tasks:6,other_task_bytes:294143,
    });
  });

  it('pages only flagged home sessions, rechecks the owner and excludes source details', async () => {
    await sql`INSERT INTO tasks(id,title,owner_user_id) VALUES ('flags','Flagged task','owner')`;
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id)
      SELECT 'reader-'||n,CASE WHEN n=1 THEN repeat('R',300) ELSE 'Reader '||n END,'flags','owner'
      FROM generate_series(1,7) n`;
    for (let i=1;i<=7;i++) {
      await event('reader-'+i,'flags',40000,30000,i===1 ? ['ref1','ref2','ref3','ref4','ref5'] : ['ref1']);
    }
    // Six recent events with the same timestamp need a stable ID tiebreak.
    await sql`UPDATE events SET created_at=now()-(CASE WHEN session_id='reader-7' THEN 45 ELSE 1 END)*interval '1 day'
      WHERE action='context.usage' AND details_json->>'task_id'='flags'`;
    const query = '?task_id=flags&warning_page=';
    expect(await read('?task_id=flags')).not.toHaveProperty('warning_page');
    const first = await read(query+'1');
    expect(first.warning_sessions).toBe(6);
    expect(first.warning_page.items.map((r:{session_id:string})=>r.session_id))
      .toEqual(['reader-1','reader-2','reader-3','reader-4','reader-5']);
    expect(first.warning_page.items[0]).toEqual({
      session_id:'reader-1',title:'R'.repeat(180),content_bytes:40000,external_content_bytes:30000,
      last_external_at:expect.any(String),read_tasks:5,read_sessions:0,reasons:['breadth','share'],
    });
    expect(first.warning_page.items[1].reasons).toEqual(['share']);
    expect(JSON.stringify(first)).not.toMatch(/ref[1-5]|Flagged task|Reader 6|Reader 7/);
    const second = await read(query+'2');
    expect(second.warning_page.items).toHaveLength(1);
    expect(second.warning_page.items[0].session_id).toBe('reader-6');
    expect((await read(query+'2&days=90')).warning_page.items).toHaveLength(2);
    expect((await read(query+'3')).warning_page).toEqual({page:3,items:[]});
    expect((await read('?session_id=reader-1&warning_page=1')).warning_page.items)
      .toEqual([first.warning_page.items[0]]);
    await read(query+'1',404,admin);
    await read(query+'1',401,null);
    await sql`UPDATE sessions SET mode='locked' WHERE id='reader-1'`;
    await sql`UPDATE sessions SET archived=true WHERE id='reader-2'`;
    await sql`UPDATE sessions SET owner_user_id='other',task_id='foreign' WHERE id='reader-3'`;
    const current = await read(query+'1');
    expect(current.warning_sessions).toBe(3);
    expect(current.warning_page.items.map((r:{session_id:string})=>r.session_id))
      .toEqual(['reader-4','reader-5','reader-6']);
    expect((await read('?warning_page=1',200,admin)).warning_page.items).toEqual([]);
    await read('?session_id=reader-1&warning_page=1',404);
  });

  it('keeps a task warning visible across reassignment without pooling the two tasks', async () => {
    await sql`INSERT INTO tasks(id,title,owner_user_id) VALUES ('before','Before','owner'),('after','After','owner')`;
    await sql`INSERT INTO sessions(id,title,task_id,owner_user_id) VALUES ('transfer','Moved','before','owner')`;
    await event('transfer','before',32768,32768,['a']);
    await sql`UPDATE sessions SET task_id='after' WHERE id='transfer'`;
    await event('transfer','after',65536,0,[]);
    const session = '?session_id=transfer&warning_page=1';
    const original = await read(session+'&task_id=before');
    expect(original).toMatchObject({status:'warning',reasons:['share'],requests:1,content_bytes:32768});
    expect(original.warning_page).toEqual((await read('?task_id=before&warning_page=1')).warning_page);
    expect(await read(session+'&task_id=after')).toMatchObject({status:'measured',requests:1,content_bytes:65536});
    expect(await read(session)).toMatchObject({status:'measured',requests:2,content_bytes:98304});
    expect(await read(session+'&task_id=safe')).toMatchObject({status:'unmeasured',requests:0});
    await sql`UPDATE tasks SET owner_user_id='other' WHERE id='before'`;
    await read(session+'&task_id=before',404);
    await read(session+'&task_id=before',404,admin);
    expect(await read(session)).toMatchObject({status:'measured',requests:1,content_bytes:65536});
  });

  it('uses retrieval time, excludes corrupt and future rows and preserves the original task across moves', async () => {
    await event('moved','later',90,40,['a']);
    await sql`UPDATE sessions SET task_id='legacy' WHERE id='moved'`;
    expect(await read('?task_id=later')).toMatchObject({requests:1,bytes:90});
    expect(await read('?task_id=legacy')).toMatchObject({status:'unmeasured'});
    await event('old','legacy',80,3,['one']);
    await sql`UPDATE events SET created_at=now()-interval '2 days' WHERE session_id='old' AND action='context.usage'`;
    await event('old','legacy',12,13,['two']);
    await event('old','legacy',8,4,['three']);
    await sql`UPDATE events SET created_at=now()+interval '1 day' WHERE session_id='old' AND details_json->>'bytes'='8'`;
    await sql`INSERT INTO events(id,session_id,actor,action,details_json) VALUES
      ('incomplete','old','user:owner','context.usage','{"v":1,"task_id":"legacy","bytes":12}'),
      ('other','old','user:other','context.usage','{"v":1,"task_id":"legacy","bytes":23}'),
      ('bad','old','user:owner','context.usage',
        '{"v":1,"task_id":"legacy","kind":"list","level":"L2","bytes":"x","other_task_bytes":1,
          "other_session_bytes":2,"other_tasks":[],"other_sessions":[]}')`;
    expect(await read('?session_id=old&days=1')).toEqual({
      days:1,status:'unmeasured',reasons:[],requests:0,bytes:0,home_sessions:0,warning_sessions:0,
      legacy_requests:0,l1:null,content_reads:0,content_sessions:0,content_bytes:0,external_content_bytes:0,
      other_tasks:0,other_sessions:0,other_task_bytes:0,other_session_bytes:0,by_kind:[],by_level:[],
    });
    expect(await read('?task_id=legacy&days=7')).toMatchObject({requests:1,bytes:80,status:'measured'});
    await sql`UPDATE tasks SET owner_user_id='other' WHERE id='later'`;
    expect(await read('?session_id=moved')).toMatchObject({status:'unmeasured'});
  });
});
