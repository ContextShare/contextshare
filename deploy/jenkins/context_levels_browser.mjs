import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  host, api, fixtureDatabase, privateRead, hash, randomSecret, assertFields, accountRequest, reviewerIdentity, failCheck,
} from './browser_fixture.mjs';

// Run from the verified release archive in the job-private Chromium container.
// The existing synthetic reviewer is the only account with Rules delivery on.
const reviewer = reviewerIdentity(false);
const bytes = value => Buffer.byteLength(JSON.stringify(value),'utf8');
const tag = randomUUID(), native = randomUUID(), runId = randomUUID(), requestId = randomUUID();
const id = label => 'tsk_levels_'+tag+'_'+label;
const [parent,home,sibling,child,linked,projectPeer,known] =
  ['parent','home','sibling','child','linked','project','known'].map(id);
const project = 'levels-'+tag, repository = 'git:example.test/owner/'+project;
const [reader,source,standalone] = [randomUUID(),randomUUID(),randomUUID()].map(i=>'ses_'+i);
const globalNode = randomUUID();
const globalRule = 'Verify that the active session is `'+reader+'`.';
const rule = 'Verify that only `'+home+'` appears in the task briefs.';
const deviceId = 'ci-levels-'+tag.slice(0,8), instanceId = 'levels-'+tag, externalKey = deviceId+':codex:'+native;
const delegated = randomUUID(), delegatedKey = deviceId+':codex:'+delegated;
const token = 'pcpi_'+randomSecret();
const stateDir = '/tmp/context-levels-'+tag;
const configFile = stateDir+'/instance.json';
const cfg = {baseUrl:host,token,stateDir,configFile,deviceId,instanceId};
const settings = {instance_id:instanceId,device_id:deviceId,config:{sync_enabled:true}};
let phase = 'isolated runtime and packaged plugin';

async function seed(sql) {
  await sql.begin(async tx => {
    await tx`INSERT INTO projects(id,canonical_key,display_name,git_remotes_json,owner_user_id)
      VALUES (${project},${repository},'Context levels',${tx.json([repository.slice(4)])},'reviewer')`;
    await tx`INSERT INTO tasks(id,title,parent_id,owner_user_id,description) VALUES
      (${parent},'Parent',NULL,'reviewer','Private parent description'),
      (${home},'Current task',${parent},'reviewer','Home task description'),
      (${sibling},'Sibling',${parent},'reviewer','Private sibling description'),
      (${child},'Child',${home},'reviewer',NULL),
      (${linked},'Other root',NULL,'reviewer','Private linked description'),
      (${projectPeer},'Shared project',NULL,'reviewer','Private project description'),
      (${known},'Known task',NULL,'reviewer','Direct task description')`;
    await tx`INSERT INTO task_projects(task_id,project_id,is_primary)
      VALUES (${home},${project},true),(${projectPeer},${project},true)`;
    const node = randomUUID();
    await tx`INSERT INTO rule_nodes(id,owner_id,project_id,repository,kind)
      VALUES (${globalNode},'reviewer',NULL,'pcp:global','addition'),
        (${node},'reviewer',${project},${repository},'addition')`;
    await tx`INSERT INTO rule_bodies(owner_id,digest,body) VALUES
      ('reviewer',${hash(globalRule)},${globalRule}),('reviewer',${hash(rule)},${rule})`;
    await tx`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,rationale,applicability)
      VALUES ('reviewer',${globalNode},1,'Session identity','published',${hash(globalRule)},'[]','Isolated CI rule','When reading a session.'),
        ('reviewer',${node},1,'Context levels','published',${hash(rule)},'[]','Isolated CI rule','When reviewing task briefs.')`;
    await tx`INSERT INTO sessions(id,title,task_id,project_id,owner_user_id,class,agent_name,device_id,external_key)
      VALUES (${reader},'Home session',${home},${project},'reviewer','trusted','codex',${deviceId},${externalKey}),
        (${source},'Direct session',${known},NULL,'reviewer','trusted',NULL,NULL,NULL),
        (${standalone},'Project session',NULL,${project},'reviewer','trusted',NULL,NULL,NULL)`;
    await tx`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at) VALUES
      (gen_random_uuid()::text,${standalone},1,'tool','Private tool metadata',now()),
      (gen_random_uuid()::text,${standalone},2,'assistant',repeat('🌱',32768)||'Shared project turn',now())`;
    await tx`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT gen_random_uuid()::text,${source},n,
        CASE n WHEN 1 THEN 'system' WHEN 2 THEN 'tool' WHEN 23 THEN 'correction' ELSE 'user' END,
        CASE WHEN n<3 THEN 'Private tool metadata' ELSE 'Direct message '||n||' '||repeat('x',2100) END,now()
      FROM generate_series(1,23) AS series(n)`;
    await tx`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at,client_type)
      VALUES (${instanceId},'reviewer',${deviceId},'Isolated plugin',${hash(token)},
        '{"schema_version":1,"sync_enabled":true,"poll_seconds":30}',now()+interval '15 minutes','plugin')`;
    await tx`INSERT INTO connection_sessions(instance_id,session_id,purpose,local_key)
      VALUES (${instanceId},${reader},'upload',${externalKey})`;
    await tx`INSERT INTO session_writer_locks(session_id,run_id,owner_key,expires_at)
      VALUES (${reader},${runId},${'plugin:'+instanceId},now()+interval '15 minutes')`;
  });
}

