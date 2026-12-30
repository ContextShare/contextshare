import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authRequest, expectJson, expectStatus, loginFor, type Login } from './route-request';
import { readFileSync } from 'node:fs';
import { isolatedPostgres, type TestSql } from './isolated-postgres';

const fixture = isolatedPostgres('task_versions');
describe.skipIf(!fixture.enabled)('task history (PostgreSQL)', () => {
  let raw: TestSql;
  let owner: Login, member: Login;
  let history: typeof import('../src/app/api/v1/tasks/[id]/versions/route');
  let revert: typeof import('../src/app/api/v1/tasks/[id]/versions/[versionId]/revert/route');
  let task: typeof import('../src/app/api/v1/tasks/[id]/route');
  beforeAll(async () => {
    raw = await fixture.setup();
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES
      ('owner','https://id.test','owner','Owner'),('member','https://id.test','member','Member')`;
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('a','First','owner'),('b','Second','owner'),('c','Third','owner')`;
    await raw.unsafe(readFileSync('drizzle/034_task_versions.sql','utf8'));
    owner = await loginFor('owner');
    member = await loginFor('member');
    history = await import('../src/app/api/v1/tasks/[id]/versions/route');
    revert = await import('../src/app/api/v1/tasks/[id]/versions/[versionId]/revert/route');
    task = await import('../src/app/api/v1/tasks/[id]/route');
  }, 30000);
  afterAll(fixture.close);
  const patch = (id: string, body: Record<string, unknown>, user = owner) =>
    task.PATCH(authRequest('/api/v1/tasks/' + id, 'PATCH', user, body), {params:{id}});
  const versions = (id: string, user: Login | null, query = '') =>
    history.GET(authRequest('/api/v1/tasks/' + id + '/versions' + query, 'GET', user), {params:{id}});
  const revisions = (id:string, user=owner, query='') =>
    versions(id, user, '?field=task' + query);
  const saveRevision = (id:string, body:Record<string,unknown>, user=owner) =>
    history.POST(authRequest('/api/v1/tasks/' + id + '/versions', 'POST', user, body), {params:{id}});

  it('pages the six editable task fields without disclosing sensitive, moved or linked records',async()=>{
    await raw`INSERT INTO tasks(id,title,description,external_key,owner_user_id,due_at)
      VALUES ('fields','First','Text','Private plugin key','owner','2026-04-02T12:34:00Z')`;
    await raw`UPDATE tasks SET position=90,generated_title='Private generated title' WHERE id='fields'`;
    for (let i=1;i<=6;i++) await raw`UPDATE tasks SET title=${'Field '+i} WHERE id='fields'`;
    const response = await revisions('fields');
    expect(response.headers.get('cache-control')).toContain('no-store');
    const first = await response.json();
    expect(first.read_only).toBe(false);
    expect(first.items).toHaveLength(5);
    expect(first.items[0].saved).toEqual({title:'Field 6',description:'Text',priority:null,
      expected_turns:null,due_at:'2026-04-02T12:34:00.000Z',completed:false});
    expect(first.current).toEqual(first.items[0].saved);
    expect(JSON.stringify(first)).not.toMatch(/Private|owner_user_id|position|parent_id|topic_id|external_key/);
    const second = await (await revisions('fields',owner,'&before='+first.next)).json();
    expect(second.items.map((item:{saved:{title:string}})=>item.saved.title)).toEqual(['Field 1','First']);
    expect(second.items[1].action).toBe('task.created');
    expect(second.next).toBeNull();
    expect((await expectJson(versions('fields',null,'?field=task&before=bad'), 401)).code).toBe('UNAUTHORIZED');
    expect(await expectJson(revisions('fields',owner,'&before=bad'), 400, 'private, no-store')).toEqual({
      error:'Unable to list task versions: task history / list versions - invalid history cursor',
    });
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES ('fields-linked','Work','member','fields')`;
    const linked = await expectStatus(task.GET(authRequest('/api/v1/tasks/fields', 'GET', member), {params:{id:'fields'}}), 200);
    expect(linked.headers.get('cache-control')).toContain('no-store');
    expect(await linked.json()).toMatchObject({viewer_is_owner:false});
    await expectStatus(revisions('fields',member), 404);
    expect((await (await revisions('fields')).json()).read_only).toBe(true);
    const restore = {confirm:true,version_id:first.items[1].id,expected_revision:first.revision};
    await expectStatus(saveRevision('fields',restore,member), 404);
    await expectStatus(saveRevision('fields',restore), 404);
  });

  it('requires review, refuses foreign revisions and appends a restore without changing placement, ownership or links',async()=>{
    await raw`INSERT INTO tasks(id,title,description,priority,owner_user_id,expected_turns,due_at,completed,completed_at)
      VALUES ('restore','First','Initial',0,'owner',7,'2026-04-02T12:34:00Z',true,'2026-04-02T12:34:00Z')`;
    await raw`UPDATE tasks SET title='Second',description=NULL,priority=2,parent_id='b',position=42,expected_turns=8,
      due_at=NULL,external_key='opaque',generated_description='unreviewed' WHERE id='restore'`;
    await raw`INSERT INTO task_resources(id,task_id,title,url) VALUES ('stable','restore','Guide','https://pcp.test')`;
    const page = await (await revisions('restore')).json();
    const restore = {confirm:true,version_id:page.items[1].id,expected_revision:page.revision};
    for (const extra of [{confirm:false},{expected_revision:null},{owner_user_id:'other'},
      {draft:{...page.current,topic_id:'other'}},{draft:{...page.current,description:'a'.repeat(4001)}}]) {
      await expectStatus(saveRevision('restore',{...restore,...extra}), 400);
    }
    const other = (await (await revisions('b')).json()).items[0].id;
    await expectStatus(saveRevision('restore',{...restore,version_id:other}), 404);
    await expectStatus(saveRevision('restore',{...restore,version_id:page.items[0].id}), 409);
    await expectStatus(saveRevision('restore',restore), 200);
    await expectStatus(saveRevision('restore',restore), 409);
    const next = await (await revisions('restore')).json();
    expect(next.items).toHaveLength(3);
    expect(next.current).toEqual(page.items[1].saved);
    expect(next.items[0]).toMatchObject({action:'task.reverted',actor:'human:owner',saved:next.current});
    expect(next.items.slice(1)).toEqual(page.items);
    const [row] = await raw`SELECT owner_user_id,parent_id,position,external_key,generated_description,completed_at
      FROM tasks WHERE id='restore'`;
    expect(row).toMatchObject({owner_user_id:'owner',parent_id:'b',position:42,external_key:'opaque',generated_description:'unreviewed'});
    expect(row.completed_at.toISOString()).toBe('2026-04-02T12:34:00.000Z');
    expect(await raw`SELECT id FROM task_resources WHERE task_id='restore'`).toEqual([{id:'stable'}]);
    expect(await raw`SELECT reverted_version_id FROM task_versions WHERE id=${next.items[0].id}`)
      .toEqual([{reverted_version_id:restore.version_id}]);
  });

  it('serializes competing edits from history and refuses stale saves even when values match again',async()=>{
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('draft','Original','owner')`;
    const page = await (await revisions('draft')).json();
    const save = {confirm:true,version_id:page.items[0].id,expected_revision:page.revision};
    const responses = await Promise.all(['One','Two'].map(title=>
      saveRevision('draft',{...save,draft:{...page.current,title,description:'Edited',completed:true}})));
    expect(responses.map(r=>r.status).sort()).toEqual([200,409]);
    const current = await (await revisions('draft')).json();
    expect(current.items).toHaveLength(2);
    expect(current.items[0]).toMatchObject({action:'task.updated',saved:{completed:true,description:'Edited'}});
    await expectStatus(saveRevision('draft',{...save,expected_revision:current.revision}), 200);
    await expectStatus(saveRevision('draft',{...save,draft:{...page.current,title:'Late'}}), 409);
    expect((await (await revisions('draft')).json()).items).toHaveLength(3);
  });

  it('loads private description edits on demand with stable cursors and no unrelated snapshots', async () => {
    const params = {id:'desc'};
    const page = (user=owner, query='') => versions(params.id, user, '?field=description' + query);
    await raw`INSERT INTO tasks(id,title,owner_user_id,description) VALUES ('desc','Private title','owner','Start')`;
    await raw`UPDATE tasks SET title='Secret',description='Start' WHERE id='desc'`;
    expect(await (await page()).json()).toEqual({changes:[],next:null});
    for (let i=1; i<=7; i++) await raw`UPDATE tasks SET description=${'revision '+i} WHERE id='desc'`;
    await raw`UPDATE tasks SET priority=1 WHERE id='desc'`;
    const detail = await expectJson(task.GET(authRequest('/api/v1/tasks/desc', 'GET', owner), {params}));
    expect(detail.viewer_is_owner).toBe(true);
    expect(detail).not.toHaveProperty('versions');
    const response = await page();
    expect(response.headers.get('cache-control')).toContain('no-store');
    const first = await response.json();
    expect(first.changes).toHaveLength(5);
    expect(first.changes[0]).toMatchObject({previous:'revision 6',saved:'revision 7'});
    expect(JSON.stringify(first)).not.toContain('Secret');
    expect(first.next).toBe(first.changes[4].id);
    await raw`UPDATE tasks SET description=NULL WHERE id='desc'`;
    const second = await (await page(owner,'&before='+first.next)).json();
    expect(second.changes).toHaveLength(2);
    expect(second.changes[1]).toMatchObject({previous:'Start',saved:'revision 1'});
    expect(second.next).toBeNull();
    expect((await (await page()).json()).changes[0]).toMatchObject({previous:'revision 7',saved:null});
    await expectStatus(page(owner,'&before=bad'), 400);
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES ('desc-linked','Work','member','desc')`;
    await expectStatus(page(member), 404);
    await expectStatus(page(member,'&before='+first.next), 404);
    expect((await (await page()).json()).read_only).toBe(true);
  });

  it('serializes concurrent description edits and records only the winning change', async () => {
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('race','Checklist','owner')`;
    const results = await Promise.all([
      patch('race',{description:'[x] First',expected_description:null}),
      patch('race',{description:'[x] Second',expected_description:''}),
    ]);
    expect(results.map(result => result.status).sort()).toEqual([200,409]);
    const winner = results[0].ok ? '[x] First' : '[x] Second';
    const conflict = results.find(result => result.status===409)!;
    expect(await conflict.json()).toMatchObject({code:'TASK_DESCRIPTION_CONFLICT',current_description:winner});
    expect(conflict.headers.get('cache-control')).toContain('no-store');
    const stale = {expected_description:'',description:'Lost update',completed:true,title:'Unexpected'};
    await expectStatus(patch('race',stale), 409);
    expect(await expectJson(patch('race',stale,member), 404)).not.toHaveProperty('current_description');
    expect(await raw`SELECT description,title,completed FROM tasks WHERE id='race'`)
      .toEqual([{description:winner,title:'Checklist',completed:false}]);
    expect(await raw`SELECT actor FROM task_versions WHERE task_id='race' AND action='task.updated'`)
      .toEqual([{actor:'human:owner'}]);
    expect(await raw`SELECT details_json FROM events WHERE action='task.updated' AND details_json->>'task_id'='race'`)
      .toEqual([{details_json:{task_id:'race',fields:['description']}}]);
  });

  it('lets editors shorten long imported briefs while preserving the write limit and the original version', async () => {
    const legacy = 'x'.repeat(4238);
    await raw`INSERT INTO tasks(id,title,owner_user_id,description) VALUES ('long','Imported','owner',${legacy})`;
    await expectStatus(patch('long',{expected_description:legacy,description:'x'.repeat(4001)}), 400);
    await expectStatus(patch('long',{expected_description:legacy.slice(0,4000),description:'Short'}), 409);
    await expectStatus(patch('long',{expected_description:legacy,description:'Short'}), 200);
    expect(await raw`SELECT description FROM tasks WHERE id='long'`).toEqual([{description:'Short'}]);
    expect(await raw`SELECT before_snapshot_json->>'description' AS previous FROM task_versions
      WHERE task_id='long' AND action='task.updated'`).toEqual([{previous:legacy}]);
  });

  it('accepts legacy clients and unrelated changes while comparing the exact original text', async () => {
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('compat','Compatibility','owner')`;
    const original = '  First\r\n[ ] Second  ';
    await expectStatus(patch('compat',{description:original}), 200);
    await expectStatus(patch('compat',{priority:1}), 200);
    await expectStatus(patch('compat',{expected_description:original}), 400);
    await expectStatus(patch('compat',{expected_description:original,priority:0}), 400);
    await expectStatus(patch('compat',{expected_description:42,description:''}), 400);
    await expectStatus(patch('compat',{expected_description:original.trim(),description:''}), 409);
    await expectStatus(patch('compat',{expected_description:original,description:''}), 200);
    const conflict = await expectJson(patch('compat',{expected_description:original,description:'Stale'}), 409);
    expect(conflict).toMatchObject({current_description:null});
    expect(await raw`SELECT priority,description FROM tasks WHERE id='compat'`)
      .toEqual([{priority:1,description:null}]);
  });
  const list = async (user = owner) => {
    const page = await expectJson(versions('a', user), 200, 'private, no-store');
    return page.versions as {id:string; action:string; reverted_version_id:string|null}[];
  };
  const undo = (versionId: string, confirm=true, user=owner) => {
    const req = authRequest('/api/v1/tasks/a/versions/'+versionId+'/revert', 'POST', user, {confirm});
    return revert.POST(req, {params:{id:'a',versionId}});
  };
  it('replays setup without duplicating history and appends a confirmed inverse', async () => {
    expect(await list()).toHaveLength(1);
    await raw`UPDATE tasks SET title='Edited' WHERE id='a'`;
    const version = (await list()).find(v=>v.action==='task.updated')!;
    const {createWebSession} = await import('../src/lib/web-session');
    const recovery = await createWebSession('owner', new Date(), {method:'recovery'});
    expect((await expectJson(undo(version.id,false,{...member,csrfValue:'wrong'}), 403)).code).toBe('CSRF_REJECTED');
    expect((await expectJson(undo(version.id,false,recovery), 403)).code).toBe('OIDC_SIGN_IN_REQUIRED');
    expect((await expectJson(undo(version.id,false,member), 404)).code).toBe('NOT_FOUND');
    expect((await expectJson(undo(version.id,false), 400)).code).toBe('CONFIRMATION_REQUIRED');
    expect(await expectJson(undo(version.id))).toEqual({success:true,id:'a',reverted_version_id:version.id});
    expect(await raw`SELECT title FROM tasks WHERE id='a'`).toEqual([{title:'First'}]);
    expect((await list()).filter(v=>v.reverted_version_id===version.id)).toHaveLength(1);
    expect((await expectJson(undo(version.id), 409)).code).toBe('INVALID_TASK_VERSION');
    expect(await raw`SELECT actor,details_json FROM events
      WHERE action='task.reverted' AND details_json->>'version_id'=${version.id}`)
      .toEqual([{actor:'human:owner',details_json:{task_id:'a',version_id:version.id}}]);
  });
  it('restores project and resource links without changing identities', async () => {
    await raw`INSERT INTO projects(id,canonical_key,display_name,owner_user_id) VALUES ('p','key:p','Project','owner')`;
    await raw`INSERT INTO task_projects(task_id,project_id,is_primary) VALUES ('a','p',true)`;
    await raw`INSERT INTO task_resources(id,task_id,title,url) VALUES ('r','a','Guide','https://pcp.test')`;
    await raw`DELETE FROM task_projects WHERE task_id='a'`;
    await raw`DELETE FROM task_resources WHERE id='r'`;
    for (const action of ['task.project_unlinked','task.resource_removed']) {
      await expectStatus(undo((await list()).find(v=>v.action===action)!.id), 200);
    }
    expect(await raw`SELECT project_id,is_primary FROM task_projects WHERE task_id='a'`).toEqual([{project_id:'p',is_primary:true}]);
    expect(await raw`SELECT id FROM task_resources WHERE task_id='a'`).toEqual([{id:'r'}]);
  });
  it('rejects a revert that would introduce a parent cycle', async () => {
    await raw`UPDATE tasks SET parent_id='b' WHERE id='a'`;
    await raw`UPDATE tasks SET parent_id=NULL WHERE id='a'`;
    await raw`UPDATE tasks SET parent_id='a' WHERE id='b'`;
    const [v] = await raw`SELECT id FROM task_versions WHERE task_id='a' AND changed_fields_json #>> '{parent_id,before}'='b'`;
    await expectStatus(undo(v.id), 400);
  });
  it('checks placement and access when reverting session moves', async () => {
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES ('s','Work','owner','a')`;
    await raw`UPDATE sessions SET task_id='b' WHERE id='s'`;
    const v = (await list()).find(v=>v.action==='task.session_linked')!;
    await raw`UPDATE sessions SET task_id='c' WHERE id='s'`;
    await expectStatus(undo(v.id), 409);
    await raw`UPDATE sessions SET task_id='b' WHERE id='s'`;
    await expectStatus(undo(v.id), 200);
    expect(await raw`SELECT task_id FROM sessions WHERE id='s'`).toEqual([{task_id:'a'}]);
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES ('other','Other','member','a')`;
    expect(await list(member)).toEqual([]);
    await expectStatus(undo(v.id,true,member), 404);
  });

  it('sorts tasks by the earliest visible activity, including imported messages in descendants', async () => {
    const {listBoard, taskDetail} = await import('../src/lib/task-views');
    const actor = {kind: 'user' as const, userId: 'member', displayName: 'Member', isAdmin: false};
    const started = async () => (await listBoard(actor, 'started', 'asc')).tasks
      .filter(row => row.id.startsWith('start-'));
    await raw`INSERT INTO tasks(id,title,parent_id,owner_user_id,created_at) VALUES
      ('start-root','Root',NULL,'member','2025-01-08T00:00Z'),
      ('start-child','Child','start-root','member','2025-01-07T00:00Z'),
      ('start-leaf','Leaf','start-child','member','2025-01-06T00:00Z'),
      ('start-peer','Peer',NULL,'member','2025-01-03T00:00Z')`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id,created_at,last_message_at) VALUES
      ('start-private','Hidden','owner','start-leaf','2024-01-01T00:00Z','2025-01-10T00:00Z'),
      ('start-visible','Visible','member','start-leaf','2025-01-05T00:00Z','2025-01-09T00:00Z')`;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at) VALUES
      ('start-hidden-message','start-private',1,'user','Private','2023-01-01T00:00Z')`;
    const before = await started();
    expect(before.map(row => row.first_activity_at)).toEqual([
      '2025-01-03T00:00:00.000Z', ...Array(3).fill('2025-01-05T00:00:00.000Z'),
    ]);
    expect(before[0].id).toBe('start-peer');

    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at,provider_timestamp) VALUES
      ('start-observed','start-visible',1,'user','Local','2025-01-04T00:00Z',NULL),
      ('start-later','start-visible',2,'assistant','Later','2024-12-31T00:00Z','2025-01-06T00:00Z')`;
    expect((await started()).map(row => row.first_activity_at)).toEqual([
      '2025-01-03T00:00:00.000Z', ...Array(3).fill('2025-01-04T00:00:00.000Z'),
    ]);

    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at,provider_timestamp) VALUES
      ('start-imported','start-visible',3,'user','Imported','2025-01-09T00:00Z','2025-01-01T00:00Z')`;
    const after = await started();
    expect(after.slice(0,3).map(row => row.id).sort()).toEqual(['start-child','start-leaf','start-root']);
    expect(after.map(row => row.first_activity_at)).toEqual([
      ...Array(3).fill('2025-01-01T00:00:00.000Z'), '2025-01-03T00:00:00.000Z',
    ]);
    const root = { subtask_count: 1, session_count: 0, current_turns: 3, last_activity_at: '2025-01-09T00:00:00.000Z' };
    expect(after.find(row => row.id === 'start-root')).toMatchObject(root);
    expect(after.find(row => row.id === 'start-leaf')).toMatchObject({ subtask_count: 0, session_count: 1, current_turns: 3 });
    const detail = await taskDetail(actor, 'start-root');
    expect(detail?.task).toMatchObject(root);
    expect(detail?.task).not.toHaveProperty('first_activity_at');
  });

  it('keeps visible children without traversing hidden parents or malformed cycles', async () => {
    const {listBoard} = await import('../src/lib/task-views');
    const actor = {kind: 'user' as const, userId: 'member', displayName: 'Member', isAdmin: false};
    await raw`INSERT INTO tasks(id,title,parent_id,owner_user_id) VALUES
      ('loop-a','A','loop-b','member'), ('loop-b','B','loop-a','member'),
      ('loop-child','Child','loop-a','member'), ('loop-sibling','Sibling','loop-a','member'),
      ('loop-hidden','Hidden','loop-b','owner'), ('loop-orphan','Orphan','loop-hidden','member')`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES
      ('loop-s','First','member','loop-child'), ('loop-s2','Second','member','loop-sibling')`;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at) VALUES
      ('loop-m','loop-s',1,'user','Hello',now()), ('loop-m2','loop-s2',1,'user','Hello',now())`;
    const rows = new Map((await listBoard(actor)).tasks.map(task => [task.id, task]));
    expect(rows.has('loop-hidden')).toBe(false);
    expect(rows.get('loop-orphan')).toMatchObject({ parent_id: null, last_activity_at: null });
    expect(rows.get('loop-child')).toMatchObject({ parent_id: 'loop-a', session_count: 1 });
    expect(rows.get('loop-a')).toMatchObject({ parent_id: null, subtask_count: 2, current_turns: 2 });
    expect(rows.get('loop-b')).toMatchObject({ parent_id: null, subtask_count: 0, current_turns: 0, last_activity_at: null });
  });
});
