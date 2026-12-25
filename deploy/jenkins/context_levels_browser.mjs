import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';

// Run from the verified release archive in the job-private Chromium container.
// The existing synthetic reviewer is the only account with Rules delivery on.
const host = 'http://127.0.0.1:3000';
const {PCP_TEST_DATABASE_URL:database, PCP_UI_BASE, GIT_COMMIT, PCP_UI_SESSION, PCP_UI_CSRF} = process.env;
const api = part => host+'/api/v1/'+part;
const hash = value => createHash('sha256').update(value).digest('hex');
const bytes = value => Buffer.byteLength(JSON.stringify(value),'utf8');
const tag = randomUUID(), native = randomUUID(), runId = randomUUID(), requestId = randomUUID();
const id = label => 'tsk_levels_'+tag+'_'+label;
const [parent,home,sibling,child,linked,projectPeer,known] =
  ['parent','home','sibling','child','linked','project','known'].map(id);
const project = 'levels-'+tag, repository = 'git:example.test/owner/'+project;
const rule = 'Use the synthetic project convention '+tag+'.';
const [reader,source,standalone] = [randomUUID(),randomUUID(),randomUUID()].map(i=>'ses_'+i);
const deviceId = 'ci-levels-'+tag.slice(0,8), instanceId = 'levels-'+tag, externalKey = deviceId+':codex:'+native;
const token = 'pcpi_'+randomBytes(32).toString('hex');
const stateDir = '/tmp/context-levels-'+tag;
const configFile = stateDir+'/instance.json';
const cfg = {baseUrl:host,token,stateDir,configFile,deviceId,instanceId};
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
      VALUES (${node},'reviewer',${project},${repository},'addition')`;
    await tx`INSERT INTO rule_bodies(owner_id,digest,body) VALUES ('reviewer',${hash(rule)},${rule})`;
    await tx`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,paths,rationale,applicability)
      VALUES ('reviewer',${node},1,'Context levels','published',${hash(rule)},'[]','Isolated CI rule','When the task uses project conventions.')`;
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
  await write('settings.json',{instance_id:instanceId,device_id:deviceId,config:{sync_enabled:true}});
  await write('lifecycle/'+native+'.json',{baseUrl:host,instanceId,remoteId:reader,taskId:home,runId,externalKey,status:'active'});
}

async function bridge(action,fields) {
  const response = await fetch(api('task-bridges'),{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{cookie:'__Host-pcp_session='+PCP_UI_SESSION,'x-pcp-csrf':PCP_UI_CSRF,'content-type':'application/json'},
    body:JSON.stringify({id:requestId,action,...fields})});
  assert.equal(response.status,200);
  return (await response.json()).bridge;
}

async function usage() {
  const response = await fetch(api('stats/context-usage?retrieval_page=1&session_id='+reader),{redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{cookie:'__Host-pcp_session='+PCP_UI_SESSION}});
  assert.equal(response.status,200);
  const text = await response.text();
  assert.doesNotMatch(text,/Private|Direct message|Home session|pcpc_|pcpi_/);
  assert.ok(!text.includes(source) && !text.includes(known));
  return JSON.parse(text);
}

function cli(args,denied=false) {
  const child = spawnSync(process.execPath,['adapters/codex/bin/pcp-context.mjs',native,...args],{
    timeout:20000,encoding:'utf8',stdio:['ignore','pipe','pipe'],
    env:{HOME:'/tmp',PATH:process.env.PATH,PCP_INSTANCE_CONFIG:configFile,CODEX_THREAD_ID:native},
  });
  assert.equal(child.status,denied ? 1 : 0);
  if (denied) {
    assert.equal(child.stdout,'');
    assert.match(child.stderr,/Unable to read this source/);
    return;
  }
  assert.doesNotMatch(child.stdout,/Private tool metadata|pcpc_|pcpi_/);
  return JSON.parse(child.stdout);
}

async function verify() {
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
  assert.equal(first.level,'L1');
  assert.equal(first.unchanged,false);
  assert.equal(first.rules_unchanged,false);
  assert.equal(first.rules?.status,'ready');
  assert.equal(first.rules.text,'');
  const [candidate]=first.rules.candidates;
  assert.equal(candidate.decision,'pending');
  assert.equal(candidate.condition,'When the task uses project conventions.');
  assert.deepEqual(first.briefs.map(x=>x.task_id),[home]);
  assert.deepEqual(first.sources.map(x=>x.id),[reader]);
  assert.deepEqual(first.siblings,[]);
  const message = hookContext('SessionStart',native,first).hookSpecificOutput.additionalContext;
  assert.ok(message.includes(candidate.condition) && message.includes('Home task description'));
  assert.ok(!message.includes(rule));
  assert.doesNotMatch(message,/Private|Direct message|Direct task description/);
  assert.deepEqual(headers,[['L1',null,null]]);

  phase = 'same run, unchanged revisions and zero repeated injection';
  const before = await usage();
  assert.equal(before.requests,1);
  assert.equal(before.bytes,bytes(first));
  const last_history_at = before.l1.last_history_at;
  assert.ok(Number.isFinite(Date.parse(last_history_at)));
  assert.deepEqual(before.l1,{requests:1,bytes:bytes(first),history:1,last_history_at,rules_only:0,unchanged:0,
    full_bytes:bytes(first),history_saved_bytes:0,rules_saved_bytes:0});
  const next = await refreshContext(cfg,native,request);
  assert.equal(grants,1);
  assert.deepEqual(headers[1],['L1',first.revision,first.rules_revision]);
  assert.equal(next.unchanged,true);
  assert.equal(next.rules_unchanged,true);
  assert.equal(next.rules,undefined);
  for (const key of ['briefs','history','siblings','sources']) assert.deepEqual(next[key],[]);
  assert.equal(hookContext('UserPromptSubmit',native,next),undefined);
  assert.deepEqual(replies,[{prefer:null,status:200,length:bytes(first)},
    {prefer:'return=minimal',status:204,length:0}]);
  console.log('Measured synthetic L1 response bodies in UTF-8 bytes. First '+replies[0].length+
    ', unchanged '+replies[1].length+', avoided '+(replies[0].length-replies[1].length)+
    '. Verified bound 204 receipt. No repeated prompt injection. Headers excluded.');
  const checked = await usage();
  const withRules = {...next,rules:first.rules,rules_unchanged:false};
  assert.equal(checked.requests,2);
  assert.equal(checked.content_reads,0);
  assert.equal(checked.bytes,bytes(first));
  assert.deepEqual(checked.l1,{requests:2,bytes:checked.bytes,history:1,last_history_at,rules_only:0,unchanged:1,
    full_bytes:2*bytes(first),history_saved_bytes:bytes(first)-bytes(withRules)+bytes(next),
    rules_saved_bytes:bytes(withRules)-bytes(next)});

  phase = 'explicit L1 lookup and compact L2 and L3 discovery';
  const explicit = cli(['--level','L1']);
  assert.equal(explicit.level,'L1');
  assert.deepEqual(explicit.briefs.map(x=>x.task_id),[home]);
  const near = cli(['--level','L2']), tree = cli(['--level','L3']);
  for (const [result,level] of [[near,'L2'],[tree,'L3']]) {
    assert.equal(result.level,level);
    assert.equal(result.task_id,home);
    assert.equal(result.home_session_id,reader);
    assert.equal(result.next_offset,null);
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
  assert.equal(detail.task_id,known);
  assert.equal(detail.home_task_id,home);
  assert.equal(detail.task.description,'Direct task description');
  assert.deepEqual(detail.sessions.map(s=>s.id),[source]);
  assert.deepEqual(detail.sessions[0].recent.map(turn=>turn.ordinal),[22,23]);
  assert.equal(detail.sessions[0].recent_truncated,true);
  assert.ok(detail.sessions[0].recent.every(turn=>turn.truncated && turn.content.length===768));
  assert.ok(detail.sessions[0].history_url.endsWith('?task_id='+known));
  assert.ok(!JSON.stringify(detail).includes(rule));

  phase = 'task and source must match, then paged direct conversation';
  cli([source,'--task',sibling],true);
  const page = cli([source,'--task',known]);
  assert.equal(page.source.relation,'direct');
  assert.equal(page.source.session_id,source);
  assert.equal(page.source.task_id,known);
  assert.equal(page.messages.length,20);
  assert.equal(page.messages[0].ordinal,3);
  assert.equal(page.next_after,22);
  const tail = cli([source,String(page.next_after),page.snapshot,'--task',known]);
  assert.equal(tail.snapshot,page.snapshot);
  assert.equal(tail.next_after,null);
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
  assert.equal(measured.l1.history,2);
  assert.equal(measured.l1.unchanged,1);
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
  assert.equal(after.retrieval.received,measured.retrieval.received+1);
  assert.equal(after.retrieval.useful,0);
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
    assert.equal(selected.sessions,undefined);
    assert.equal(selected.next_offset,null);
  }
  const latest=await usage();
  assert.equal(latest.requests,after.requests+3);
  assert.equal(latest.l1.requests,after.l1.requests);
  phase = 'optional project session lookup and drift measurement';
  cli([standalone,'--task',home],true);
  const projectPage=cli([standalone]);
  assert.equal(projectPage.source.relation,'project');
  assert.equal(projectPage.source.task_id,null);
  assert.equal(projectPage.messages.length,1);
  const preview=projectPage.messages[0];
  assert.equal(preview.content,'🌱'.repeat(32768));
  assert.equal(preview.truncated,true);
  assert.ok(bytes(projectPage)<=256*1024);
  phase = 'keep the frozen cursor through a prompt refresh';
  const stillCurrent=await refreshContext(cfg,native,request);
  assert.equal(stillCurrent.unchanged,true);
  assert.equal(stillCurrent.rules_unchanged,true);
  assert.deepEqual(replies.at(-1),{prefer:'return=minimal',status:204,length:0});
  assert.equal(hookContext('UserPromptSubmit',native,stillCurrent),undefined);
  assert.equal(grants,1);
  const part=cli([standalone,'--snapshot',projectPage.snapshot,'--ordinal',String(preview.ordinal),'--offset','32768']);
  assert.equal(part.message.content,'Shared project turn');
  assert.equal(part.next_offset,null);
  assert.equal(part.messages,undefined);
  assert.equal(part.snapshot,projectPage.snapshot);
  console.log('Verified a frozen, Unicode-safe long turn using only the requested remainder.');
  const bySession=await usage();
  assert.equal(bySession.requests,latest.requests+3);
  assert.equal(bySession.other_tasks,latest.other_tasks);
  assert.equal(bySession.other_sessions,2);
  assert.equal(bySession.external_content_bytes,latest.external_content_bytes+Buffer.byteLength(preview.content+part.message.content));
  assert.equal(bySession.l1.requests,latest.l1.requests+1);
  console.log('Verified three authorized L1 reads with one grant and a stable transcript cursor.');
  console.log('Verified project-only sessions on demand and measured external text without a task.');
  console.log('Verified task version and description reads without a session list or L1 preflight.');
  phase='task rule decision from the registered writer';
  assert.equal(cli(['--rule',candidate.key,'apply']).applies,true);
  const accepted=await refreshContext(cfg,native,request);
  assert.equal(accepted.unchanged,true);
  assert.equal(accepted.rules_unchanged,false);
  assert.equal(accepted.rules.candidates[0].decision,'apply');
  assert.equal(accepted.rules.text,rule);
  assert.ok(hookContext('UserPromptSubmit',native,accepted).hookSpecificOutput.additionalContext.includes(rule));
  console.log('Verified condition-only delivery, a task decision and a Rules-only refresh.');
}

async function cleanup(sql) {
  await sql.begin(async tx => {
    await tx`DELETE FROM events WHERE session_id IN (${reader},${source},${standalone}) OR
      (action LIKE 'context.bridge_%' AND details_json->>'bridge_id'=${requestId})`;
    await tx`DELETE FROM task_bridges WHERE owner_id='reviewer' AND id=${requestId}`;
    await tx`DELETE FROM task_context_grants WHERE session_id=${reader} AND instance_id=${instanceId}`;
    await tx`DELETE FROM plugin_instances WHERE id=${instanceId} AND owner_user_id='reviewer'`;
    await tx`DELETE FROM messages WHERE session_id IN (${source},${standalone})`;
    await tx`DELETE FROM sessions WHERE id IN (${reader},${source},${standalone}) AND owner_user_id='reviewer'`;
    await tx`DELETE FROM projects WHERE id=${project} AND owner_user_id='reviewer'`;
    await tx`DELETE FROM rule_bodies WHERE owner_id='reviewer' AND digest=${hash(rule)}`;
    await tx`DELETE FROM tasks WHERE id IN (${parent},${linked},${projectPeer},${known}) AND owner_user_id='reviewer'`;
  });
}

async function main() {
  assert.match(database ?? '',/^postgresql:\/\/postgres:[0-9a-f]{64}@pcp-approval-\d+-\d+-db:5432\/pcp_test$/);
  assert.ok(PCP_UI_SESSION && PCP_UI_CSRF && GIT_COMMIT && PCP_UI_BASE===host);
  const health = await (await fetch(api('health'),{redirect:'error',signal:AbortSignal.timeout(7000)})).json();
  assert.equal(health.build.target,'jenkins-ci');
  assert.equal(health.build.commit,GIT_COMMIT);
  const sql = postgres(database,{max:1,connect_timeout:5,onnotice() {}});
  let seeded=false;
  try {
    phase='isolated writer and context fixtures';
    await seed(sql);
    seeded=true;
    await writeState();
    await verify();
    console.log('Verified packaged Codex L1 receipts, suppression, L2 and L3 discovery, direct paged reads and drift evidence.');
  } finally {
    try { if (seeded) await cleanup(sql); }
    finally { await sql.end({timeout:3}); }
  }
}

main().catch(error=>{
  console.error('Packaged context verification failed during '+phase+' ('+error.name+').');
  process.exitCode=1;
});