async function writeState() {
  await mkdir(stateDir+'/lifecycle',{recursive:true,mode:0o700});
  const write = (name,data) => writeFile(stateDir+'/'+name,JSON.stringify(data),{mode:0o600});
  await write('instance.json',{baseUrl:host,token,stateDir});
  await write('settings.json',settings);
  await write('lifecycle/'+native+'.json',{baseUrl:host,instanceId,remoteId:reader,taskId:home,runId,externalKey,status:'active'});
}

async function bridge(action,fields) {
  const response = await accountRequest(api('task-bridges'), reviewer, 'POST',
    { id: requestId, action, ...fields }, 10000);
  assert.equal(response.status,200);
  return (await response.json()).bridge;
}

async function usage() {
  const response = await privateRead(api('stats/context-usage?retrieval_page=1&session_id=' + reader), reviewer.session, 200, 10000);
  const text = await response.text();
  assert.doesNotMatch(text,/Private|Direct message|Home session|pcpc_|pcpi_/);
  assert.ok(!text.includes(source) && !text.includes(known));
  return JSON.parse(text);
}

function packagedCommand(id,command,args,denied=false) {
  const child = spawnSync(process.execPath,['adapters/codex/bin/pcp-'+command+'.mjs',id,...args],{
    timeout:20000,encoding:'utf8',stdio:['ignore','pipe','pipe'],
    env:{HOME:'/tmp',PATH:process.env.PATH,PCP_INSTANCE_CONFIG:configFile,CODEX_THREAD_ID:id},
  });
  assert.equal(child.status,denied ? 1 : 0);
  if (denied) {
    assert.equal(child.stdout,'');
    assert.match(child.stderr,/Unable to read this source/);
    return;
  }
  assert.doesNotMatch(child.stdout,/Private tool metadata|pcpc_|pcpi_/);
  return command==='title' ? child.stdout : JSON.parse(child.stdout);
}

const cli=(args,denied)=>packagedCommand(native,'context',args,denied);

