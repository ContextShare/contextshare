import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { standalone } from '../src/lib/component-mode';
import { postgresSuite, seedMemberAndAdmin, seedSyncPlugin, type TestSql } from './isolated-postgres';
import { authRequest, expectJson, expectJsonCode, jsonRequest } from './route-request';

const digest = (value:string)=>createHash('sha256').update(value).digest('hex');
const remote = 'git:example.test/team/current';
const canonical = 'git:example.test/team/original';
const workspace = (directory:string)=>digest(JSON.stringify(['writer',directory]));
const token = 'pcpi_'+digest('member');
const adminToken = 'pcpi_'+digest('admin');

postgresSuite('root_rules','Private Rules bindings at registration',fixture=>{
  let raw:TestSql;
  let lifecycle:typeof import('../src/app/api/v1/plugin/lifecycle/route');
  const links = (task:string)=>raw`SELECT owner_id,project_id,repository FROM rule_task_projects WHERE task_id=${task}`;
  async function start(hints:object={}, credential=token) {
    const body = {action:'start',native_id:randomUUID(),run_id:randomUUID(),title:'Check project registration',...hints};
    const data = await expectJson(lifecycle.POST(jsonRequest('/api/v1/plugin/lifecycle','POST',credential,body)));
    return {task:data.task_id as string, session:data.session_id as string, body};
  }
  async function begin(hints:object={}, credential=token) {
    return start({project_key:remote,...hints},credential);
  }
  async function noLink(hints:object={}, credential=token) {
    const result = await begin(hints,credential);
    expect(await links(result.task)).toHaveLength(0);
    return result;
  }
  async function publish(owner='member',repository=canonical) {
    const id=randomUUID(), text='Check the receiver.';
    await raw`INSERT INTO rule_bodies(owner_id,digest,body)
      VALUES(${owner},${digest(text)},${text}) ON CONFLICT DO NOTHING`;
    await raw`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind)
      VALUES(${id},${owner},'selected',${repository},'addition')`;
    await raw`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,rationale,applicability)
      VALUES(${owner},${id},1,'Review the recipient','published',${digest(text)},'Verify scope','When sending work.')`;
    return id;
  }
  async function contextReader(identity:{native_id:string;run_id:string}) {
    const grants=await import('../src/app/api/v1/plugin/context-grants/route');
    const context=await import('../src/app/api/v1/agent/context/route');
    const {native_id,run_id}=identity;
    const grant=await expectJson(grants.POST(jsonRequest('/api/v1/plugin/context-grants','POST',token,{native_id,run_id})));
    return (query:string,headers:Record<string,string>={})=>
      context.GET(authRequest('/api/v1/agent/context?'+query,'GET',grant.access_token,undefined,headers));
  }
  async function read(identity:{native_id:string;run_id:string},path?:string) {
    const get=await contextReader(identity);
    const query=path ? '&path='+encodeURIComponent(path) : '';
    return expectJson(get('level=L1'+query));
  }

  beforeAll(async()=>{
    raw=await fixture.setup({PCP_OIDC_REQUIRED_GROUP:'',PCP_OIDC_USE_ENV:'1'});
    lifecycle=await import('../src/app/api/v1/plugin/lifecycle/route');
  },30000);
  beforeEach(async()=>{
    vi.stubEnv('PCP_RULES_ENABLED','true');
    vi.stubEnv('PCP_RULES_DELIVERY','true');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP','');
    await raw`TRUNCATE users,projects,tasks,sessions,events,plugin_instances,task_versions CASCADE`;
    await seedMemberAndAdmin(raw,'member','admin');
    await seedSyncPlugin(raw,'writer','member','device','Editor',token);
    await seedSyncPlugin(raw,'other','admin','second','Editor',adminToken);
    await raw`INSERT INTO projects(id,owner_user_id,display_name,canonical_key,git_remotes_json,sync_clock_json)
      VALUES('selected','member','Reviewed project',${canonical},'["example.test/team/original","example.test/TEAM/Current"]',
        '{"git_remotes":{"device":"web"}}')`;
  });

  it('backfills old scope without altering the published body and accepts legacy inserts on replay',async()=>{
    const id=await publish(), script=await readFile('drizzle/075_rule_change_scope.sql','utf8');
    await raw.begin(async tx=>{
      await tx`ALTER TABLE rule_revisions DISABLE TRIGGER pcp_rule_scope_default`;
      await tx`ALTER TABLE rule_revisions ALTER COLUMN change_scope DROP NOT NULL`;
      await tx`UPDATE rule_revisions SET change_scope=NULL, paths='["docs/**"]' WHERE node_id=${id}`;
      await tx.unsafe(script);
      await tx`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,rationale,applicability,change_scope)
        SELECT owner_id,node_id,2,title,'draft',digest,rationale,applicability,'Only headings'
        FROM rule_revisions WHERE node_id=${id}`;
      await tx`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,rationale,applicability)
        SELECT owner_id,node_id,3,title,'published',digest,rationale,applicability
        FROM rule_revisions WHERE node_id=${id} AND revision=2`;
      await tx.unsafe(script);
      const rows=await tx`SELECT change_scope,digest FROM rule_revisions WHERE node_id=${id} ORDER BY revision`;
      expect(rows.map(r=>r.change_scope)).toEqual(['This project · Matching files','Only headings','Only headings']);
      expect(rows.every(r=>r.digest===digest('Check the receiver.'))).toBe(true);
    });
    for (const invalid of [' ','a\nb','x'.repeat(301)]) {
      await expect(raw`UPDATE rule_revisions SET change_scope=${invalid} WHERE node_id=${id}`)
        .rejects.toMatchObject({code:'23514'});
    }
  });

  it('pins the canonical project and exposes the condition only after a separate authorized L1 read',async()=>{
    const id=await publish();
    await raw`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,rationale,applicability)
      SELECT owner_id,node_id,2,title,'draft',digest,rationale,'Pending replacement' FROM rule_revisions WHERE node_id=${id}`;
    vi.stubEnv('PCP_RULES_DELIVERY','owner-sha256:'+digest('member'));
    const root=await begin();
    const expected={owner_id:'member',project_id:'selected',repository:canonical};
    expect(await links(root.task)).toEqual(standalone ? [] : [expected]);
    const original=await begin({project_key:canonical,adapter:'opencode',native_id:'ses_original'});
    expect(await links(original.task)).toEqual(standalone ? [] : [expected]);
    expect(await raw`SELECT FROM task_projects WHERE task_id=${root.task}`).toHaveLength(0);
    expect(await raw`SELECT FROM task_context_policies WHERE task_id=${root.task}`).toHaveLength(0);
    expect(await raw`SELECT FROM task_context_grants WHERE session_id=${root.session}`).toHaveLength(0);
    expect(await raw`SELECT FROM rule_task_decisions WHERE task_id=${root.task}`).toHaveLength(0);
    const child=await noLink({parent_native_id:root.body.native_id});
    const pending={text:'',candidates:[{condition:'When sending work.',decision:'pending',revision:1}]};
    for (const session of [root,child]) {
      const payload=await read(session.body);
      if (standalone) expect(payload.rules).toBeNull();
      else expect(payload.rules).toMatchObject(pending);
    }
    await raw`DELETE FROM rule_task_projects WHERE task_id=${root.task}`;
    expect((await noLink(root.body)).task).toBe(root.task);
    expect((await start({resume_from:root.session})).task).toBe(root.task);
    expect(await links(root.task)).toHaveLength(0);
    expect((await read(child.body)).rules).toBeNull();
  });

  it('keeps a previously imported session separate when a later lifecycle start supplies the remote',async()=>{
    await publish();
    const native_id=randomUUID();
    const sync=await import('../src/app/api/v1/plugin/sync/route');
    const imported=await expectJson(sync.POST(jsonRequest('/api/v1/plugin/sync','POST',token,{
      native_id,fingerprint:digest('recording'),title:'Import previous work',messages:[],
    })));
    const resumed=await noLink({native_id});
    expect(resumed.session).toBe(imported.session_id);
  });

  it('requires a publication by the eligible account, including admins on unowned projects',async()=>{
    await publish('admin');
    await noLink();
    await noLink({},adminToken);
    await raw`UPDATE projects SET owner_user_id=NULL WHERE id='selected'`;
    await publish();
    await noLink();
    const admin=await begin({},adminToken);
    expect(await links(admin.task)).toEqual(standalone ? [] : [
      {owner_id:'admin',project_id:'selected',repository:canonical},
    ]);
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP','required');
    await noLink({},adminToken);
  });

  it('excludes stale, task-only, draft and retired publications and never backfills a retry',async()=>{
    await publish('member',remote);
    const prior=await noLink();
    const id=await publish();
    await noLink(prior.body);
    await raw`UPDATE rule_nodes SET task_id=${prior.task} WHERE id=${id}`;
    await noLink();
    await raw`UPDATE rule_nodes SET task_id=NULL WHERE id=${id}`;
    await raw`UPDATE rule_revisions SET state='draft' WHERE node_id=${id}`;
    await noLink();
    await raw`UPDATE rule_revisions SET state='published' WHERE node_id=${id}`;
    await raw`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,rationale,applicability)
      SELECT owner_id,node_id,2,title,'retired',digest,rationale,applicability FROM rule_revisions WHERE node_id=${id}`;
    await noLink();
  });

  it('offers a path-only publication after a separate L1 read without disclosing the action',async()=>{
    const id=await publish();
    await raw`UPDATE rule_revisions SET paths='["docs/**"]' WHERE node_id=${id}`;
    const root=await begin();
    expect(await links(root.task)).toHaveLength(standalone ? 0 : 1);
    expect(await raw`SELECT FROM task_context_grants WHERE session_id=${root.session}`).toHaveLength(0);
    expect(await raw`SELECT FROM rule_deliveries WHERE session_id=${root.session}`).toHaveLength(0);
    const unknown=await read(root.body);
    if (standalone) return expect(unknown.rules).toBeNull();
    const candidate={condition:'When sending work.',decision:'pending',paths:['docs/**']};
    expect(unknown.rules).toMatchObject({status:'paths_required',text:null,candidates:[{...candidate,needsPaths:true}]});
    const miss=await read(root.body,'src/app.ts');
    expect(miss.rules).toMatchObject({status:'ready',text:'',candidates:[]});
    const match=await read(root.body,'docs/guide.md');
    expect(match.rules).toMatchObject({status:'ready',text:'',candidates:[candidate]});
    expect(JSON.stringify([unknown,miss,match])).not.toMatch(/Check the receiver|actionRange/);
  });

  it('accepts exactly one explicit L1 no-files flag and still requires a context grant',async()=>{
    const root=await begin(), get=await contextReader(root.body);
    const context=await import('../src/app/api/v1/agent/context/route');
    await expectJsonCode(context.GET(jsonRequest('/api/v1/agent/context?level=L1&no_files=1','GET',token)),
      401,'CONTEXT_TOKEN_REJECTED');
    for (const query of ['no_files=1','level=L1&no_files','level=L1&no_files=0','level=L1&no_files=true',
      'level=L1&no_files=01','level=L1&no_files=%201','level=L1&no_files=1&no_files=1',
      'level=L1&no_files=1&no_files=0','level=L1&no_files=1&path=','level=L1&path=guide.md&no_files=1']) {
      await expectJsonCode(get(query),400,'INVALID_RULE_PATHS');
    }
    await expectJsonCode(get('level=L2&no_files=1'),400,'INVALID_CONTEXT_LEVEL');
    expect(await expectJson(get('no_files=1',{'x-pcp-context-level':'L1'})))
      .toMatchObject({level:'L1',task_id:root.task,rules:null});
    expect(await raw`SELECT FROM rule_deliveries WHERE session_id=${root.session}`).toHaveLength(0);
  });

  it('keeps global and project rules for no-file work and refreshes stale validators on every scope change',async()=>{
    const account=await publish(), file=await publish();
    await publish();
    await raw`UPDATE rule_nodes SET project_id=NULL,repository='pcp:global' WHERE id=${account}`;
    await raw`UPDATE rule_revisions SET paths='["docs/**"]' WHERE node_id=${file}`;
    const root=await begin(), get=await contextReader(root.body);
    const unknown=await expectJson(get('level=L1'));
    const none='level=L1&no_files=1';
    if (standalone) {
      expect(unknown.rules).toBeNull();
      expect((await expectJson(get(none))).rules).toBeNull();
      return;
    }
    const current={scope:'global',decision:'pending'}, project={scope:'project',decision:'pending',paths:[]};
    const path={scope:'project',decision:'pending',paths:['docs/**']};
    expect(unknown.rules).toMatchObject({status:'paths_required',text:null,
      candidates:[current,project,{...path,needsPaths:true}]});
    const key=unknown.rules.candidates[0].key;
    await raw`INSERT INTO rule_task_decisions(owner_id,task_id,node_id,revision,scope_hash,applies,decided_by)
      VALUES('member',${root.task},${account},1,${key},true,${root.session})`;
    await raw`INSERT INTO rule_condition_checks(owner_id,task_id,node_id,revision,scope_hash,session_id,evidence)
      VALUES('member',${root.task},${account},1,${key},${root.session},'Sending work to the recipient.')`;
    const refresh=async (query:string,prior:{revision:string;rules_revision:string})=>{
      const next=await expectJson(get(query,{'x-pcp-l1-revision':prior.revision,
        'x-pcp-rules-revision':prior.rules_revision,prefer:'return=minimal'}));
      expect(next).toMatchObject({unchanged:true,rules_unchanged:false});
      expect(next.rules_revision).not.toBe(prior.rules_revision);
      return next;
    };
    const pending=await refresh('level=L1',unknown);
    expect(pending.rules).toMatchObject({status:'paths_required',text:null});
    const resolved=await refresh(none,pending);
    const applied={scope:'global',key,decision:'apply',checked:true};
    expect(resolved.rules).toMatchObject({status:'ready',text:'Check the receiver.',candidates:[applied,project]});
    const reverted=await refresh('level=L1',resolved);
    expect(reverted.rules_revision).toBe(pending.rules_revision);
    expect(reverted.rules).toMatchObject({status:'paths_required',text:null});
    expect(JSON.stringify(reverted)).not.toMatch(/Check the receiver|actionRange/);
    const matched=await refresh('level=L1&path=docs/guide.md',reverted);
    expect(matched.rules.candidates).toMatchObject([applied,project,path]);
    const cleared=await refresh(none,matched);
    expect(cleared.rules).toEqual(resolved.rules);
    expect(cleared.rules_revision).toBe(resolved.rules_revision);
    const unmatched=await refresh('level=L1&path=src/app.ts',cleared);
    expect(unmatched.rules.candidates).toEqual(cleared.rules.candidates);
    vi.stubEnv('PCP_RULES_DELIVERY','false');
    expect((await refresh(none,unmatched)).rules).toBeNull();
  });

  it('requires enabled delivery and an active component and rejects an unverified remote',async()=>{
    await publish();
    vi.stubEnv('PCP_RULES_DELIVERY','owner-sha256:'+digest('other'));
    await noLink();
    vi.stubEnv('PCP_RULES_DELIVERY','true');
    vi.stubEnv('PCP_RULES_ENABLED','false');
    await noLink();
    vi.stubEnv('PCP_RULES_ENABLED','true');
    await raw`UPDATE users SET component_preferences='{"contextrules":false}' WHERE id='member'`;
    await noLink();
    await raw`UPDATE users SET component_preferences='{}' WHERE id='member'`;
    await raw`UPDATE projects SET sync_clock_json='{}' WHERE id='selected'`;
    await noLink();
    await raw`INSERT INTO project_aliases(alias_key,project_id) VALUES('git:example.test/team/alias','selected')`;
    await noLink({project_key:'git:example.test/team/alias'});
  });

  it('requires a unique saved canonical origin and a current same-device checkout without web approval',async()=>{
    await publish();
    await raw`UPDATE projects SET sync_clock_json='{}' WHERE id='selected'`;
    await raw`INSERT INTO project_workspaces(id,project_id,device_id,device_kind,directory)
      VALUES('work','selected','device','linux','/code'),('other','selected','second','linux','/elsewhere')`;
    const hints={project_key:canonical,workspace_keys:[workspace('/code')]};
    const root=await start(hints);
    expect(await links(root.task)).toEqual(standalone ? [] : [
      {owner_id:'member',project_id:'selected',repository:canonical},
    ]);
    expect(await raw`SELECT FROM task_context_grants WHERE session_id=${root.session}`).toHaveLength(0);
    expect(await raw`SELECT FROM task_projects WHERE task_id=${root.task}`).toHaveLength(0);
    const payload=await read(root.body);
    expect(payload.history).toEqual([]);
    if (standalone) expect(payload.rules).toBeNull();
    else expect(payload.rules).toMatchObject({text:'',candidates:[{decision:'pending',condition:'When sending work.'}]});
    await noLink({project_key:canonical});
    await noLink({...hints,workspace_keys:[workspace('/elsewhere')]});
    await noLink({...hints,workspace_keys:[...hints.workspace_keys,workspace('/old')]});
    await noLink({...hints,project_key:remote});
    await noLink({...hints,project_key:'git:example.test/team/unknown'});
    await raw`UPDATE projects SET git_remotes_json='[]' WHERE id='selected'`;
    await noLink(hints);
  });

  it('keeps duplicate origins and web-cleared assignments out of private links',async()=>{
    await publish();
    const hints={project_key:canonical,workspace_keys:[workspace('/code')]};
    await raw`UPDATE projects SET sync_clock_json='{}' WHERE id='selected'`;
    await raw`INSERT INTO project_workspaces(id,project_id,device_id,device_kind,directory)
      VALUES('work','selected','device','linux','/code')`;
    await raw`INSERT INTO projects(id,owner_user_id,display_name,canonical_key,git_remotes_json)
      VALUES('duplicate','member','Other project','name:duplicate','["example.test/team/original"]')`;
    await noLink(hints);
    await raw`UPDATE projects SET archived=true WHERE id='duplicate'`;
    await raw`UPDATE projects SET sync_clock_json='{"git_remotes":{"device":"web"}}',
      git_remotes_json='["example.test/team/current"]' WHERE id='selected'`;
    await noLink(hints);
    await raw`UPDATE projects SET git_remotes_json='[]' WHERE id='selected'`;
    await noLink(hints);
    await raw`UPDATE projects SET sync_clock_json='{"git_remotes":{"device":"web"},"workspaces":{"device":"web"}}',
      git_remotes_json='["example.test/team/original"]' WHERE id='selected'`;
    expect(await links((await start(hints)).task)).toHaveLength(standalone ? 0 : 1);
    await raw`DELETE FROM project_workspaces WHERE id='work'`;
    await noLink(hints);
    await noLink({project_key:canonical});
  });

  it('allows a name-only project only with a unique, verified checkout and no Git identity',async()=>{
    await raw`UPDATE projects SET canonical_key='name:notes',git_remotes_json='[]',sync_clock_json='{}'
      WHERE id='selected'`;
    await publish('member','name:notes');
    await raw`INSERT INTO project_workspaces(id,project_id,device_id,device_kind,directory)
      VALUES('work','selected','device','linux','/notes'),('scratch','selected','device','linux','/home/user/.codex/tmp')`;
    const hints={workspace_keys:[workspace('/notes')]};
    const root=await start(hints);
    expect(await links(root.task)).toEqual(standalone ? [] : [
      {owner_id:'member',project_id:'selected',repository:'name:notes'},
    ]);
    const payload=await read(root.body);
    if (standalone) expect(payload.rules).toBeNull();
    else expect(payload.rules).toMatchObject({text:'',candidates:[{decision:'pending',condition:'When sending work.'}]});
    await noLink(hints);
    expect(await links((await start({workspace_keys:[workspace('/home/user/.codex/tmp')]})).task)).toHaveLength(0);
    await raw`INSERT INTO projects(id,owner_user_id,display_name,canonical_key)
      VALUES('overlap','member','Other notes','name:other')`;
    await raw`INSERT INTO project_workspaces(id,project_id,device_id,device_kind,directory)
      VALUES('also','overlap','device','linux','/notes')`;
    expect(await links((await start(hints)).task)).toHaveLength(0);
    await raw`DELETE FROM project_workspaces WHERE id='also'`;
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES('parent','Owner policy','member')`;
    await raw`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids,launch_key)
      VALUES('parent','member',false,'[]','name:notes')`;
    expect(await links((await start(hints)).task)).toHaveLength(0);
    await raw`DELETE FROM task_context_policies WHERE task_id='parent'`;
    await raw`INSERT INTO project_aliases(alias_key,project_id) VALUES(${canonical},'selected')`;
    expect(await links((await start(hints)).task)).toHaveLength(0);
    await raw`DELETE FROM project_aliases WHERE project_id='selected'`;
    await raw`UPDATE projects SET sync_clock_json='{"git_remotes":{"device":"web"}}' WHERE id='selected'`;
    expect(await links((await start(hints)).task)).toHaveLength(0);
  });

  it('rejects ambiguous, stale or conflicting workspaces while accepting a matching checkout',async()=>{
    await publish();
    const keys=[workspace('/code')];
    await raw`INSERT INTO project_workspaces(id,project_id,device_id,device_kind,directory)
      VALUES('work','selected','device','linux','/code')`;
    const paired=await begin({workspace_keys:keys});
    expect(await links(paired.task)).toHaveLength(standalone ? 0 : 1);
    await noLink({workspace_keys:[workspace('/unknown')]});
    expect(await links((await start({workspace_keys:keys})).task)).toHaveLength(0);
    await raw`INSERT INTO projects(id,owner_user_id,display_name,canonical_key,git_remotes_json,sync_clock_json)
      VALUES('overlap','member','Another project','name:other','["example.test/team/current"]',
        '{"git_remotes":{"device":"web"}}')`;
    await noLink();
    await raw`UPDATE projects SET git_remotes_json='["example.test/team/other"]' WHERE id='overlap'`;
    await raw`INSERT INTO project_workspaces(id,project_id,device_id,device_kind,directory)
      VALUES('nested','overlap','device','linux','/code/private')`;
    await noLink({workspace_keys:[...keys,workspace('/code/private')]});
  });

  it('respects pending spawns and explicit launch boundaries, even when the device is excluded',async()=>{
    await publish();
    await noLink({parent_native_id:randomUUID()});
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES('parent','Owner policy','member')`;
    await raw`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids,launch_key)
      VALUES('parent','member',true,'["writer"]',${remote})`;
    await raw`INSERT INTO rule_task_projects(owner_id,task_id,project_id,repository)
      VALUES('member','parent','selected',${canonical})`;
    const routed=await noLink();
    expect(await raw`SELECT parent_id FROM tasks WHERE id=${routed.task}`).toEqual([{parent_id:'parent'}]);
    expect(await links('parent')).toHaveLength(1);
    await raw`UPDATE task_context_policies SET enabled=false WHERE task_id='parent'`;
    const denied=await noLink();
    expect(await raw`SELECT parent_id FROM tasks WHERE id=${denied.task}`).toEqual([{parent_id:null}]);
  });
});
