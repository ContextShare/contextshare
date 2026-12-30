import { randomBytes } from 'node:crypto';
import { expectJson, expectStatus, jsonRequest, type Login } from './route-request';
import { isolatedPostgres, type TestSql } from './isolated-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const fixture = isolatedPostgres('permissions');

describe.skipIf(!fixture.enabled)('recovery session authority', () => {
  let client: TestSql;
  let web: typeof import('../src/lib/web-session');
  let ui: typeof import('../src/lib/ui-auth');
  let recovery: Login, member: Login, oidc: Login;
  const expected = {code:'OIDC_SIGN_IN_REQUIRED'};

  beforeAll(async () => {
    client = await fixture.setup({PCP_ADMIN_TOKEN: '', PCP_BREAK_GLASS_ADMIN_LOGIN: '1', PCP_OIDC_REQUIRED_GROUP: ''});
    await client`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin) VALUES
      ('owner','https://id.test','one','Owner',true),('member','https://id.test','two','Member',false)`;
    web = await import('../src/lib/web-session');
    ui = await import('../src/lib/ui-auth');
    oidc = await web.createWebSession('owner');
    recovery = await web.createWebSession('owner',new Date(),{method:'recovery'});
    member = await web.createWebSession('member',new Date(),{method:'recovery'});
  },30_000);

  afterAll(fixture.close);

  function request(method: string, path: string, session: Login | string = recovery, body: unknown = {}) {
    return jsonRequest(path.startsWith('/') ? path : '/api/v1/'+path, method, session, method === 'GET' ? undefined : body);
  }

  it('cannot rotate the deployment credential even with valid CSRF and an administrator role', async () => {
    const {PATCH} = await import('../src/app/api/v1/auth/token/route');
    const {storeAdminToken} = await import('../src/lib/admin-token');
    const current = randomBytes(32).toString('hex');
    const next = randomBytes(32).toString('hex');
    await storeAdminToken(current,'user');
    const before = await client`SELECT token_hash,salt FROM ui_auth`;
    const rotate = (browser: Login | string, new_token: string) =>
      PATCH(request('PATCH','auth/token',browser,{new_token}));
    expect(await expectJson(rotate(recovery,next), 403)).toMatchObject(expected);
    expect(await client`SELECT token_hash,salt FROM ui_auth`).toEqual(before);
    await expectStatus(rotate(oidc,next), 200);
    await expectStatus(rotate(current,current), 401);
    await expectStatus(rotate(next,current), 200);
    vi.stubEnv('PCP_ADMIN_TOKEN',current);
    try {
      await expectStatus(rotate(recovery,next), 403);
      await expectStatus(rotate(oidc,next), 409);
    } finally { vi.stubEnv('PCP_ADMIN_TOKEN',''); }
  });

  it('rejects delegated credentials, device binding and notification changes before parsing input', async () => {
    const credentials = await import('../src/app/api/v1/service-credentials/route');
    const plugin = await import('../src/app/api/v1/plugin/bind/approve/route');
    const access = await import('../src/app/api/v1/sessions/[id]/access-code/route');
    const policy = await import('../src/app/api/v1/tasks/[id]/context-policy/route');
    const notifications = await import('../src/app/api/v1/notifications/devices/route');
    for (const response of [
      await credentials.POST(request('POST','service-credentials')),
      await credentials.DELETE(request('DELETE','service-credentials')),
      await plugin.POST(request('POST','plugin/bind/approve')),
      await access.POST(request('POST','sessions/s/access-code'),{params:{id:'s'}}),
      await policy.PUT(request('PUT','tasks/t/context-policy'),{params:{id:'t'}}),
      await notifications.POST(request('POST','notifications/devices')),
    ]) {
      expect(response?.status).toBe(403);
      expect(await response?.json()).toMatchObject(expected);
    }
  });

  it('denies account, authorization and new unreviewed writes for administrators and members', async () => {
    const restricted = [
      'PATCH auth/token','PUT admin/settings','POST service-credentials','DELETE service-credentials',
      'POST claims/redeem','DELETE identities','POST connections/authorize','POST plugin-instances',
      'POST plugin/bind/approve','POST profile/devices','POST profile/provider','POST profile/recovery',
      'PATCH components','POST notifications/providers','POST notifications/providers/verify',
      'POST notifications/devices','DELETE notifications/devices/d','POST notifications/devices/d/test',
      'POST tokens','PATCH tokens','DELETE tokens','POST sessions/s/access-code','POST sessions/s/tokens',
      'POST sessions/s/claims','POST sessions/s/links','POST sessions/s/move','PUT tasks/t/context-policy',
      'POST approvals','POST task-bridges','PUT rules/library','POST rules/library','POST projects/p/workspaces',
      'POST tasks/t/sessions','POST tasks/t/versions/v/revert','POST future-credential-type',
    ];
    for (const browser of [member,recovery]) {
      for (const item of restricted) {
        const [method,path] = item.split(' ');
        expect(await ui.authenticateUi(request(method,path,browser)),item).toMatchObject({...expected,status:403});
      }
    }
    expect(await ui.authenticateUi(request('POST','tasks',{...member,csrfValue:'wrong'}))).toMatchObject({
      code:'CSRF_REJECTED',status:403,
    });
  });

  it('allows task progress and session titles without changing grants or publishing the session', async () => {
    const tasks = await import('../src/app/api/v1/tasks/route');
    const task = await import('../src/app/api/v1/tasks/[id]/route');
    const sessions = await import('../src/app/api/v1/sessions/route');
    const session = await import('../src/app/api/v1/sessions/[id]/route');
    const {id:taskId} = await expectJson(tasks.POST(request('POST','tasks',member,{title:'Draft'})), 201);
    const editTask = (body:unknown) => task.PATCH(request('PATCH','tasks/'+taskId,member,body),{params:{id:taskId}});
    await expectStatus(editTask({description:'Reviewed',completed:true}), 200);
    for (const body of [{topic_id:null},{parent_id:null}]) expect((await editTask(body)).status).toBe(403);
    const {id} = await expectJson(sessions.POST(request('POST','sessions',recovery,{title:'Test'})));
    const edit = (body:unknown) => session.PATCH(request('PATCH','sessions/'+id,recovery,body),{params:{id}});
    await expectStatus(edit({title:'Renamed'}), 200);
    for (const patch of [{public:true},{principal:'platform:person'},{class:'group'},{mode:'wild'},{topic_id:null}]) {
      expect(await expectJson(edit({title:'Should not change',...patch}), 403)).toMatchObject(expected);
    }
    const [row] = await client`SELECT title,public,principal,class FROM sessions WHERE id=${id}`;
    expect(row).toEqual({title:'Renamed',public:false,principal:null,class:'trusted'});
  });

  it('keeps sign-out available and immediately retires the browser session', async () => {
    const logout = await import('../src/app/auth/logout/route');
    const browser = await web.createWebSession('owner',new Date(),{method:'recovery'});
    await expectStatus(logout.POST(request('POST','/auth/logout',{...browser,csrfValue:'wrong'})), 403);
    await expectStatus(logout.POST(request('POST','/auth/logout',browser)), 200);
    expect(await web.lookupWebSession(browser.sessionValue)).toEqual({found:false});
    expect(await ui.authenticateUi(request('GET','auth/me',browser))).toMatchObject({status:401});
  });
});