// Exercise the packaged hook and title CLI without a pre-existing child
// lifecycle file. The watcher belongs to the host and is not started here.
async function verifyDelegatedStart(sql) {
  const {promptContext}=await import(pathToFileURL(resolve('adapters/codex/hooks/instance-hook.mjs')));
  const start={session_id:delegated,source:'subagent',hook_event_name:'SessionStart'};
  const prompt={...start,hook_event_name:'UserPromptSubmit',parent_thread_id:native};
  const hook=async (payload,config=settings)=>(await promptContext(cfg,config,payload)).hookSpecificOutput.additionalContext;
  const context=(...args)=>packagedCommand(delegated,'context',args);
  const lookup=()=>sql`SELECT s.id,s.task_id,t.parent_id,s.project_id,e.parent_id AS parent_session_id
    FROM sessions s JOIN tasks t ON s.task_id=t.id LEFT JOIN session_spawns e ON e.child_id=s.id
    WHERE s.external_key=${delegatedKey} AND s.owner_user_id='reviewer'`;
  phase='withhold stale rules until the native child has a parent and title';
  const waiting=await hook(start);
  assert.match(waiting,/verified parent/);
  assert.match(waiting,/Discard earlier PCP Rules/);
  assert.match(await hook(prompt),/pcp-title\.mjs/);
  assert.equal((await lookup()).length,0);
  phase='register the packaged child and load its own remote conditions';
  const title=packagedCommand(delegated,'title',['Review a delegated task']);
  const rows=await lookup();
  assert.equal(rows.length,1);
  const registered=rows[0];
  assert.equal(registered.parent_id,home);
  assert.equal(registered.parent_session_id,reader);
  assert.equal(registered.project_id,project);
  assert.notEqual(registered.task_id,home);
  assert.notEqual(registered.id,reader);
  assert.ok(title.includes(registered.task_id) && title.includes(registered.id));
  const first=context('--level','L1');
  assertFields(first,{level:'L1',home_session_id:registered.id,task_id:registered.task_id});
  assert.deepEqual(first.rules.candidates.map(c=>c.scope),['global','project']);
  assert.equal(first.rules.text,'');
  for (const c of first.rules.candidates) {
    assert.ok(title.includes(c.condition));
    assertFields(c,{decision:'pending',checked:false});
  }
  phase='retrieve selected child actions and withdraw them when delivery stops';
  const [account,projectRule]=first.rules.candidates;
  const {key}=account;
  assertFields(context('--rule',key,'apply','This child is reading its own session.'),{key,checked:true,applies:true});
  assertFields(context('--rule',projectRule.key,'skip','The child is checking identity, not reviewing task briefs.'),
    {key:projectRule.key,checked:true,applies:false});
  const selected=await hook(prompt);
  assert.ok(selected.includes(globalRule) && !selected.includes(rule));
  const result=context('--level','L1');
  assert.equal(result.rules.text,globalRule);
  const receipt=result.retrieval_id;
  assertFields(context('--report-rule',receipt,key,'not_applied','The active child differs from the parent session in this action.'),
    {receipt,key,applied:false,task_id:registered.task_id});
  const disabled=await hook(prompt,{...settings,config:{sync_enabled:false}});
  assert.match(disabled,/Discard earlier PCP Rules/);
  assert.ok(!disabled.includes(globalRule));
  assert.ok((await hook(prompt)).includes(globalRule));
  assert.deepEqual([...(await lookup())],[registered]);
  console.log('Verified packaged child registration, scoped conditions, selected action, receipt, withdrawal and recovery.');
}

