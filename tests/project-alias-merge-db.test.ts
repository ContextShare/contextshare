import {createHash, randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {beforeAll, beforeEach, expect, it} from 'vitest';
import {mergeProjectAliases} from '../scripts/merge-project-aliases.mjs';
import {postgresSuite, seedContextPolicy, seedMemberAndAdmin, seedSyncPlugin, type TestSql} from './isolated-postgres';

const pair = {source:'folder',target:'repo'};
const request = {owner:'admin',pairs:[pair]};
const origin = 'git:example.test/team/tools';
const body = 'Keep this private.';
const digest = createHash('sha256').update(body).digest('hex');

postgresSuite('project_merge','Explicit project alias repair',fixture=>{
  let db:TestSql;
  const plan = () => mergeProjectAliases(db,request);

  beforeAll(async()=>{
    db = await fixture.setup();
  },30000);

  beforeEach(async()=>{
    await db`TRUNCATE users,projects,tasks,sessions,events,plugin_instances,task_versions,sync_conflicts CASCADE`;
    await seedMemberAndAdmin(db,'member','admin');
    await db`INSERT INTO projects(id,display_name,canonical_key,git_remotes_json) VALUES
      ('folder','Tools','name:tools','[]'),('repo','Tools',${origin},'["example.test/Team/Tools"]')`;
    await db`INSERT INTO project_workspaces(id,project_id,device_id,device_kind,directory) VALUES
      ('a','folder','desktop','windows','D:/Tools'),('b','repo','desktop','windows','D:/Tools'),
      ('c','repo','server','linux','/src/tools')`;
    await db`INSERT INTO tasks(id,owner_user_id,title) VALUES ('work','admin','Private task')`;
    await db`INSERT INTO task_projects(task_id,project_id,is_primary) VALUES ('work','folder',true)`;
    await db`INSERT INTO sessions(id,title,owner_user_id,project_id,task_id,sync_clock_json) VALUES
      ('old','Private recording','admin','folder','work','{"context_title":{"device":"desktop"}}'),
      ('kept','Unchanged','admin','repo',NULL,'{}')`;
  });

  async function draft(project:string, workspace:string) {
    const id=randomUUID();
    const repository = project === pair.source ? 'name:tools' : origin;
    await db`INSERT INTO rule_bodies(owner_id,digest,body) VALUES('admin',${digest},${body})
      ON CONFLICT DO NOTHING`;
    await db`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind)
      VALUES(${id},'admin',${project},${repository},'addition')`;
    await db`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,rationale,applicability,citation)
      VALUES('admin',${id},1,'Private rule','draft',${digest},'["src/**"]','Check files','When editing.',
        ${db.json({repository,workspaceId:workspace,digest,path:'src/AGENTS.md'})})`;
    return id;
  }

  async function unchanged() {
    expect(await db`SELECT id,display_name,canonical_key FROM projects WHERE archived`).toHaveLength(0);
    expect(await db`SELECT project_id FROM sessions WHERE id='old'`).toEqual([{project_id:'folder'}]);
    expect(await db`SELECT project_id FROM task_projects WHERE task_id='work' AND is_primary`).toEqual([{project_id:'folder'}]);
    expect(await db`SELECT FROM events WHERE action='project.alias_merged'`).toHaveLength(0);
  }

  it('previews without private data and atomically redirects both resolvers while retaining history',async()=>{
    const source=await draft('folder','a');
    await draft('repo','b');
    const mirror=randomUUID();
    await db`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind,source_key)
      VALUES(${mirror},'admin','folder','name:tools','git','AGENTS.md')`;
    await db`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,source,rationale,applicability)
      VALUES('admin',${mirror},1,'Prior','mirror',${digest},'{"path":"AGENTS.md"}','Import','Previously checked.')`;
    const history=await db`SELECT * FROM rule_revisions ORDER BY node_id,revision`;
    const preview=await plan();
    expect(preview).toEqual({applied:false,fingerprint:expect.stringMatching(/^[a-f0-9]{64}$/),
      pairs:[{sessions:1,task_links:1,matching_drafts:1}]});
    expect(JSON.stringify(preview)).not.toMatch(/Tools|Private|admin|folder|recording|AGENTS/);
    expect(await plan()).toEqual(preview);
    await unchanged();

    const outcome=await mergeProjectAliases(db,request,preview.fingerprint);
    expect(outcome).toEqual({...preview,applied:true});
    const {findProject,resolveProject}=await import('../src/lib/project-store');
    expect((await findProject({keys:['name:tools']}))?.id).toBe('repo');
    expect((await resolveProject({name:'Tools'}))?.project.id).toBe('repo');
    expect((await resolveProject({directory:'D:/Tools',deviceId:'desktop'}))?.project.id).toBe('repo');
    expect(await db`SELECT archived,canonical_key,display_name,description FROM projects WHERE id='folder'`)
      .toEqual([{archived:true,canonical_key:'archived:folder',display_name:'Archived duplicate · folder',
        description:expect.stringContaining('Tools (name:tools)')}]);
    expect(await db`SELECT canonical_key,display_name,owner_user_id FROM projects WHERE id='repo'`)
      .toEqual([{canonical_key:origin,display_name:'Tools',owner_user_id:null}]);
    expect(await db`SELECT FROM project_workspaces`).toHaveLength(3);
    expect(await db`SELECT * FROM rule_revisions ORDER BY node_id,revision`).toEqual(history);
    expect(await db`SELECT FROM rule_nodes WHERE id IN (${source},${mirror}) AND project_id='folder'`).toHaveLength(2);
    expect(await db`SELECT project_id,is_primary FROM task_projects WHERE task_id='work'`)
      .toEqual([{project_id:'repo',is_primary:true}]);
    expect(await db`SELECT id,project_id,owner_user_id,sync_clock_json FROM sessions ORDER BY id`).toEqual([
      {id:'kept',project_id:'repo',owner_user_id:'admin',sync_clock_json:{}},
      {id:'old',project_id:'repo',owner_user_id:'admin',sync_clock_json:{
        context_title:{device:'desktop'},project_id:{device:'web',at:expect.any(String)},
      }},
    ]);
    expect(await db`SELECT actor FROM task_versions WHERE action='task.project_updated'`).toEqual([{actor:'operator'}]);
    const [audit]=await db`SELECT details_json FROM events WHERE action='project.alias_merged'`;
    expect(audit.details_json).toMatchObject({fingerprint:preview.fingerprint,source_id:'folder',project_id:'repo',
      original_name:'Tools',original_key:'name:tools',sessions:[{id:'old'}],tasks:[{task_id:'work',is_primary:true}]});
    expect(JSON.stringify(audit)).not.toMatch(/Private|AGENTS|D:\/Tools/);
    await expect(mergeProjectAliases(db,request,preview.fingerprint)).rejects.toThrow('project unavailable');
  });

  it('supports a session-only unowned import and preserves its access scope',async()=>{
    await db`UPDATE sessions SET task_id=NULL,owner_user_id=NULL WHERE id='old'`;
    await db`DELETE FROM task_projects WHERE task_id='work'`;
    const preview=await plan();
    expect(preview.pairs).toEqual([{sessions:1,task_links:0,matching_drafts:0}]);
    await mergeProjectAliases(db,request,preview.fingerprint);
    expect(await db`SELECT project_id,owner_user_id,task_id,public FROM sessions WHERE id='old'`)
      .toEqual([{project_id:'repo',owner_user_id:null,task_id:null,public:false}]);
  });

  it.each(['repo','folder'])('deduplicates an existing same-key alias on %s',async project=>{
    await db`INSERT INTO project_aliases(alias_key,project_id,source) VALUES('name:tools',${project},'prior')`;
    const preview=await plan();
    await mergeProjectAliases(db,request,preview.fingerprint);
    expect(await db`SELECT alias_key,project_id,source FROM project_aliases`)
      .toEqual([{alias_key:'name:tools',project_id:'repo',source:'prior'}]);
  });

  it('keeps legacy organizer replays on the verified target and rejects stale, ambiguous or private aliases',async()=>{
    const {linkProject} = createRequire(import.meta.url)('../scripts/organize-tasks.js');
    const preview = await plan();
    await mergeProjectAliases(db,request,preview.fingerprint);
    await db`INSERT INTO tasks(id,owner_user_id,title) VALUES ('next','admin','Next task'),('other','member','Private task 2')`;
    expect(await linkProject(db,'next','ToOlS')).toBe(true);
    expect(await linkProject(db,'next','tools')).toBe(false);
    expect(await linkProject(db,'other','Tools')).toBe(false);
    expect(await db`SELECT FROM projects WHERE lower(canonical_key)='name:tools'`).toHaveLength(0);
    expect(await db`SELECT project_id FROM task_projects WHERE task_id='next'`).toEqual([{project_id:'repo'}]);
    await db`INSERT INTO project_aliases(alias_key,project_id) VALUES ('name:retired','folder'),('name:TOOLS','folder')`;
    expect(await linkProject(db,'next','Retired')).toBe(false);
    expect(await linkProject(db,'next','tools')).toBe(false);
    expect(await linkProject(db,'other','Fresh-Folder')).toBe(true);
    expect(await db`SELECT canonical_key,owner_user_id FROM projects WHERE display_name='Fresh-Folder'`)
      .toEqual([{canonical_key:'name:fresh-folder',owner_user_id:'member'}]);
  });

  it('keeps current task tags when an old script sees an archived target and preserves reserved names',async()=>{
    const {repointTask,removeUnusedNames} = createRequire(import.meta.url)('../scripts/reconcile-projects.js');
    await db`UPDATE projects SET archived=true WHERE id='folder'`;
    await db`UPDATE task_projects SET project_id='repo' WHERE task_id='work'`;
    expect(await repointTask(db,'old')).toBe(false);
    expect(await db`SELECT project_id FROM task_projects WHERE task_id='work'`).toEqual([{project_id:'repo'}]);
    await db`UPDATE sessions SET project_id='repo' WHERE id='old'`;
    expect(await repointTask(db,'old')).toBe(true);
    await db`INSERT INTO projects(id,display_name,canonical_key) VALUES
      ('reserved','Reserved','name:reserved'),('holder','Alias holder','name:holder'),('unused','Unused','name:unused')`;
    await db`INSERT INTO project_aliases(alias_key,project_id) VALUES ('name:Reserved','holder')`;
    expect(await removeUnusedNames(db)).toEqual([{id:'unused',canonical_key:'name:unused'}]);
    expect(await db`SELECT id FROM projects WHERE archived`).toEqual([{id:'folder'}]);
  });

  it('requires explicit disjoint pairs and an administrator with the same ownership',async()=>{
    await expect(mergeProjectAliases(db,{...request,pairs:[]})).rejects.toThrow('invalid request');
    await expect(mergeProjectAliases(db,{...request,pairs:[pair,pair]})).rejects.toThrow('overlapping');
    await expect(mergeProjectAliases(db,{...request,owner:'member'})).rejects.toThrow('admin owner');
    await db`UPDATE projects SET owner_user_id='member' WHERE id='repo'`;
    await expect(plan()).rejects.toThrow('project ownership');
    await unchanged();
  });

  it('rejects ambiguous, fuzzy and conflicting identities',async()=>{
    await db`UPDATE projects SET display_name='tools' WHERE id='folder'`;
    await expect(plan()).rejects.toThrow('project names');
    await db`UPDATE projects SET display_name='Tools' WHERE id='folder'`;
    await db`UPDATE project_workspaces SET directory='D:/tools' WHERE id='a'`;
    await expect(plan()).rejects.toThrow('workspace mismatch');
    await db`UPDATE project_workspaces SET directory='D:/Tools' WHERE id='a'`;
    await db`INSERT INTO projects(id,display_name,canonical_key) VALUES('third','Another','name:another')`;
    await db`INSERT INTO project_workspaces(id,project_id,device_id,device_kind,directory)
      VALUES('overlap','third','desktop','windows','D:/Tools')`;
    await expect(plan()).rejects.toThrow('ambiguous workspace');
    await db`INSERT INTO project_aliases(alias_key,project_id) VALUES('name:tools','third')`;
    await expect(plan()).rejects.toThrow('alias conflict');
    await unchanged();
  });

  it('refuses other owners, locked sessions and duplicate task links',async()=>{
    await db`UPDATE sessions SET owner_user_id='member' WHERE id='old'`;
    await expect(plan()).rejects.toThrow('session ownership');
    await db`UPDATE sessions SET owner_user_id='admin',mode='locked' WHERE id='old'`;
    await expect(plan()).rejects.toThrow('protected session');
    await db`UPDATE sessions SET mode='wild' WHERE id='old'`;
    await db`INSERT INTO task_projects(task_id,project_id) VALUES ('work','repo')`;
    await expect(plan()).rejects.toThrow('task link collision');
    await unchanged();
  });

  it('guards bindings, policies and grants including snapshots that a session move would delete',async()=>{
    await seedSyncPlugin(db,'writer','admin','desktop','Private device','test-token');
    await seedContextPolicy(db,'work','admin',true,['writer']);
    await expect(plan()).rejects.toThrow('pending policy');
    await db`UPDATE task_context_policies SET enabled=false`;
    await db`INSERT INTO task_context_grants(token_hash,instance_id,session_id,run_id,policy_task_id,scope_hash,expires_at)
      VALUES('token','writer','old','run','work','scope',now()-interval '1 hour')`;
    await db`INSERT INTO context_history_snapshots(grant_hash,source_id,id,rows_json)
      VALUES('token','kept',${randomUUID()},'[]')`;
    await expect(plan()).rejects.toThrow('grant');
    expect(await db`SELECT FROM context_history_snapshots`).toHaveLength(1);
    await db`INSERT INTO rule_task_projects(owner_id,task_id,project_id,repository)
      VALUES('admin','work','folder','name:tools')`;
    await expect(plan()).rejects.toThrow('rule binding');
    await unchanged();
  });

  it('requires matching complete unpublished histories, including path selectors and older revisions',async()=>{
    await draft('folder','a');
    await expect(plan()).rejects.toThrow('draft history');
    const target=await draft('repo','b');
    await db`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,rationale,applicability,citation)
      SELECT owner_id,node_id,2,title,state,digest,paths,rationale,applicability,citation FROM rule_revisions`;
    await plan();
    await db`UPDATE rule_revisions SET paths='["docs/**"]' WHERE node_id=${target} AND revision=1`;
    await expect(plan()).rejects.toThrow('draft history');
    await db`UPDATE rule_revisions SET state='published' WHERE node_id=${target} AND revision=1`;
    await expect(plan()).rejects.toThrow('non-draft');
    await unchanged();
  });

  it('only equates verified original workspace and local imports with the same commit, digest, path and filter',async()=>{
    const commit='a'.repeat(40), path='src/AGENTS.md';
    const ids:string[]=[];
    await db`INSERT INTO rule_bodies(owner_id,digest,body) VALUES ('admin',${digest},${body})`;
    for (const workspace of [true,false]) {
      const project=workspace ? 'folder' : 'repo';
      const repository=workspace ? 'name:tools' : origin;
      const kind=workspace ? 'workspace' : 'local';
      const data=['pcp-draft-v1','admin',project,repository,path,digest,...(workspace ? ['a'] : [])];
      const bytes=createHash('sha256').update(JSON.stringify(data)).digest().subarray(0,16);
      bytes[6]=(bytes[6]&15)|128;
      bytes[8]=(bytes[8]&63)|128;
      const id=bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/,'$1-$2-$3-$4-$5');
      ids.push(id);
      const citation=workspace ? db.json({repository,path,workspace:true,digest,lines:1,parentCommit:commit,workspaceId:'a'}) : null;
      const condition=workspace ? 'When changing files under src.' : 'When the task changes files matching the listed paths.';
      await db`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind)
        VALUES(${id},'admin',${project},${repository},'addition')`;
      await db`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,rationale,applicability,citation)
        VALUES('admin',${id},1,${kind+' · '+path},'draft',${digest},'["src/**"]',
          ${'Review imported '+kind+' file '+path+' against base commit '+commit+'.'},${condition},${citation})`;
    }
    const preview=await plan();
    expect(preview.pairs[0].matching_drafts).toBe(1);
    const originals=await db`SELECT * FROM rule_revisions ORDER BY node_id`;
    await db`UPDATE rule_revisions SET applicability='When editing manually.' WHERE node_id=${ids[1]}`;
    await expect(plan()).rejects.toThrow('draft history');
    await db`UPDATE rule_revisions SET applicability='When the task changes files matching the listed paths.',
      rationale=replace(rationale,${commit},${'b'.repeat(40)}) WHERE node_id=${ids[1]}`;
    await expect(plan()).rejects.toThrow('draft history');
    await db`UPDATE rule_revisions SET rationale=replace(rationale,${'b'.repeat(40)},${commit}) WHERE node_id=${ids[1]}`;
    const fake=randomUUID();
    await db`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind)
      VALUES(${fake},'admin','repo',${origin},'addition')`;
    await db`UPDATE rule_revisions SET node_id=${fake} WHERE node_id=${ids[1]}`;
    await db`DELETE FROM rule_nodes WHERE id=${ids[1]}`;
    await expect(plan()).rejects.toThrow('draft history');
    await db`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind)
      VALUES(${ids[1]},'admin','repo',${origin},'addition')`;
    await db`UPDATE rule_revisions SET node_id=${ids[1]} WHERE node_id=${fake}`;
    await db`DELETE FROM rule_nodes WHERE id=${fake}`;
    await mergeProjectAliases(db,request,preview.fingerprint);
    expect(await db`SELECT * FROM rule_revisions ORDER BY node_id`).toEqual(originals);
  });

  it('fails the whole batch on a stale preview or an error after the first write',async()=>{
    await db`INSERT INTO projects(id,display_name,canonical_key,git_remotes_json) VALUES
      ('second','Docs','name:docs','[]'),('kept','Docs','git:example.test/team/docs','["example.test/team/docs"]')`;
    await db`INSERT INTO project_workspaces(id,project_id,device_id,device_kind,directory) VALUES
      ('d','second','desktop','windows','D:/Docs'),('e','kept','desktop','windows','D:/Docs')`;
    const batch={owner:'admin',pairs:[pair,{source:'second',target:'kept'}]};
    const preview=await mergeProjectAliases(db,batch);
    await db`INSERT INTO sessions(id,title,owner_user_id,project_id) VALUES('late','Late','admin','second')`;
    await expect(mergeProjectAliases(db,batch,preview.fingerprint)).rejects.toThrow('preview changed');
    await unchanged();
    const latest=await mergeProjectAliases(db,batch);
    await db`ALTER TABLE projects ADD CONSTRAINT synthetic_failure CHECK (id<>'second' OR NOT archived)`;
    try {
      await expect(mergeProjectAliases(db,batch,latest.fingerprint)).rejects.toMatchObject({code:'23514'});
      await unchanged();
      expect(await db`SELECT FROM project_aliases`).toHaveLength(0);
      expect(await db`SELECT FROM task_versions WHERE action='task.project_updated'`).toHaveLength(0);
    } finally {
      await db`ALTER TABLE projects DROP CONSTRAINT synthetic_failure`;
    }
  });
});
