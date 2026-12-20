import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ruleHash } from '../src/lib/rules/guard.mjs';

const base = process.env.PCP_TEST_DATABASE_URL;
const target = base ? new URL(base) : undefined;
const safe = target && /test/i.test(target.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);
const repository = 'git:example.test/owner/project';
const commit = 'a'.repeat(40);
function file(path: string, text: string, paths: string[] = [], shared = false) {
  const digest = ruleHash(text);
  const blob = createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0' + text).digest('hex');
  return { path, text, paths, digest, blob, kind: shared ? 'shared' : 'git',
    commit: shared ? 'b'.repeat(40) : commit, repository: shared ? 'git:example.test/owner/shared' : repository };
}
const rules = [
  file('AGENTS.md/AGENTS.md', 'Shared foundation', [], true),
  file('AGENTS.md', 'Project direction'),
  file('docs/AGENTS.md', 'Documentation only', ['docs/**']),
];
const bundle = { ownerTask: 'root', repositories: [{ repository, commit, linkOwnerTask: true, rules }] };
type Login = { sessionValue: string; csrfValue: string };
describe.skipIf(!safe)('Conditional Rules import, editor and delivery (isolated database)', () => {
  const name = 'pcp_test_library_' + randomUUID().replaceAll('-', '');
  let sql: ReturnType<typeof postgres>, created = false;
  let api: typeof import('../src/app/api/v1/rules/library/route');
  let owner: Login, other: Login;
  const token = randomBytes(32).toString('hex');
  const request = (snapshot: unknown, fingerprint?: string) => spawnSync(process.execPath,
    ['scripts/import-rules.mjs', ...(fingerprint ? ['--apply', fingerprint] : ['--plan'])],
    { input: JSON.stringify(snapshot), encoding: 'utf8', env: process.env, timeout: 15000 });
  function run(snapshot: unknown, fingerprint?: string) {
    const res = request(snapshot, fingerprint);
    expect(res.stderr).toBe('');
    expect(res.status).toBe(0);
    expect(res.stdout).not.toMatch(/Shared foundation|Project direction|owner\/project|Documentation only/);
    return JSON.parse(res.stdout);
  }
  async function http(who: Login | null, method: 'GET'|'POST'|'PUT', expected: number, payload?: unknown,
    search = '', snapshot?: string) {
    const headers: Record<string, string> = { 'content-type':'application/json' };
    if (snapshot !== undefined) headers['X-PCP-Task-Snapshot'] = snapshot;
    if (who) {
      headers.cookie = '__Host-pcp_session=' + who.sessionValue;
      headers['X-PCP-CSRF'] = who.csrfValue;
    }
    const res = await api[method](new NextRequest('https://pcp.test/api/v1/rules/library' + search,
      { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload) }));
    const data = await res.json();
    expect(res.status, 'Rules returned ' + (data.code ?? res.status)).toBe(expected);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('X-PCP-Task-Snapshot')).toBe(expected === 200 ? snapshot ?? null : null);
    return data;
  }
  const selection = { projectId: 'p1', taskId: 'leaf', paths: ['docs/readme.md'] };
  const draft = { action:'save', projectId:'p1', taskId:'root', revision:0, id:null,
    title:'Planning', rationale:'Reviewed by the task owner', text:'Parent requirement', paths:[] };
  beforeAll(async () => {
    if (!safe || !base || !target) throw new Error('Requires a disposable test database');
    const admin = postgres(base, { max:1 });
    try { await admin`CREATE DATABASE ${admin(name)}`; created = true; } finally { await admin.end(); }
    target.pathname = '/' + name;
    for (const [k,v] of Object.entries({ DATABASE_URL:target.href, PCP_RULES_ENABLED:'true', PCP_RULES_DELIVERY:'true',
      PCP_OIDC_REQUIRED_GROUP:'', PCP_BREAK_GLASS_ADMIN_LOGIN:'1', PCP_ADMIN_TOKEN:token,
      PCP_INSTANCE_SECRET: randomBytes(32).toString('hex') })) vi.stubEnv(k,v);
    execFileSync(process.execPath,['scripts/deploy-init.js'],{ env:process.env, stdio:'pipe', timeout:20000 });
    sql = postgres(target.href, { onnotice() {} });
    await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin)
      VALUES('owner','https://id.test','first','Reviewer',true),('other','https://id.test','second','Other',true)`;
    await sql`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
      VALUES('p1',${repository},'Fixture',NULL),('p2','git:example.test/owner/another','Another','owner'),
        ('hidden','git:example.test/other/project','Foreign','other')`;
    await sql`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES
      ('root','Root','owner',NULL),('leaf','Current','owner','root'),('elsewhere','Private','other',NULL),
      ('disabled','Off','owner','root'),('second','Second','owner','root')`;
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES('disabled','owner',false,'[]')`;
    await sql`INSERT INTO sessions(id,title,owner_user_id,task_id,project_id)
      VALUES ('home','Worker','owner','leaf','p1')`;
    const { createWebSession } = await import('../src/lib/web-session');
    owner = await createWebSession('owner');
    other = await createWebSession('other');
    api = await import('../src/app/api/v1/rules/library/route');
  }, 30000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql?.end();
    if (!created || !base) return;
    const admin = postgres(base, { max:1 });
    try { await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`; } finally { await admin.end(); }
  });

  it('shows delivery only to the selected account and keeps invalid deployment settings off', async () => {
    const fingerprint = createHash('sha256').update('owner', 'utf8').digest('hex');
    try {
      vi.stubEnv('PCP_RULES_DELIVERY', 'owner-sha256:' + fingerprint);
      const catalog = await http(owner,'GET',200);
      expect(catalog.delivery).toBe(true);
      expect(JSON.stringify(catalog)).not.toContain(fingerprint);
      expect((await http(other,'GET',200)).delivery).toBe(false);
      for (const value of [undefined,'false','true ','owner','owner-sha256:',fingerprint,'owner-sha256:' + fingerprint + ',true']) {
        vi.stubEnv('PCP_RULES_DELIVERY',value);
        expect((await http(owner,'GET',200)).delivery).toBe(false);
      }
    } finally { vi.stubEnv('PCP_RULES_DELIVERY','true'); }
  });

  it('plans without writing, matches immutable Git bytes and preserves unowned project metadata on replay', async () => {
    const plan = run(bundle);
    expect(plan).toMatchObject({ applied:false, projectsToCreate:0, revisionsToAdd:3, linksToAdd:1 });
    expect(await sql`SELECT 1 FROM rule_nodes`).toHaveLength(0);
    expect(request(bundle, 'f'.repeat(64)).stderr).toContain('STALE_PLAN');
    expect(run(bundle, plan.fingerprint)).toMatchObject({ applied:true, revisionsToAdd:3 });
    expect(request(bundle, plan.fingerprint).stderr).toContain('STALE_PLAN');
    const replay = run(bundle);
    expect(run(bundle,replay.fingerprint)).toMatchObject({ revisionsToAdd:0, linksToAdd:0, unchanged:3 });
    expect(await sql`SELECT owner_user_id,display_name FROM projects WHERE id='p1'`)
      .toEqual([{ owner_user_id:null, display_name:'Fixture' }]);
    expect(await sql`SELECT 1 FROM task_projects`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM rule_revisions`).toHaveLength(3);
    expect(await sql`SELECT 1 FROM rule_bodies`).toHaveLength(3);
  },30000);

  it('blocks changed sources, private data, wrong project, invalid Git object IDs and stale updates atomically', async () => {
    const project = bundle.repositories[0];
    const attempt = (item: object, target = repository) => request({ ownerTask:'root',
      repositories:[{ ...project,repository:target,rules:[item] }] });
    const changed = file('AGENTS.md','New proposed rule');
    expect(attempt(changed).stderr).toContain('REVISION_CONFLICT');
    expect(attempt({ ...changed,blob:'0'.repeat(40) }).stderr).toContain('BLOB_MISMATCH');
    expect(attempt({ ...changed,digest:'0'.repeat(64) }).stderr).toContain('DIGEST_MISMATCH');
    expect(attempt(file('AGENTS.md','Bearer ' + 'a'.repeat(24))).stderr).toContain('SECRET_DETECTED');
    const key = 'git:example.test/other/project';
    expect(attempt({ ...changed,repository:key },key).stderr).toContain('PROJECT_IDENTITY_CONFLICT');
    expect(await sql`SELECT 1 FROM rule_revisions`).toHaveLength(3);
    const newKey = 'git:example.test/owner/new';
    const next = { ownerTask:'root', repositories:[{ repository:newKey,commit,rules:[rules[0]] }] };
    const plan = run(next);
    expect(run(next,plan.fingerprint)).toMatchObject({ projectsToCreate:1, revisionsToAdd:1 });
    expect(await sql`SELECT 1 FROM rule_bodies`).toHaveLength(3);
    expect(await sql`SELECT 1 FROM projects WHERE canonical_key=${newKey} AND owner_user_id='owner'`).toHaveLength(1);
  },30000);

  it('preserves a verified renamed repository registration without changing launch policy or creating a duplicate', async () => {
    const old = 'git:github.com/former/repo', current = 'git:github.com/current/repo';
    const source = { ...file('AGENTS.md','Redirected Git'), repository:current };
    const renamed = { ownerTask:'root', repositories:[{
      repository:current,commit,registration:{key:old,githubId:'12345'},rules:[source],
    }] };
    expect(request(renamed).stderr).toContain('REGISTRATION_CONFLICT');
    await sql`INSERT INTO projects(id,canonical_key,display_name) VALUES('redirected',${old},'Existing')`;
    const plan = run(renamed);
    expect(run(renamed,plan.fingerprint)).toMatchObject({projectsToCreate:0,revisionsToAdd:1});
    expect(run(renamed)).toMatchObject({unchanged:1});
    expect(await sql`SELECT 1 FROM projects WHERE canonical_key=${current}`).toHaveLength(0);
    const catalog = await http(owner,'GET',200);
    expect(catalog.projects.find((p:{id:string})=>p.id==='redirected')).toMatchObject({repository:old,sourceRepository:current});
    const body = await http(owner,'POST',200,{projectId:'redirected',taskId:null,paths:[]});
    expect(body.rules[0].active.source).toMatchObject({repository:current,githubId:'12345'});
  }, 30000);

  it('enforces account, group, CSRF, membership, path validation and the nearest task policy', async () => {
    await http(null,'GET',401);
    await http({ ...owner, csrfValue:'stale' },'PUT',403,draft);
    await http(other,'GET',404,undefined,'?task_id=root');
    await http(owner,'GET',404,undefined,'?task_id=disabled');
    await http(owner,'POST',404,{ ...selection,projectId:'hidden' });
    await http(owner,'POST',400,{ ...selection,paths:['../private'] });
    await http(owner,'POST',400,{ ...selection,extra:true });
    await http(owner,'PUT',422,{ ...draft,text:'api_key = ' + 'b'.repeat(32) });
    await http(owner,'GET',400,undefined,'?task_id=root&task_id=leaf');
    expect((await http(other,'POST',200,{ ...selection,taskId:null })).rules).toEqual([]);
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP','current-members');
    try { await http(owner,'GET',403); } finally { vi.stubEnv('PCP_OIDC_REQUIRED_GROUP',''); }
    const library = await http(owner,'GET',200,undefined,'?task_id=leaf');
    expect(library.selected).toBe('p1');
    expect(library.projects.find((p:{id:string}) => p.id==='p1')).toMatchObject({ boundBy:'root', mirrors:3 });
    expect((await http(owner,'POST',200,selection)).text).toBe('Shared foundation\n\nProject direction\n\nDocumentation only');
    const preview = await http(owner,'POST',200,{ ...selection, paths:null });
    expect(preview.text).toBeNull();
    expect(preview.issues).toEqual(['unknown-paths']);
    await http(owner,'PUT',200,{projectId:'p2',taskId:'second',action:'bind'});
    await http(owner,'POST',404,{...selection,taskId:'second'});
    await http(owner,'PUT',200,{projectId:'p2',taskId:'second',action:'unbind'});
    await http(owner,'POST',200,{...selection,taskId:'second'});
  });
  it('binds library reads and changes to the current authorized hierarchy, brief and sharing policy', async () => {
    const tasks = await import('../src/app/api/v1/rules/tasks/route');
    const taskId = 'snapshot-leaf', query = '?task_id=' + taskId;
    const selected = { ...selection, taskId };
    const current = async () => {
      const result = await tasks.GET(new NextRequest('https://pcp.test/api/v1/rules/tasks' + query, {
        headers: {cookie: '__Host-pcp_session=' + owner.sessionValue},
      }));
      expect(result.status).toBe(200);
      expect(result.headers.get('cache-control')).toBe('private, no-store');
      const header = result.headers.get('X-PCP-Task-Snapshot');
      expect(header).toMatch(/^[a-f0-9]{64}$/);
      return header!;
    };
    await sql`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES
      ('snapshot-root','Root','owner',NULL),('snapshot-other','Another','owner',NULL),
      (${taskId},'Leaf','owner','snapshot-root')`;
    await sql`INSERT INTO rule_task_projects(owner_id,task_id,project_id,repository)
      VALUES('owner',${taskId},'p1',${repository})`;
    try {
      const first = await current();
      await http(owner,'GET',200,undefined,query,first);
      await http(owner,'POST',200,selected,'',first);
      await http(owner,'POST',400,selected,'','malformed');
      await http(owner,'POST',400,{...selected,taskId:null},'',first);
      await http(other,'GET',404,undefined,query,first);
      await http(owner,'POST',404,{...selected,projectId:'hidden'},'',first);
      await http({...owner,csrfValue:'stale'},'PUT',403,{...draft,taskId},'',first);

      const conflict = {code:'TASK_PROMPT_CHANGED'};
      await sql`UPDATE tasks SET title='Updated parent' WHERE id='snapshot-root'`;
      expect(await http(owner,'GET',409,undefined,query,first)).toEqual(conflict);
      expect(await http(owner,'POST',409,selected,'',first)).toEqual(conflict);
      expect(await http(owner,'PUT',409,{...draft,taskId},'',first)).toEqual(conflict);
      expect(await sql`SELECT 1 FROM rule_nodes WHERE task_id=${taskId}`).toHaveLength(0);
      const renamed = await current();
      await sql`UPDATE tasks SET description='Updated instructions' WHERE id=${taskId}`;
      expect(await http(owner,'POST',409,selected,'',renamed)).toEqual(conflict);
      const edited = await current();
      await sql`INSERT INTO task_published_briefs(task_id,revision,publisher,body)
        VALUES (${taskId},1,'owner','{"goal":"Published replacement"}')`;
      expect(await http(owner,'POST',409,selected,'',edited)).toEqual(conflict);
      const published = await current();
      await sql`UPDATE tasks SET parent_id='snapshot-other' WHERE id=${taskId}`;
      expect(await http(owner,'POST',409,selected,'',published)).toEqual(conflict);
      const reparented = await current();
      await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids,revision)
        VALUES(${taskId},'owner',true,'["allowed"]',3)`;
      expect(await http(owner,'POST',409,selected,'',reparented)).toEqual(conflict);
      const restricted = await current();
      await sql`UPDATE tasks SET title='Outside the boundary' WHERE id='snapshot-other'`;
      expect(await current()).toBe(restricted);
      await http(owner,'POST',200,selected,'',restricted);
      await sql`UPDATE task_context_policies SET revision=4 WHERE task_id=${taskId}`;
      expect(await http(owner,'GET',409,undefined,query,restricted)).toEqual(conflict);
      const revised = await current();
      await sql`UPDATE task_context_policies SET enabled=false,revision=5 WHERE task_id=${taskId}`;
      await http(owner,'POST',404,selected,'',revised);
    } finally {
      await sql`DELETE FROM tasks WHERE id IN ('snapshot-leaf','snapshot-root','snapshot-other')`;
    }
  });
  it('intersects a launch restriction with nearer bindings without resurrecting an outer project', async () => {
    await http(owner,'PUT',200,{projectId:'p2',taskId:'second',action:'bind'});
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids,launch_key)
      VALUES('root','owner',true,'["authorized"]',${repository})`;
    try {
      const withConflict = await http(owner,'GET',200,undefined,'?task_id=second');
      expect(withConflict.selected).toBeNull();
      await http(owner,'POST',404,{ ...selection,taskId:'second' });
      await http(owner,'POST',404,{ ...selection,projectId:'p2',taskId:'second' });
      await http(owner,'POST',200,selection);
    } finally {
      await sql`DELETE FROM task_context_policies WHERE task_id='root'`;
      await http(owner,'PUT',200,{projectId:'p2',taskId:'second',action:'unbind'});
    }
  });

  it('keeps drafts isolated, checks exact revisions, and delivers only published additions on verified branches', async () => {
    const { deliveredRules } = await import('../src/lib/rules/delivery');
    const home = {id:'home',ownerUserId:'owner',projectId:'p1',taskId:'leaf'};
    const reader = {owner:'owner',tokenHash:ruleHash('example-reader'),scopeHash:ruleHash('example-grant'),policy:null};
    await sql`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
      VALUES ('rule-reader','owner','test','Test',${ruleHash('example-connection')},
        '{"schema_version":1,"sync_enabled":true,"poll_seconds":30}',now()+interval '1 hour')`;
    await sql`INSERT INTO session_writer_locks(session_id,run_id,owner_key,expires_at)
      VALUES('home','writer','plugin:rule-reader',now()+interval '1 hour')`;
    const renew = async () => {
      await sql`INSERT INTO task_context_grants(token_hash,scope_hash,session_id,run_id,instance_id,expires_at)
        VALUES(${reader.tokenHash},${reader.scopeHash},'home','writer','rule-reader',now()+interval '1 hour')
        ON CONFLICT DO NOTHING`;
    };
    await renew();
    const read = (paths: string[] | null=null) => deliveredRules(home,reader,['root','leaf'],paths);
    expect(await read()).toBeUndefined();
    const { id } = await http(owner,'PUT',200,draft);
    const publish = {action:'publish',projectId:'p1',taskId:'root',id,revision:1,rationale:'Approved example'};
    expect(await read()).toBeUndefined();
    await http(owner,'PUT',200,publish);
    await http(owner,'PUT',409,publish);
    try {
      vi.stubEnv('PCP_RULES_DELIVERY','owner-sha256:' + ruleHash('other'));
      expect(await read()).toBeUndefined();
      expect(await sql`SELECT 1 FROM rule_deliveries`).toHaveLength(0);
      vi.stubEnv('PCP_RULES_DELIVERY','owner-sha256:' + ruleHash('owner'));
      expect(await read()).toMatchObject({status:'ready',text:'Parent requirement'});
      expect(await deliveredRules(home,{...reader,owner:'other'},['root','leaf'],null)).toBeUndefined();
    } finally { vi.stubEnv('PCP_RULES_DELIVERY','true'); }
    expect(await read()).toMatchObject({status:'ready',text:'Parent requirement'});
    expect(await deliveredRules(home,{...reader,owner:'other'},['root','leaf'],null)).toBeUndefined();
    expect(await deliveredRules(home,null,['root','leaf'],null)).toBeUndefined();
    expect(await deliveredRules(home,reader,['leaf'],null)).toBeUndefined();
    await http(owner,'PUT',404,{...draft,id,revision:2,taskId:'leaf'});
    await http(owner,'PUT',200,{...draft,id,revision:2,text:'Draft replacement'});
    expect((await read())?.text).toBe('Parent requirement');
    const history = await http(owner,'GET',200,undefined,'?project_id=p1&task_id=leaf&rule_id=' + id);
    expect(history.revisions.map((v:{state:string}) => v.state)).toEqual(['draft','published','draft']);
    await http(other,'GET',404,undefined,'?project_id=p1&rule_id=' + id);
    const leaf = await http(owner,'PUT',200,{...draft,taskId:'leaf',text:'Leaf condition',paths:['docs/**']});
    await http(owner,'PUT',200,{...publish,taskId:'leaf',id:leaf.id});
    expect(await read()).toMatchObject({status:'paths_required',text:null});
    expect((await read(['docs/secret-name.txt']))?.text).toBe('Parent requirement\n\nLeaf condition');
    expect((await read(['drizzle/002.sql']))?.text).toBe('Parent requirement');
    const ledger = await sql`SELECT manifest,refreshes FROM rule_deliveries`;
    expect(JSON.stringify(ledger)).not.toMatch(/secret-name|Documentation only|Parent requirement|Leaf condition/);
    expect(ledger.some(r=>Number(r.refreshes)>1)).toBe(true);
    await sql`UPDATE plugin_instances SET revoked=true WHERE id='rule-reader'`;
    expect(await read()).toBeUndefined();
    await sql`UPDATE plugin_instances SET revoked=false WHERE id='rule-reader'`;
    await http(owner,'PUT',200,{action:'unbind',projectId:'p1',taskId:'root'});
    expect(await read()).toBeUndefined();
    await http(owner,'PUT',200,{action:'bind',projectId:'p1',taskId:'root'});
    await sql`UPDATE sessions SET project_id='p2' WHERE id='home'`;
    expect(await read()).toBeUndefined();
    expect(await deliveredRules({...home,projectId:'p2'},reader,['root','leaf'],null)).toBeUndefined();
    await sql`UPDATE sessions SET project_id=NULL WHERE id='home'`;
    await renew();
    expect(await deliveredRules({...home,projectId:null},reader,['root','leaf'],null))
      .toMatchObject({status:'paths_required'});
    await sql`UPDATE sessions SET project_id='p1' WHERE id='home'`;
    await renew();
    await http(owner,'PUT',200,{...publish,action:'retire',taskId:'leaf',id:leaf.id,revision:2});
    await http(owner,'PUT',200,{...publish,action:'retire',revision:3});
    expect(await read()).toBeUndefined();
    const { text } = await http(owner,'POST',200,selection);
    expect(text).toBe('Shared foundation\n\nProject direction\n\nDocumentation only');
    await sql`UPDATE users SET component_preferences='{"contextrules":false}' WHERE id='owner'`;
    try {
      await http(owner,'GET',409);
      expect(await read()).toBeUndefined();
    } finally { await sql`UPDATE users SET component_preferences='{}' WHERE id='owner'`; }
  });

  it('requires an explicit private link for projectless children even when the launch policy selects the project', async () => {
    const { deliveredRules } = await import('../src/lib/rules/delivery');
    const root = { projectId:'p2', taskId:'policy-root' };
    const home = { id:'policy-home', ownerUserId:'owner', projectId:null, taskId:'policy-child' };
    const reader = { owner:'owner', tokenHash:ruleHash('policy-reader'), scopeHash:ruleHash('policy-grant'),
      policy:{ id:root.taskId, revision:1 } };
    await sql`INSERT INTO tasks(id,title,owner_user_id,parent_id) VALUES
      (${root.taskId},'Root','owner',NULL),(${home.taskId},'Subtask','owner',${root.taskId})`;
    await sql`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
      VALUES ('policy-reader','owner','policy-device','Reader',${ruleHash('policy-connection')},
        '{"schema_version":1,"sync_enabled":true,"poll_seconds":30}',now()+interval '1 hour')`;
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids,launch_key)
      SELECT ${root.taskId},'owner',true,'["policy-reader"]',canonical_key FROM projects WHERE id=${root.projectId}`;
    await sql`INSERT INTO sessions(id,title,owner_user_id,task_id,project_id)
      VALUES (${home.id},'Worker','owner',${home.taskId},NULL)`;
    await sql`INSERT INTO session_writer_locks(session_id,run_id,owner_key,expires_at)
      VALUES(${home.id},'policy-writer','plugin:policy-reader',now()+interval '1 hour')`;
    await sql`INSERT INTO task_context_grants(token_hash,scope_hash,session_id,run_id,instance_id,policy_task_id,expires_at)
      VALUES(${reader.tokenHash},${reader.scopeHash},${home.id},'policy-writer','policy-reader',${root.taskId},now()+interval '1 hour')`;
    const read = () => deliveredRules(home, reader, [root.taskId,home.taskId], null);
    const catalog = () => http(owner,'GET',200,undefined,'?task_id=' + root.taskId);
    const { id } = await http(owner,'PUT',200,{...draft,...root});
    await http(owner,'PUT',200,{...root,action:'publish',id,revision:1,rationale:'Approved for children'});

    const implicit = { selected:root.projectId, projects:[{ boundBy:root.taskId, removable:false }] };
    expect(await catalog()).toMatchObject(implicit);
    expect((await http(owner,'POST',200,{...root,taskId:home.taskId,paths:[]})).text).toBe(draft.text);
    expect(await read()).toBeUndefined();

    await http(owner,'PUT',200,{...root,action:'bind'});
    expect(await catalog()).toMatchObject({ projects:[{ boundBy:root.taskId, removable:true }] });
    expect(await read()).toMatchObject({ status:'ready', text:draft.text });
    await http(owner,'PUT',200,{...root,action:'unbind'});
    expect(await catalog()).toMatchObject(implicit);
    expect(await read()).toBeUndefined();
  });
});