async function verify(sql) {
  const {refreshContext,hookContext} = await import(pathToFileURL(resolve('adapters/codex/lib/context.mjs')));
  const headers = [];
  const replies = [];
  let grants=0;
  async function request(url,options) {
    if(url===api('plugin/context-grants')) grants++;
    assert.equal(new URL(url).origin,host);
    if (url===api('agent/context')) {
      const h = new Headers(options.headers);
      headers.push(['x-pcp-context-level','x-pcp-l1-revision','x-pcp-rules-revision'].map(key=>h.get(key)));
      const response=await fetch(url,options);
      const length=(await response.clone().arrayBuffer()).byteLength;
      replies.push({prefer:h.get('prefer'),status:response.status,length});
      return response;
    }
    return fetch(url,options);
  }
  phase = 'approved one-way L2 shortcut';
  assert.equal((await bridge('request',{reader_task_id:home,source_task_id:linked})).state,'pending');
  assert.equal((await bridge('approve',{revision:1})).state,'approved');

  phase = 'automatic L1 home-only delivery and published Rules';
  const first = await refreshContext(cfg,native,request);
  assertFields(first, { level: 'L1', unchanged: false, rules_unchanged: false }, 'first');
  assert.equal(first.rules?.status,'ready');
  assert.equal(first.rules.text,'');
  const [account,candidate]=first.rules.candidates;
  assert.deepEqual(first.rules.candidates.map(c=>c.scope),['global','project']);
  assertFields(account, { decision:'pending', checked:false, condition:'When reading a session.' });
  assertFields(candidate, { decision:'pending', checked:false, condition:'When reviewing task briefs.' });
  assert.deepEqual(first.briefs.map(x=>x.task_id),[home]);
  assert.deepEqual(first.sources.map(x=>x.id),[reader]);
  assert.deepEqual(first.siblings,[]);
  const message = hookContext('SessionStart',native,first).hookSpecificOutput.additionalContext;
  assert.ok(message.includes(account.condition) && message.includes(candidate.condition) && message.includes('Home task description'));
  assert.ok(message.includes('--rule KEY apply|skip "observed fact"'));
  assert.ok(!message.includes(globalRule) && !message.includes(rule));
  assert.doesNotMatch(message,/Private|Direct message|Direct task description/);
  assert.deepEqual(headers,[['L1',null,null]]);

  phase = 'same run, unchanged revisions and zero repeated injection';
  const before = await usage();
  assertFields(before, { requests: 1, bytes: bytes(first) }, 'before');
  const last_history_at = before.l1.last_history_at;
  assert.ok(Number.isFinite(Date.parse(last_history_at)));
  assert.deepEqual(before.l1,{requests:1,bytes:bytes(first),history:1,last_history_at,rules_only:0,unchanged:0,
    full_bytes:bytes(first),history_saved_bytes:0,rules_saved_bytes:0});
  const next = await refreshContext(cfg,native,request);
  assert.equal(grants,1);
  assert.deepEqual(headers[1],['L1',first.revision,first.rules_revision]);
  assertFields(next, { unchanged: true, rules_unchanged: true, rules: undefined }, 'next');
  for (const key of ['briefs','history','siblings','sources']) assert.deepEqual(next[key],[]);
  assert.equal(hookContext('UserPromptSubmit',native,next),undefined);
  assert.deepEqual(replies,[{prefer:null,status:200,length:bytes(first)},
    {prefer:'return=minimal',status:204,length:0}]);
  console.log('Measured synthetic L1 response bodies in UTF-8 bytes. First '+replies[0].length+
    ', unchanged '+replies[1].length+', avoided '+(replies[0].length-replies[1].length)+
    '. Verified bound 204 receipt. No repeated prompt injection. Headers excluded.');
  const checked = await usage();
  const withRules = {...next,rules:first.rules,rules_unchanged:false};
  assertFields(checked, { requests: 2, content_reads: 0, bytes: bytes(first) }, 'checked');
  assert.deepEqual(checked.l1,{requests:2,bytes:checked.bytes,history:1,last_history_at,rules_only:0,unchanged:1,
    full_bytes:2*bytes(first),history_saved_bytes:bytes(first)-bytes(withRules)+bytes(next),
    rules_saved_bytes:bytes(withRules)-bytes(next)});

  phase = 'explicit L1 lookup and compact L2 and L3 discovery';
  const explicit = cli(['--level','L1']);
  assert.equal(explicit.level,'L1');
  assert.deepEqual(explicit.briefs.map(x=>x.task_id),[home]);
  const near = cli(['--level','L2']), tree = cli(['--level','L3']);
  for (const [result,level] of [[near,'L2'],[tree,'L3']]) {
    assertFields(result, { level, task_id: home, home_session_id: reader, next_offset: null }, level);
    for (const task of result.tasks) assert.deepEqual(Object.keys(task).sort(),['id','relation','session_count','title']);
    assert.doesNotMatch(JSON.stringify(result),/description|Direct message|Direct session|Private/);
  }
  assert.equal(explicit.project_sessions,undefined);
  assert.equal(near.project_sessions,undefined);
  assert.deepEqual(tree.project_sessions,[{id:standalone,title:'Project session',
    history_url:'/api/v1/agent/context/sources/'+standalone+'/messages'}]);
  const relations = data => Object.fromEntries(data.tasks.map(t=>[t.id,t.relation]));
  assert.deepEqual(relations(near),{[parent]:'parent',[sibling]:'sibling',[linked]:'bridge'});
  assert.deepEqual(relations(tree),{[parent]:'tree',[sibling]:'tree',[child]:'tree',[projectPeer]:'project'});
  assert.deepEqual(cli(['--level','L2','--offset','1']).tasks,near.tasks.slice(1));

  phase = 'explicit eligible task outside all discovery lists';
  const detail = cli(['--task',known,'--offset','0']);
  assertFields(detail, { task_id: known, home_task_id: home });
  assert.equal(detail.task.description,'Direct task description');
  assert.deepEqual(detail.sessions.map(s=>s.id),[source]);
  assert.deepEqual(detail.sessions[0].recent.map(turn=>turn.ordinal),[22,23]);
  assert.equal(detail.sessions[0].recent_truncated,true);
  assert.ok(detail.sessions[0].recent.every(turn=>turn.truncated && turn.content.length===768));
  assert.ok(detail.sessions[0].history_url.endsWith('?task_id='+known));
  assert.ok(!JSON.stringify(detail).includes(globalRule) && !JSON.stringify(detail).includes(rule));

  phase = 'task and source must match, then paged direct conversation';
  cli([source,'--task',sibling],true);
  const page = cli([source,'--task',known]);
  assertFields(page.source, { relation: 'direct', session_id: source, task_id: known });
  assert.equal(page.messages.length,20);
  assert.equal(page.messages[0].ordinal,3);
  assert.equal(page.next_after,22);
  const tail = cli([source,String(page.next_after),page.snapshot,'--task',known]);
  assertFields(tail, { snapshot: page.snapshot, next_after: null });
  assert.deepEqual(tail.messages.map(m=>m.role),['correction']);

  phase = 'PCP core usage evidence for packaged reads';
  const measured = await usage();
  assert.equal(measured.status,'warning');
  assert.ok(!measured.reasons.includes('breadth'));
  assert.ok(measured.reasons.includes('share'));
  assert.ok(measured.other_task_bytes>32768 && measured.other_session_bytes>32768);
  assert.equal(measured.other_tasks,6);
  assert.deepEqual(Object.fromEntries(measured.by_level.map(row=>[row.level,row.requests])),{L1:3,L2:2,L3:1,direct:3});
  assert.equal(measured.by_kind.find(row=>row.kind==='history').requests,2);
  assert.equal(measured.requests,9);
  assertFields(measured.l1, { history: 2, unchanged: 1 });
  assert.equal(measured.content_reads,3);
  const returnedText = [detail.task.description,...detail.task.revisions.map(row=>row.description),
    ...detail.sessions.flatMap(s=>s.recent.map(m=>m.content)),
    ...page.messages.map(m=>m.content),...tail.messages.map(m=>m.content)];
  assert.equal(measured.content_bytes,returnedText.filter(Boolean).reduce((n,value)=>n+Buffer.byteLength(value,'utf8'),0));
  assert.equal(measured.external_content_bytes,measured.content_bytes);

  phase = 'empty transcript page records response bytes only';
  const empty = cli([source,'23',page.snapshot,'--task',known]);
  assert.deepEqual(empty.messages,[]);
  const after = await usage();
  assert.equal(after.requests,measured.requests+1);
  // The CLI exposes the header as a local field. It is absent from the
  // response body whose uncompressed size appears in the Stats report.
  const {retrieval_id,...emptyResponse}=empty;
  assert.match(retrieval_id,/^[a-f0-9-]{36}$/);
  assert.equal(after.bytes,measured.bytes+bytes(emptyResponse));
  assertFields(after.retrieval, { received: measured.retrieval.received + 1, useful: 0 });
  assert.equal(cli(['--feedback',detail.retrieval_id,'useful']).ok,true);
  const rated=await usage();
  assert.equal(rated.requests,after.requests);
  assert.equal(rated.retrieval.useful,1);
  assert.ok(!JSON.stringify(rated).includes(detail.retrieval_id));
  for (const key of ['content_reads','content_bytes','external_content_bytes','reasons']) assert.deepEqual(after[key],measured[key]);

  phase = 'standalone version history and one selected description';
  const versions=cli(['--task',known,'--versions']);
  const edit=versions.revisions[0];
  assert.equal(edit.description,detail.task.description);
  assert.equal(versions.sessions,undefined);
  for (const rev of [edit.id,'current']) {
    const selected=cli(['--task',known,'--revision',rev,'--offset','0']);
    assert.equal(selected.revision.description,detail.task.description);
    assertFields(selected, { sessions: undefined, next_offset: null });
  }
  const latest=await usage();
  assert.equal(latest.requests,after.requests+3);
  assert.equal(latest.l1.requests,after.l1.requests);
  phase = 'optional project session lookup and drift measurement';
  cli([standalone,'--task',home],true);
  const projectPage=cli([standalone]);
  assertFields(projectPage.source, { relation: 'project', task_id: null });
  assert.equal(projectPage.messages.length,1);
  const preview=projectPage.messages[0];
  assertFields(preview, { content: '🌱'.repeat(32768), truncated: true });
  assert.ok(bytes(projectPage)<=256*1024);
  phase = 'keep the frozen cursor through a prompt refresh';
  const stillCurrent=await refreshContext(cfg,native,request);
  assertFields(stillCurrent, { unchanged: true, rules_unchanged: true }, 'stillCurrent');
  assert.deepEqual(replies.at(-1),{prefer:'return=minimal',status:204,length:0});
  assert.equal(hookContext('UserPromptSubmit',native,stillCurrent),undefined);
  assert.equal(grants,1);
  const part=cli([standalone,'--snapshot',projectPage.snapshot,'--ordinal',String(preview.ordinal),'--offset','32768']);
  assert.equal(part.message.content,'Shared project turn');
  assertFields(part, { next_offset: null, messages: undefined, snapshot: projectPage.snapshot });
  console.log('Verified a frozen, Unicode-safe long turn using only the requested remainder.');
  const bySession=await usage();
  assertFields(bySession, { requests: latest.requests + 3, other_tasks: latest.other_tasks, other_sessions: 2 });
  assert.equal(bySession.external_content_bytes,latest.external_content_bytes+Buffer.byteLength(preview.content+part.message.content));
  assert.equal(bySession.l1.requests,latest.l1.requests+1);
  console.log('Verified three authorized L1 reads with one grant and a stable transcript cursor.');
  console.log('Verified project-only sessions on demand and measured external text without a task.');
  console.log('Verified task version and description reads without a session list or L1 preflight.');
  phase='global and project condition checks from the registered writer';
  const checks=[
    {key:account.key,observation:'The L1 response identifies a home session.',outcome:'The session ID matches the active writer.'},
    {key:candidate.key,observation:'The L1 response contains a task brief.',outcome:'The only brief belongs to the current task.'},
  ];
  for (const {key,observation} of checks) {
    assertFields(cli(['--rule',key,'apply',observation]),{key,task_id:home,applies:true,checked:true});
  }
  const accepted=await refreshContext(cfg,native,request);
  assertFields(accepted, { unchanged: true, rules_unchanged: false }, 'accepted');
  assert.equal(accepted.rules.text,globalRule+'\n\n'+rule);
  const refreshed=hookContext('UserPromptSubmit',native,accepted).hookSpecificOutput.additionalContext;
  assert.ok(refreshed.includes(globalRule) && refreshed.includes(rule) && !refreshed.includes('Home task description'));

  phase='verified actions reported against the exact L1 receipt';
  const selected=cli(['--level','L1']);
  assert.deepEqual(selected.rules,accepted.rules);
  assert.deepEqual(selected.rules.candidates.map(c=>c.key),checks.map(c=>c.key));
  assert.deepEqual(selected.rules.candidates.map(c=>{
    assertFields(c,{checked:true,decision:'apply'});
    return selected.rules.text.slice(...c.actionRange);
  }),[globalRule,rule]);
  const receipt=selected.retrieval_id;
  assert.match(receipt,/^[a-f0-9-]{36}$/);
  assert.ok(selected.rule_guidance.includes('--report-rule '+receipt));
  assert.equal(selected.home_session_id,reader);
  assert.deepEqual(selected.briefs.map(b=>b.task_id),[home]);
  for (const {key,outcome} of checks) {
    assertFields(cli(['--report-rule',receipt,key,'applied',outcome]),{key,task_id:home,receipt,applied:true});
  }
  const reports=await sql`SELECT a.rule_key AS key,c.evidence AS observation,a.evidence AS outcome
    FROM context_retrievals r JOIN rule_application_reports a ON a.event_id=r.event_id
    JOIN rule_condition_checks c ON c.owner_id=r.owner_id AND c.task_id=r.task_id AND c.session_id=r.session_id
      AND c.scope_hash=a.rule_key
    WHERE r.owner_id='reviewer' AND r.session_id=${reader} AND r.task_id=${home} AND r.run_id=${runId}
      AND r.receipt=${receipt} AND r.rules_included AND r.received_at IS NOT NULL AND a.applied`;
  assert.equal(reports.length,checks.length);
  for (const check of checks) assert.deepEqual(reports.find(row=>row.key===check.key),check);
  console.log('Verified global and project conditions, selected Markdown actions and evidence for both reports.');
}

