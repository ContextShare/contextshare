import { afterAll, describe, expect, it } from 'vitest';
import { isolatedPostgres } from './isolated-postgres';
import { expectJson, expectStatus, jsonRequest, loginFor } from './route-request';

const fixture = isolatedPostgres('topic_routes');

describe.skipIf(!fixture.enabled)('topic administration', () => {
  afterAll(fixture.close);

  it('separates visible sessions from edit rights and retains the deletion audit', async () => {
    const sql = await fixture.setup({ PCP_OIDC_REQUIRED_GROUP: '' });
    await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES
      ('owner','test','one','Owner'),('reader','test','two','Reader')`;
    const owner = await loginFor('owner'), reader = await loginFor('reader');
    const topics = await import('../src/app/api/v1/topics/route');
    const sessions = await import('../src/app/api/v1/topics/[id]/sessions/route');
    const rename = await import('../src/app/api/v1/topics/[id]/rename/route');
    const archive = await import('../src/app/api/v1/topics/[id]/archive/route');
    const { id } = await expectJson(topics.POST(jsonRequest('/api/v1/topics', 'POST', owner, { title: 'Notes' })));
    const path = '/api/v1/topics/' + id, context = { params: { id } };
    await sql`INSERT INTO topics(id,title,owner_user_id,archived,created_at) VALUES
      ('empty','Empty','reader',false,'2000-01-01'),('closed','Closed','reader',true,'2000-01-02'),
      ('private','Private','owner',false,'2000-01-03')`;
    await sql`INSERT INTO sessions(id,title,topic_id,owner_user_id,archived) VALUES
      ('mine','Mine',${id},'owner',false),('shared','Shared',${id},'reader',true),
      ('other','Other','closed','owner',false)`;

    const list = await expectJson(topics.GET(jsonRequest('/api/v1/topics', 'GET', reader)));
    expect(list.topics).toMatchObject([
      { id: 'empty', session_count: 0 }, { id: 'closed', archived: true, session_count: 0 }, { id, session_count: 1 },
    ]);
    await sql`INSERT INTO tasks(id,title,owner_user_id,topic_id,completed,parent_id) VALUES
      ('parent','Parent','reader','empty',false,null),('child','Child','reader','empty',false,'parent'),
      ('done','Done','reader','empty',true,null),('old','Old','reader','closed',false,null)`;
    const { listBoard } = await import('../src/lib/task-views');
    const board = await listBoard({kind:'user',userId:'reader',displayName:'Reader',isAdmin:false});
    expect(board.categories).toMatchObject([
      {id:'empty',open_count:1,completed_count:1}, {id,open_count:0,completed_count:0},
    ]);
    expect(board.tasks.find(t => t.id==='old')).toMatchObject({topic_id:'closed',topic_title:'Closed'});
    const visible = await expectJson(sessions.GET(jsonRequest(path + '/sessions', 'GET', reader), context));
    expect(visible.sessions).toMatchObject([{ id: 'shared' }]);
    const denied = jsonRequest(path + '/rename', 'POST', reader, { title: '' });
    await expectStatus(rename.POST(denied, context), 404);
    expect(denied.bodyUsed).toBe(false);
    const remove = () => archive.DELETE(jsonRequest(path + '/archive', 'DELETE', owner), context);
    await expectStatus(remove(), 404);

    await sql`UPDATE sessions SET topic_id=NULL WHERE id='shared'`;
    const change = (title: string) => rename.POST(jsonRequest(path + '/rename', 'POST', owner, { title }), context);
    expect((await expectJson(change(''), 400)).code).toBe('VALIDATION_ERROR');
    expect((await expectJson(change('Edited'))).title).toBe('Edited');
    const toggle = (body: object) => archive.POST(jsonRequest(path + '/archive', 'POST', owner, body), context);
    expect((await expectJson(toggle({}))).archived).toBe(true);
    expect((await expectJson(toggle({ archived: false }))).archived).toBe(false);
    expect(await expectJson(remove())).toEqual({ success: true, id, deleted: true });
    expect(await sql`SELECT topic_id FROM sessions WHERE id='mine'`).toEqual([{ topic_id: null }]);
    expect(await sql`SELECT topic_id,actor,details_json FROM events WHERE action='topic.deleted'`)
      .toEqual([{ topic_id: null, actor: 'human', details_json: { topic_id: id, title: 'Edited' } }]);
  }, 30_000);
});
