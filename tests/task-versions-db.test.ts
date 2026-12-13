import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

const base = process.env.PCP_TEST_DATABASE_URL;
const url = base && /test/i.test(new URL(base).pathname) ? new URL(base) : null;
describe.skipIf(!url)('task history (PostgreSQL)', () => {
  let raw: ReturnType<typeof postgres>;
  let owner: {sessionValue: string; csrfValue: string}, member: typeof owner;
  let history: typeof import('../src/app/api/v1/tasks/[id]/versions/route');
  let revert: typeof import('../src/app/api/v1/tasks/[id]/versions/[versionId]/revert/route');
  beforeAll(async () => {
    const admin = postgres(base!, {max:1});
    const name = 'pcp_test_versions_' + randomUUID().replaceAll('-', '');
    await admin`CREATE DATABASE ${admin(name)}`;
    await admin.end();
    url!.pathname = '/' + name;
    process.env.DATABASE_URL = url!.toString();
    raw = postgres(url!.toString(), {onnotice:()=>{}});
    const {ensureDatabaseSchema} = await import('../src/lib/setup-schema');
    await ensureDatabaseSchema();
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES
      ('owner','https://id.test','owner','Owner'),('member','https://id.test','member','Member')`;
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('a','First','owner'),('b','Second','owner'),('c','Third','owner')`;
    await raw.unsafe(readFileSync('drizzle/034_task_versions.sql','utf8'));
    const {createWebSession} = await import('../src/lib/web-session');
    owner = await createWebSession('owner');
    member = await createWebSession('member');
    history = await import('../src/app/api/v1/tasks/[id]/versions/route');
    revert = await import('../src/app/api/v1/tasks/[id]/versions/[versionId]/revert/route');
  }, 30000);
  afterAll(async () => { await raw?.end(); });
  const headers = (user: typeof owner) => ({cookie:`__Host-pcp_session=${user.sessionValue}`, 'x-pcp-csrf':user.csrfValue});
  const list = async (user = owner) => {
    const r = await history.GET(new NextRequest('https://pcp.test/api/v1/tasks/a/versions',{headers:headers(user)}),{params:{id:'a'}});
    expect(r.status).toBe(200);
    return (await r.json()).versions as {id:string; action:string; reverted_version_id:string|null}[];
  };
  const undo = async (versionId: string, confirm=true, user=owner) => {
    const r = await revert.POST(new NextRequest('https://pcp.test/api/v1/tasks/a/versions/'+versionId+'/revert', {
      method:'POST', headers:headers(user), body:JSON.stringify({confirm}),
    }),{params:{id:'a',versionId}});
    return r.status;
  };
  it('replays setup without duplicating history and appends a confirmed inverse', async () => {
    expect(await list()).toHaveLength(1);
    await raw`UPDATE tasks SET title='Edited' WHERE id='a'`;
    const version = (await list()).find(v=>v.action==='task.updated')!;
    expect(await undo(version.id,false)).toBe(400);
    expect(await undo(version.id)).toBe(200);
    expect(await raw`SELECT title FROM tasks WHERE id='a'`).toEqual([{title:'First'}]);
    expect((await list()).filter(v=>v.reverted_version_id===version.id)).toHaveLength(1);
    expect(await undo(version.id)).toBe(409);
  });
  it('restores project and resource links without changing identities', async () => {
    await raw`INSERT INTO projects(id,canonical_key,display_name,owner_user_id) VALUES ('p','key:p','Project','owner')`;
    await raw`INSERT INTO task_projects(task_id,project_id,is_primary) VALUES ('a','p',true)`;
    await raw`INSERT INTO task_resources(id,task_id,title,url) VALUES ('r','a','Guide','https://pcp.test')`;
    await raw`DELETE FROM task_projects WHERE task_id='a'`;
    await raw`DELETE FROM task_resources WHERE id='r'`;
    for (const action of ['task.project_unlinked','task.resource_removed']) {
      expect(await undo((await list()).find(v=>v.action===action)!.id)).toBe(200);
    }
    expect(await raw`SELECT project_id,is_primary FROM task_projects WHERE task_id='a'`).toEqual([{project_id:'p',is_primary:true}]);
    expect(await raw`SELECT id FROM task_resources WHERE task_id='a'`).toEqual([{id:'r'}]);
  });
  it('rejects a revert that would introduce a parent cycle', async () => {
    await raw`UPDATE tasks SET parent_id='b' WHERE id='a'`;
    await raw`UPDATE tasks SET parent_id=NULL WHERE id='a'`;
    await raw`UPDATE tasks SET parent_id='a' WHERE id='b'`;
    const [v] = await raw`SELECT id FROM task_versions WHERE task_id='a' AND changed_fields_json #>> '{parent_id,before}'='b'`;
    expect(await undo(v.id)).toBe(400);
  });
  it('checks placement and access when reverting session moves', async () => {
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES ('s','Work','owner','a')`;
    await raw`UPDATE sessions SET task_id='b' WHERE id='s'`;
    const v = (await list()).find(v=>v.action==='task.session_linked')!;
    await raw`UPDATE sessions SET task_id='c' WHERE id='s'`;
    expect(await undo(v.id)).toBe(409);
    await raw`UPDATE sessions SET task_id='b' WHERE id='s'`;
    expect(await undo(v.id)).toBe(200);
    expect(await raw`SELECT task_id FROM sessions WHERE id='s'`).toEqual([{task_id:'a'}]);
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id) VALUES ('other','Other','member','a')`;
    expect(await list(member)).toEqual([]);
    expect(await undo(v.id,true,member)).toBe(404);
  });
});