async function cleanup(sql) {
  await sql.begin(async tx => {
    await tx`DELETE FROM events WHERE session_id IN (${reader},${source},${standalone}) OR
      (action LIKE 'context.bridge_%' AND details_json->>'bridge_id'=${requestId})`;
    await tx`DELETE FROM task_bridges WHERE owner_id='reviewer' AND id=${requestId}`;
    await tx`DELETE FROM task_context_grants WHERE instance_id=${instanceId}`;
    await tx`DELETE FROM events WHERE session_id IN (SELECT id FROM sessions WHERE external_key=${delegatedKey} AND owner_user_id='reviewer')`;
    await tx`DELETE FROM sessions WHERE external_key=${delegatedKey} AND owner_user_id='reviewer'`;
    await tx`DELETE FROM tasks WHERE external_key=${delegatedKey} AND owner_user_id='reviewer'`;
    await tx`DELETE FROM plugin_instances WHERE id=${instanceId} AND owner_user_id='reviewer'`;
    await tx`DELETE FROM messages WHERE session_id IN (${source},${standalone})`;
    await tx`DELETE FROM sessions WHERE id IN (${reader},${source},${standalone}) AND owner_user_id='reviewer'`;
    await tx`DELETE FROM projects WHERE id=${project} AND owner_user_id='reviewer'`;
    await tx`DELETE FROM rule_nodes WHERE id=${globalNode} AND owner_id='reviewer' AND project_id IS NULL`;
    await tx`DELETE FROM rule_bodies WHERE owner_id='reviewer' AND digest IN (${hash(globalRule)},${hash(rule)})`;
    await tx`DELETE FROM tasks WHERE id IN (${parent},${linked},${projectPeer},${known}) AND owner_user_id='reviewer'`;
  });
}

async function main() {
  assert.ok(reviewer.session && reviewer.csrf);
  const { sql } = await fixtureDatabase({ healthTimeout: 7000 });
  let seeded=false;
  try {
    phase='isolated writer and context fixtures';
    await seed(sql);
    seeded=true;
    await writeState();
    await verify(sql);
    await verifyDelegatedStart(sql);
    console.log('Verified packaged Codex L1 receipts, suppression, L2 and L3 discovery, direct paged reads and drift evidence.');
  } finally {
    try { if (seeded) await cleanup(sql); }
    finally { await sql.end({timeout:3}); }
  }
}

main().catch(error => failCheck('Packaged context verification', phase, error.name));
