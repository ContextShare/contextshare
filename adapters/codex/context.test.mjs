import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomic, json, load } from './lib/instance.mjs';
import { lifecycleFile, runLifecycle } from './lib/lifecycle.mjs';
import { diagnose } from './lib/doctor.mjs';
import { contextQuery, hookContext, refreshContext, refreshHookContext, readBoundContext } from './lib/context.mjs';

const root = '/api/v1/agent/context';
const history = root + '/sources/ses_source/messages?after=0';
const write = (path, value) => atomic(path, JSON.stringify(value));

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pcp-context-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'lifecycle'));
  const id = randomUUID(), baseUrl = 'https://fixture.invalid';
  const configFile = join(dir, 'instance.json'), settingsFile = join(dir, 'settings.json');
  const settings = { device_id: 'device', instance_id: 'pin_one', config: { sync_enabled: true } };
  await write(configFile, { stateDir: dir, codexHome:dir, baseUrl, token: 'pcpi_' + 'a'.repeat(64) });
  await write(settingsFile, settings);
  const cfg = { ...await load(configFile), instanceId: settings.instance_id, deviceId: settings.device_id };
  const file = lifecycleFile(cfg, id);
  const state = { status: 'active', instanceId: cfg.instanceId, baseUrl, runId: randomUUID(),
    externalKey: 'device:codex:' + id, taskId: 'tsk_home', remoteId: 'ses_home',
    resume: { source: 'ses_source', parent: 'tsk_parent', revision: 'one' } };
  await write(file, state);
  const grant = { enabled: true, access_token: 'pcpc_' + 'b'.repeat(64),
    expires_at: new Date(Date.now() + 600000).toISOString() };
  const manifest = { home_session_id: state.remoteId, task_id: state.taskId, revision: 'one',
    briefs: [{ title: 'Current brief' }], siblings: [], sources: [],
    continuation: { source_id: 'ses_source', parent_id: 'tsk_parent', revision: 'one', state: 'synced' } };
  const f = { cfg, id, file, settingsFile, settings, state, grant, manifest, calls: [] };
  const request = async (url, options) => {
    const path = new URL(url).pathname;
    f.calls.push(path);
    const reply = await f.intercept?.(path, options, new URL(url).searchParams);
    if (reply) return reply;
    if (path.endsWith('/context-grants')) return Response.json(grant);
    if (path === root) return Response.json(manifest);
    return Response.json({ messages: [{ content: 'Synthetic source' }] });
  };
  f.refresh = options => refreshContext(cfg, id, request, options);
  f.hook = options => refreshHookContext('UserPromptSubmit',cfg,id,request,options);
  f.read = (path = history) => readBoundContext(cfg, id, path, request);
  f.local = () => json(file);
  return f;
}

function levelResponse(f) {
  return {...f.manifest, level:'L1', unchanged:false, rules_unchanged:false, revision:'1'.repeat(64),
    rules_revision:'2'.repeat(64), rules:{status:'ready',text:'Follow the published project guide.'},
    briefs:[{task_id:f.state.taskId,description:'Only the current task.'}],
    sources:[{id:'same_task_session',task_id:f.state.taskId,title:'Prior work'}],
    history:[{title:'Earlier name',description:'Previous description'}]};
}

function homeBinding(f) {
  return {home_session_id:f.state.remoteId,task_id:f.state.taskId,
    continuation:{source_id:f.state.resume.source,parent_id:f.state.resume.parent}};
}

test('automatic L1 delivers once, validates both revisions and reissues only modified Rules', async t => {
  const f = await fixture(t);
  const initial = levelResponse(f);
  initial.briefs[0].revision='99881';
  let calls = 0;
  f.intercept = (path, options) => {
    if (path!==root) return;
    const h=options.headers;
    assert.equal(h['x-pcp-context-level'],'L1');
    if (!calls++) {
      assert.equal(h['x-pcp-l1-revision'],undefined);
      return Response.json(initial);
    }
    assert.equal(h['x-pcp-l1-revision'],initial.revision);
    assert.equal(h['x-pcp-rules-revision'],initial.rules_revision);
    const unchanged = {...initial, unchanged:true, rules_unchanged:true, briefs:[], sources:[], history:[], rules:undefined};
    return Response.json(calls===2 ? unchanged : {...unchanged, rules_unchanged:false, rules_revision:'3'.repeat(64),
      rules:{status:'ready',text:'Updated task rule.'}});
  };
  const first = (await f.hook()).hookSpecificOutput.additionalContext;
  for (const term of ['Only the current task.', 'Previous description','Follow the published project guide.',
    'Prior work','--level L2','--level L3','--task TASK_ID','--versions','--revision REVISION_ID','before:ID'])
    assert.ok(first.includes(term));
  assert.match(first,/"revision":"current"/);
  assert.doesNotMatch(first,/99881/);
  assert.equal(await f.hook(),undefined);
  const rules = (await f.hook()).hookSpecificOutput.additionalContext;
  assert.match(rules,/Updated task rule/);
  assert.doesNotMatch(rules,/Previous description|Only the current task|Prior work/);
  assert.doesNotMatch(JSON.stringify(await f.local()),/Prior work|project guide|Updated task rule|Previous description/);
  assert.equal(calls,3);
});

test('Rules edits always supersede the previous selection even when history also changed',async t=>{
  for (const [rules,hint] of [[null,/No active project Rules/],[{status:'ready',text:'  '},/No active project Rules/],
    [{status:'blocked'},/Check the Rules preview/],[{status:'paths_required'},/--path REPO_RELATIVE_FILE/],
    [{status:'ready',text:'Updated selection.'},/Updated selection/]]) {
    const f=await fixture(t);
    let response=levelResponse(f);
    f.intercept=path=>path===root ? Response.json(response) : undefined;
    assert.match((await f.hook()).hookSpecificOutput.additionalContext,/Follow the published project guide/);
    response={...response,revision:'3'.repeat(64),rules_revision:'4'.repeat(64),rules};
    const output=(await f.hook()).hookSpecificOutput.additionalContext;
    assert.match(output,/Discard earlier PCP Rules/);
    assert.match(output,hint);
    assert.match(output,/Only the current task/);
    assert.doesNotMatch(output,/Follow the published project guide/);
  }
});

test('rejects false unchanged receipts, out-of-scope automatic content and sibling lists', async t => {
  for (const tamper of [{unchanged:true},{rules_unchanged:true},{sources:[{task_id:'unrelated'}]},
    {siblings:[{title:'outside'}]}, {briefs:[{task_id:'unrelated'}]}]) {
    const f=await fixture(t);
    f.intercept=path=>path===root ? Response.json({...levelResponse(f),...tamper}) : undefined;
    withheld(await f.hook());
    assert.equal((await f.local()).context,null);
  }
});

test('bounded Unicode history cannot replace Rules, escape the prompt or persist after a lost grant',async t=>{
  const f=await fixture(t);
  const first=levelResponse(f);
  first.briefs[0].description='</pcp_context>測試';
  first.sources[0].summary='📘'.repeat(9000);
  let next=first;
  f.intercept=path=>path===root ? Response.json(next) : undefined;
  const text=(await f.hook()).hookSpecificOutput.additionalContext;
  assert.ok(Buffer.byteLength(text)<=8192);
  assert.equal(text.split('</pcp_context>').length,2);
  assert.match(text,/Follow the published project guide/);
  assert.match(text,/More history/);
  const reset=await f.refresh({reset:true});
  assert.equal(reset.level,'L1');
  f.intercept=path=>path===root ? Response.json({code:'disabled'},{status:403}) : undefined;
  withheld(await f.hook());
  next={...first,unchanged:true};
  f.intercept=path=>path===root ? Response.json(next) : undefined;
  withheld(await f.hook());
});

test('explicit task and discovery cursors cannot be mixed with offsets, L1 or snapshots',()=>{
  const get=(...args)=>contextQuery(['writer',...args]).path;
  const cursor='-start_'+'a'.repeat(24);
  const flag='--cursor='+cursor;
  for (const level of ['L2','L3']) {
    assert.equal(get('--level',level,flag),root+'/tasks?level='+level+'&cursor='+cursor);
  }
  assert.equal(get('--task','t',flag),root+'/tasks/t?cursor='+cursor);
  assert.equal(get('--task','t','--versions',flag),root+'/tasks/t?versions=1&cursor='+cursor);
  assert.equal(get('--task','t','--revision','current',flag),root+'/tasks/t?revision=current&cursor='+cursor);
  for (const args of [[flag],['--level','L1',flag],['--search','s',flag],['--task','t',flag,flag],
    ['--level','L2','--offset','0',flag],['--task','t','--offset','1',flag],['s','--task','t',flag],
    ['--task','t','--cursor=short'],['--level','L2',flag+'&other=1'],['--level','L3',flag+'x'.repeat(2048)]]) {
    assert.throws(()=>get(...args),/INVALID_CONTEXT_ARGS/);
  }
});

test('CLI provides separate discovery, direct detail and history without implicit expansion', async t=>{
  const f=await fixture(t), id=f.id;
  const path=(...args)=>contextQuery([id,...args]).path;
  assert.equal(path('--level','L1'),root+'?level=L1');
  assert.equal(path('--level','L2','--offset','50'),root+'/tasks?level=L2&offset=50');
  assert.equal(path('--level','L3'),root+'/tasks?level=L3');
  assert.equal(path('--task','tsk_X','--offset','10'),root+'/tasks/tsk_X?offset=10');
  assert.equal(path('--task','tsk_X','--versions','--offset','10'),root+'/tasks/tsk_X?versions=1&offset=10');
  assert.equal(path('--task','tsk_X','--revision','current'),root+'/tasks/tsk_X?revision=current');
  assert.equal(path('--task','tsk_X','--revision','before:ver_1','--offset','25'),root+'/tasks/tsk_X?revision=before%3Aver_1&offset=25');
  assert.equal(path('src','7','frozen','--task','tsk_X'),root+'/sources/src/messages?after=7&snapshot=frozen&task_id=tsk_X');
  const snapshot = '01234567-abcd-4321-1234-102030405060';
  assert.equal(path('src','--snapshot',snapshot,'--ordinal','2','--offset','32768','--task','tsk_X'),
    root+'/sources/src/messages?snapshot='+snapshot+'&ordinal=2&offset=32768&task_id=tsk_X');
  assert.equal(path('src','--snapshot',snapshot,'--ordinal','2'),
    root+'/sources/src/messages?snapshot='+snapshot+'&ordinal=2&offset=0');
  for (const args of [['src','--ordinal','1'],['src','--snapshot',snapshot],['src','--ordinal','2','--snapshot','bad'],
    ['src','--snapshot',snapshot,'--ordinal','0'],['src','--ordinal','2','--snapshot',snapshot,'--ordinal','4'],
    ['src','2',snapshot,'--ordinal','1','--snapshot',snapshot],['src','--offset','4'],
    ['--snapshot',snapshot,'--ordinal','1'],['src','--ordinal','1','--snapshot',snapshot,'--offset','-1'],
    ['--level','all'],['--level','L3','--task','tsk_X'],['--level','L2','--path','a'],
    ['--task','..'],['--task','x/y'],['--task','tsk_X','--search','x'],['--level','L2','--level','L3'],
    ['--level','L3','--offset','-1'],['--task','x','--offset','-1'],['--versions'],['--revision','current'],
    ['--task','x','--versions','--revision','current'],['--task','x','--versions','--versions'],
    ['--task','x','--revision','v','--revision','v'],['--task','x','--revision','../private'],
    ['--task','x','--revision','y'.repeat(161)],['--task','x','--revision','before:'],
    ['--task','x','--revision','current','--search','q'],
    ['--task','x','--versions','--level','L1'],['--task','x','--versions','--path','x'],
    ['--task','x','--versions','source'],['source','--task','x','--revision','current']])
    assert.throws(()=>path(...args),/INVALID_CONTEXT_ARGS/);
  await f.hook();
  f.intercept=route=>route.startsWith(root+'/tasks/') ? new Response('',{status:404}) : undefined;
  await assert.rejects(f.read(path('--task','tsk_unknown')),/CONTEXT_HTTP_404/);
  f.intercept=route=>route.startsWith(root+'/tasks/') ? Response.json({
    code:'CONTEXT_DESCRIPTION_CHANGED',error:'private details'
  },{status:409}) : undefined;
  await assert.rejects(f.read(path('--task','tsk_X','--revision','current','--cursor='+'a'.repeat(28))),
    {message:'CONTEXT_DESCRIPTION_CHANGED'});
  assert.equal((await f.local()).context.token,f.grant.access_token);
});

function withheld(output) {
  assert.match(output.hookSpecificOutput.additionalContext, /Do not use inherited goals or read history/);
  assert.doesNotMatch(JSON.stringify(output), /Current brief|pcpc_|pcp-context\.mjs/);
}

const scopeChanged = () => Response.json({code:'CONTEXT_SCOPE_CHANGED', error:'private server details'}, {status:403});
const mint = '/api/v1/plugin/context-grants';

test('one bound L1 grant survives prompt writer markers, Rule changes and a live history cursor',async t=>{
  const f=await fixture(t);
  f.grant.binding=homeBinding(f);
  let current=levelResponse(f);
  const headers=[];
  f.intercept=(path,options)=>{
    if (path===mint) return;
    const h=options.headers;
    assert.equal(h.authorization,'Bearer '+f.grant.access_token);
    if (path!==root) return;
    const seen=h['x-pcp-l1-revision'], rules=h['x-pcp-rules-revision'];
    headers.push([seen,rules]);
    const unchanged=seen===current.revision, rules_unchanged=rules===current.rules_revision;
    return Response.json({...current,unchanged,rules_unchanged,
      ...(unchanged && {briefs:[],history:[],sources:[]}),...(rules_unchanged && {rules:undefined})});
  };
  assert.match((await f.hook()).hookSpecificOutput.additionalContext,/Only the current task/);
  await f.read();
  const state={...await f.local(),writerRevision:randomUUID()};
  await write(f.file,state);
  assert.equal((await f.refresh({session:state})).unchanged,true);
  await f.read(history+'&snapshot=frozen');
  current={...current,rules_revision:'3'.repeat(64),rules:{status:'ready',text:'Revised Rules'}};
  const output=(await f.hook()).hookSpecificOutput.additionalContext;
  assert.match(output,/Revised Rules/);
  assert.doesNotMatch(output,/Only the current task/);
  assert.equal(await f.hook(),undefined);
  current={...current,revision:'4'.repeat(64),continuation:{...current.continuation,revision:'new',state:'queued'}};
  assert.match((await f.hook()).systemMessage,/unconfirmed/);
  assert.equal(await f.hook(),undefined);
  const updated=await f.local();
  assert.equal(updated.seenRevision,'new');
  assert.equal(updated.unconfirmedRevision,'new');
  assert.deepEqual(updated.context.seen,{l1:current.revision,rules:current.rules_revision});
  assert.deepEqual(headers.at(-1),[current.revision,current.rules_revision]);
  const restarted=await f.refresh({reset:true});
  assert.equal(restarted.unchanged,false);
  assert.deepEqual(headers.at(-1),[undefined,undefined]);
  const route=history.split('?')[0];
  assert.deepEqual(f.calls,[mint,root,route,root,route,root,root,root,root,root]);
});

test('a minimal L1 reply must match the exact home session, task and both validators',async t=>{
  for (const change of ['valid','task','session','history','rules','preference','unsolicited']) {
    const f=await fixture(t);
    delete f.state.resume;
    await write(f.file,f.state);
    f.grant.binding={home_session_id:f.state.remoteId,task_id:f.state.taskId};
    const current=levelResponse(f), requests=[];
    delete current.continuation;
    f.intercept=(path,{headers})=>{
      if (path!==root) return;
      requests.push(headers.prefer);
      if (requests.length!==(change==='unsolicited'?1:2)) return Response.json(current);
      const values=[current.home_session_id,current.task_id,current.revision,current.rules_revision];
      const index=['session','task','history','rules'].indexOf(change);
      if (index!==-1) values[index]='changed';
      const receipt=createHash('sha256').update(JSON.stringify(values)).digest('hex');
      return new Response(null,{status:204,headers:{'x-pcp-l1-receipt':receipt,
        'preference-applied':change==='preference'?'':'return=minimal'}});
    };
    if(change!=='unsolicited') await f.hook();
    const result=await f.hook();
    if(change==='valid') assert.equal(result,undefined);
    else {
      withheld(result);
      assert.equal((await f.local()).context,null);
      assert.match((await f.hook()).hookSpecificOutput.additionalContext,/Only the current task/);
    }
    assert.deepEqual(requests,[undefined,...(change==='unsolicited'?[]:['return=minimal']),...(change==='valid'?[]:[undefined])]);
  }
});

test('automatic reuse requires a verified grant, live writer, matching identity and both receipts',async t=>{
  for (const change of ['no binding','no L1','only CLI','partial','expiry','run','owner','loss','busy','credential']) {
    const f=await fixture(t);
    if(change!=='no binding')f.grant.binding=homeBinding(f);
    f.intercept=route=>route===root && change!=='no L1' ? Response.json(levelResponse(f)) : undefined;
    if(change==='only CLI')await f.read(root+'?level=L1');
    else await f.hook();
    const local=await f.local();
    if(change==='partial')delete local.context.seen.rules;
    if(change==='expiry')local.context.expires_at=new Date(Date.now()+3000).toISOString();
    if(change==='run')local.runId=randomUUID();
    if(change==='owner')local.owner={fd:6,path:'synthetic'};
    if(change==='loss')local.contextLoss={reason:'temporary'};
    if(change==='busy')await write(join(f.cfg.stateDir,'context-busy',f.id+'-'+local.runId+'.json'),randomUUID());
    if(change==='credential') {
      f.cfg.token='pcpi_'+'d'.repeat(64);
      await write(f.cfg.configFile,{...await json(f.cfg.configFile),token:f.cfg.token});
    }
    await write(f.file,local);
    f.calls.length=0;
    await f.hook();
    assert.deepEqual(f.calls,[mint,root],change);
  }
});

test('only an explicit rejection of a reused token or scope change can reauthorize an ordinary read',async t=>{
  const rejected=()=>Response.json({code:'CONTEXT_TOKEN_REJECTED'},{status:401});
  for (const mode of ['prompt','CLI','scope','twice','ordinary','snapshot','cold','wrong status']) {
    const f=await fixture(t);
    f.grant.binding=homeBinding(f);
    const initial=levelResponse(f);
    f.intercept=route=>route===root ? Response.json(initial) : undefined;
    if(mode!=='cold')await f.hook();
    f.calls.length=0;
    const fresh='pcpc_'+'c'.repeat(64);
    const tokens=[];
    f.intercept=async(route,options)=>{
      if(route===mint) {
        if(mode==='cold')return;
        assert.equal((await f.local()).context,null);
        return Response.json({...f.grant,access_token:fresh});
      }
      tokens.push(options.headers.authorization);
      if(mode==='ordinary')return Response.json({code:'CONTEXT_ACCOUNT_REJECTED'},{status:401});
      if(mode==='wrong status')return Response.json({code:'CONTEXT_TOKEN_REJECTED'},{status:403});
      if(mode==='scope' && tokens.length===1)return scopeChanged();
      if(tokens.length===1 || mode==='twice')return rejected();
      if(route===root)return Response.json({...initial,unchanged:true,rules_unchanged:true,briefs:[],sources:[],rules:undefined});
    };
    if(mode==='CLI')assert.equal((await f.read()).messages.length,1);
    else if(mode==='snapshot')await assert.rejects(f.read(history+'&snapshot=frozen'),/CONTEXT_NOT_ENABLED/);
    else if(['prompt','scope'].includes(mode))assert.equal(await f.hook(),undefined);
    else withheld(await f.hook());
    const route=['CLI','snapshot'].includes(mode) ? history.split('?')[0] : root;
    const retried=['prompt','CLI','scope','twice'].includes(mode);
    assert.deepEqual(f.calls,mode==='cold' ? [mint,root] : retried ? [route,mint,route] : [route],mode);
    assert.deepEqual(tokens,['Bearer '+f.grant.access_token,...(retried ? ['Bearer '+fresh] : [])]);
    if (retried && mode!=='twice') {
      assert.equal((await f.local()).context.token,fresh);
      assert.deepEqual((await f.local()).context.seen,{l1:initial.revision,rules:initial.rules_revision});
    } else assert.equal((await f.local()).context,null);
  }
});

test('a cold CLI read requests only its selected endpoint when the grant identifies the home task',async t=>{
  for (const path of [root,root+'?level=L1',root+'/tasks?level=L2',root+'/tasks/tsk_X?versions=1',
    root+'/tasks/tsk_X?revision=current',root+'/search?q=term',history]) {
    const f=await fixture(t);
    f.grant.binding=homeBinding(f);
    const calls=[];
    f.intercept=(route,options,query)=>{
      if(route===mint) return;
      calls.push({route,query:query.toString(),level:options.headers['x-pcp-context-level']});
      if(route===root && query.has('level')) return Response.json(levelResponse(f));
    };
    await f.read(path);
    const [route,query='']=path.split('?');
    assert.deepEqual(f.calls,[mint,route]);
    assert.deepEqual(calls,[{route,query,level:undefined}]);
    assert.equal((await f.local()).context.seen,undefined);
  }
});

test('a mismatched grant or selected continuation is rejected before reading any source',async t=>{
  const f=await fixture(t);
  const home=homeBinding(f);
  for(const binding of [null,{}, {...home,home_session_id:'ses_other'}, {...home,task_id:'tsk_other'},
    {...home,continuation:null},{...home,continuation:{...home.continuation,source_id:'ses_other'}},
    {...home,continuation:{...home.continuation,parent_id:'tsk_other'}}]) {
    await write(f.file,f.state);
    f.calls.length=0;
    f.grant.binding=binding;
    await assert.rejects(f.read(),/CONTEXT_NOT_ENABLED/);
    assert.deepEqual(f.calls,[mint]);
    assert.equal((await f.local()).context,null);
  }
});

test('a legacy server still verifies home binding and a missing discovery route preserves access',async t=>{
  const f=await fixture(t);
  f.intercept=route=>route===root+'/tasks' ? new Response('',{status:404}) : undefined;
  for (const level of ['L2','L3']) {
    await assert.rejects(f.read(root+'/tasks?level='+level),/CONTEXT_DISCOVERY_UNAVAILABLE/);
    assert.equal((await f.local()).context.token,f.grant.access_token);
    assert.equal((await f.local()).contextLoss,undefined);
  }
  assert.deepEqual(f.calls,[mint,root,root+'/tasks',root+'/tasks']);
  assert.deepEqual(await f.read(root+'?level=L1'),f.manifest);
  assert.equal((await f.read()).messages.length,1);
  const g=await fixture(t);
  g.manifest.continuation=null;
  await assert.rejects(g.read(),/CONTEXT_NOT_ENABLED/);
  assert.deepEqual(g.calls,[mint,root]);
});

test('a hook retries a scope race with a fresh grant and never publishes the rejected snapshot', async t => {
  const f = await fixture(t);
  const fresh = 'pcpc_' + 'c'.repeat(64);
  const reads = [];
  f.intercept = async (path, options) => {
    if (path === mint && reads.length) return Response.json({...f.grant, access_token:fresh});
    if (path !== root) return;
    reads.push(options.headers.authorization);
    if (reads.length === 1) return scopeChanged();
    return Response.json({...f.manifest, briefs:[{title:'Verified replacement'}]});
  };
  const output = await f.hook();
  assert.deepEqual(f.calls, [mint, root, mint, root]);
  assert.deepEqual(reads, ['Bearer ' + f.grant.access_token, 'Bearer ' + fresh]);
  assert.match(output.hookSpecificOutput.additionalContext, /Verified replacement/);
  assert.equal(output.systemMessage, undefined);
  assert.equal((await f.local()).context.token, fresh);
  assert.doesNotMatch(JSON.stringify(output), /private server details|pcpc_|Current brief/);
});

test('only a 403 scope change on the initial hook manifest can trigger one retry', async t => {
  for (const [status, code, attempts] of [
    [403, 'CONTEXT_SCOPE_CHANGED', 2], [401, 'CONTEXT_SCOPE_CHANGED', 1],
    [403, 'CONTEXT_ACCOUNT_REJECTED', 1], [403, 'private server details', 1],
    [404, 'CONTEXT_NOT_ACCESSIBLE', 1], [503, 'CONTEXT_FAILED', 1],
  ]) {
    const f = await fixture(t);
    f.intercept = path => path === root ? Response.json({code}, {status}) : undefined;
    withheld(await f.hook());
    assert.deepEqual(f.calls, Array(attempts).fill([mint, root]).flat());
    assert.equal((await f.local()).context, null);
    assert.doesNotMatch(JSON.stringify(await f.local()), /private server details/);
  }
  const f = await fixture(t);
  f.intercept = scopeChanged;
  withheld(await f.hook());
  assert.deepEqual(f.calls, [mint]);
  f.calls.length = 0;
  f.intercept = path => path === root ? scopeChanged() : undefined;
  assert.equal((await f.refresh({notify:false})).enabled, false);
  assert.deepEqual(f.calls, [mint, root]);
});

test('startup configuration errors still emit one safe, consumable context guard', async t => {
  const f = await fixture(t);
  const entry = fileURLToPath(new URL('./hooks/session-start.mjs', import.meta.url));
  await atomic(f.cfg.configFile, 'malformed private configuration');
  for (const hook_event_name of ['SessionStart', 'UserPromptSubmit']) {
    const output = execFileSync(process.execPath, [entry], {
      input:JSON.stringify({hook_event_name, session_id:f.id}),
      env:{PCP_INSTANCE_CONFIG:f.cfg.configFile}, timeout:5000, encoding:'utf8',
    });
    withheld(JSON.parse(output));
    assert.doesNotMatch(output, /private configuration|pcpi_/);
  }
});

test('a changed session, disabled device or missing selected source cannot be recovered by switching scope', async t => {
  for (const change of ['session', 'device', 'source', 'disabled']) {
    const f = await fixture(t);
    const replacement = {...f.state, runId:randomUUID()};
    f.intercept = async path => {
      if (f.calls.length === 2) {
        if (change === 'session') await write(f.file, replacement);
        if (change === 'device') await write(f.settingsFile, {...f.settings, config:{sync_enabled:false}});
        return scopeChanged();
      }
      if (change === 'source' && path === root) return Response.json({...f.manifest, continuation:null});
      if (change === 'disabled' && f.calls.length === 3) return Response.json({enabled:false});
    };
    withheld(await f.hook());
    assert.deepEqual(f.calls, change === 'source' ? [mint, root, mint, root] :
      change === 'disabled' ? [mint, root, mint] : [mint, root]);
    if (change === 'session') {
      assert.deepEqual(await f.local(), replacement);
      withheld(hookContext('SessionStart', f.id, await f.refresh({session:f.state})));
      assert.deepEqual(f.calls,[mint, root]);
    }
    assert.ok(!(await f.local()).context);
  }
});

test('a parent binding never claims the transcript was delivered or unsynced',async t=>{
  const f=await fixture(t);
  const data=levelResponse(f);
  data.continuation={...data.continuation,binding_only:true,state:null,revision:'binding'};
  f.intercept=path=>path===root ? Response.json(data) : undefined;
  const first=await f.hook();
  assert.equal(first.systemMessage,undefined);
  assert.match(first.hookSpecificOutput.additionalContext,/No parent transcript was loaded/);
  assert.match(first.hookSpecificOutput.additionalContext,/Parent task tsk_parent and session ses_source/);
  assert.equal((await f.local()).seenRevision,undefined);
});

test('L1 compares the full handoff exactly once and subsequent changes against the preview',async t=>{
  for (const wasModified of [false,true]) {
    const f=await fixture(t);
    f.state.resume.parent=f.state.taskId;
    f.state.resume.revision='9'.repeat(64);
    await write(f.file,f.state);
    const response=levelResponse(f), requested=[];
    f.grant.binding=homeBinding(f);
    response.continuation={...response.continuation,parent_id:f.state.taskId,preview_only:true,revision:'7'.repeat(64)};
    f.intercept=(path,options)=>{
      if(path!==root)return;
      const verify=options.headers['x-pcp-verify-continuation'];
      requested.push(verify);
      const handoff_revision=verify ? (wasModified ? '8'.repeat(64) : f.state.resume.revision) : undefined;
      return Response.json({...response,continuation:{...response.continuation,handoff_revision}});
    };
    assert.equal(Boolean((await f.hook()).systemMessage),wasModified);
    assert.equal((await f.hook()).systemMessage,undefined);
    response.continuation.revision='6'.repeat(64);
    response.revision='5'.repeat(64);
    assert.match((await f.hook()).systemMessage,/refreshed/);
    assert.deepEqual(requested,['1',undefined,undefined]);
    assert.equal((await f.local()).seenPreview,true);
  }
});

test('a compacted run receives both payloads once, even after a manual lookup, without rotating its grant',async t=>{
  const f=await fixture(t);
  f.grant.binding=homeBinding(f);
  const response=levelResponse(f), requests=[];
  f.intercept=(path,{headers})=>{
    if(path!==root)return;
    const l1=headers['x-pcp-l1-revision'], rules=headers['x-pcp-rules-revision'];
    requests.push([l1,rules]);
    return Response.json({...response,unchanged:!!l1,rules_unchanged:!!rules,
      ...(l1 && {briefs:[],sources:[],history:[]}),...(rules && {rules:undefined})});
  };
  const first=(await f.hook()).hookSpecificOutput.additionalContext;
  assert.equal(await f.hook(),undefined);
  await write(f.file,{...await f.local(),compaction:'row:77'});
  await f.read();
  assert.equal((await f.local()).context.compaction,undefined);
  assert.equal((await f.hook()).hookSpecificOutput.additionalContext,first);
  assert.equal((await f.local()).context.compaction,'row:77');
  assert.equal(await f.hook(),undefined);
  const full=[undefined,undefined], cached=[response.revision,response.rules_revision];
  assert.deepEqual(requests,[full,cached,full,cached]);
  assert.equal(f.calls.filter(path=>path===mint).length,1);
});

test('unrenderable history or published Rules cannot acknowledge a compaction or poison the next prompt',async t=>{
  for (const invalid of [{history:{}},{rules:{status:'ready',text:42}},{rules:{status:'unknown'}}]) {
    const f=await fixture(t);
    f.grant.binding=homeBinding(f);
    const response=levelResponse(f), headers=[];
    f.intercept=(path,request)=>{
      if (path!==root) return;
      headers.push(request.headers);
      return Response.json(headers.length===2 ? {...response,...invalid} : response);
    };
    await f.hook();
    await write(f.file,{...await f.local(),compaction:'row:32'});
    withheld(await f.hook());
    assert.equal((await f.local()).context,null);
    const recovered=(await f.hook()).hookSpecificOutput.additionalContext;
    assert.match(recovered,/Follow the published project guide/);
    assert.match(recovered,/Only the current task/);
    assert.equal((await f.local()).context.compaction,'row:32');
    for (const h of headers) {
      assert.equal(h['x-pcp-l1-revision'],undefined);
      assert.equal(h['x-pcp-rules-revision'],undefined);
    }
  }
});

test('CLI help exposes the on-demand options before loading an enrollment',()=>{
  const file=fileURLToPath(new URL('./bin/pcp-context.mjs',import.meta.url));
  for (const args of [['--help'],[randomUUID(),'-h']]) {
    const help=execFileSync(process.execPath,[file,...args],{encoding:'utf8',env:{PCP_CODEX_CONFIG:'missing'}});
    for (const hint of ['--task TASK_ID','--level L1','--level L2','--level L3','--versions','--snapshot']) {
      assert.ok(help.includes(hint));
    }
    assert.doesNotMatch(help,/pcp[ic]_[a-z0-9]/);
  }
});

test('ordinary CLI reads retry a scope change once and preserve automatic delivery receipts',async t=>{
  for (const [warm,path] of [[false,root],[true,root+'?offset=50'],[true,history],[false,history],
    [true,root+'/tasks?level=L3&offset=10'],[false,root+'/tasks/tsk_X?revision=current']]) {
    const f=await fixture(t);
    f.grant.binding=homeBinding(f);
    const initial=levelResponse(f);
    if(warm) {
      f.intercept=route=>route===root ? Response.json(initial) : undefined;
      await f.hook();
      f.calls.length=0;
    }
    const next='pcpc_'+'c'.repeat(64);
    const reads=[];
    f.intercept=async (route,options,params)=>{
      if (route===mint) {
        if (!reads.length) return;
        // A cold read never persisted the rejected grant. A reused grant
        // must be cleared before issuing a replacement.
        assert.equal((await f.local()).context,warm ? null : undefined);
        return Response.json({...f.grant,access_token:next});
      }
      reads.push([options.headers.authorization,params.toString()]);
      if (reads.length===1) return scopeChanged();
      if (route===root) return Response.json({...initial,revision:'4'.repeat(64),rules_revision:'5'.repeat(64)});
    };
    const result=await f.read(path);
    const [route,query='']=path.split('?');
    assert.deepEqual(f.calls,[...(warm?[]:[mint]),route,mint,route]);
    assert.deepEqual(reads,[['Bearer '+f.grant.access_token,query],['Bearer '+next,query]]);
    assert.doesNotMatch(JSON.stringify(result),/private server details|pcpc_/);
    const grant=(await f.local()).context;
    assert.equal(grant.token,next);
    assert.deepEqual(grant.seen,warm ? {l1:initial.revision,rules:initial.rules_revision} : undefined);
  }
});

test('CLI retries neither a second rejection nor grant failures or unrelated denials',async t=>{
  for (const [status,code,expected] of [[403,'CONTEXT_SCOPE_CHANGED',2],[401,'CONTEXT_SCOPE_CHANGED',1],
    [403,'CONTEXT_ACCOUNT_REJECTED',1],[403,'CONTEXT_RUN_EXPIRED',1],[503,'CONTEXT_SCOPE_CHANGED',1]]) {
    const f=await fixture(t);
    f.grant.binding=homeBinding(f);
    f.intercept=route=>route!==mint ? Response.json({code},{status}) : undefined;
    await assert.rejects(f.read(),expected===2 || status===503 ? /CONTEXT_TEMPORARY/ : /CONTEXT_NOT_ENABLED/);
    assert.deepEqual(f.calls,Array(expected).fill([mint,history.split('?')[0]]).flat());
    assert.equal((await f.local()).context,null);
  }
  const f=await fixture(t);
  f.intercept=scopeChanged;
  await assert.rejects(f.read(),/CONTEXT_TEMPORARY/);
  assert.deepEqual(f.calls,[mint]);
});

test('CLI cannot retry through a changed writer, disabled device, rotated credential, busy prompt or changed selection',async t=>{
  for(const change of ['writer','device','credential','busy','selection']) {
    const f=await fixture(t);
    await f.hook();
    f.calls.length=0;
    const replacement={...f.state,writerRevision:randomUUID()};
    f.intercept=async route=>{
      if(route===mint) return Response.json({...f.grant,binding:{...homeBinding(f),continuation:null}});
      if(change==='writer') await write(f.file,replacement);
      if(change==='device') await write(f.settingsFile,{...f.settings,config:{sync_enabled:false}});
      if(change==='credential') await write(f.cfg.configFile,{...await json(f.cfg.configFile),token:'pcpi_'+'d'.repeat(64)});
      if(change==='busy') await write(join(f.cfg.stateDir,'context-busy',f.id+'-'+f.state.runId+'.json'),randomUUID());
      return scopeChanged();
    };
    await assert.rejects(f.read(),change==='busy' ? /CONTEXT_TEMPORARY/ : /CONTEXT_NOT_ENABLED/);
    assert.deepEqual(f.calls,[history.split('?')[0],...(change==='selection'?[mint]:[])]);
    if(change==='writer') assert.deepEqual(await f.local(),replacement);
    else assert.equal((await f.local()).context,null);
  }
});

test('a frozen CLI read never silently switches snapshots or remints an expired grant', async t => {
  const path=history + '&snapshot=rev';
  for (const warm of [false,true]) {
    const f = await fixture(t);
    if (!warm) {
      await assert.rejects(f.read(path),/CONTEXT_SNAPSHOT_EXPIRED/);
      assert.deepEqual(f.calls,[]);
      continue;
    }
    await f.hook();
    f.calls.length = 0;
    f.intercept = scopeChanged;
    await assert.rejects(f.read(path), /CONTEXT_TEMPORARY/);
    assert.deepEqual(f.calls, [path.split('?')[0]]);
    assert.equal((await f.local()).context, null);
    assert.equal((await diagnose(f.cfg, f.id)).context_reason, 'scope_changed');
  }
});

test('a changed indexed history requires an explicit restart and keeps the prompt receipts',async t=>{
  const f=await fixture(t);
  f.grant.binding=homeBinding(f);
  const initial=levelResponse(f);
  f.intercept=route=>route===root ? Response.json(initial) : undefined;
  await f.hook();
  f.calls.length=0;
  const path=history+'&snapshot=frozen';
  f.intercept=()=>Response.json({code:'INVALID_CONTEXT_SNAPSHOT'},{status:400});
  await assert.rejects(f.read(path),/CONTEXT_SNAPSHOT_EXPIRED/);
  assert.equal((await f.local()).context.token,f.grant.access_token);
  f.intercept=()=>Response.json({code:'CONTEXT_SNAPSHOT_CHANGED'},{status:409});
  await assert.rejects(f.read(path),/CONTEXT_SNAPSHOT_CHANGED/);
  assert.equal((await f.local()).context.token,undefined);
  await assert.rejects(f.read(path),/CONTEXT_SNAPSHOT_EXPIRED/);
  const route=history.split('?')[0];
  assert.deepEqual(f.calls,[route,route]);
  f.intercept=undefined;
  assert.equal((await f.read()).messages.length,1);
  assert.deepEqual(f.calls,[route,route,mint,route]);
  assert.deepEqual((await f.local()).context.seen,{l1:initial.revision,rules:initial.rules_revision});
});

test('one outage and one restriction notice per interruption, with only allowlisted doctor reasons', async t => {
  const f = await fixture(t);
  await f.hook();
  for (const [status, message] of [[503,/retry/], [403,/authorize/], [503], [403]]) {
    f.intercept = () => Response.json({code:'private server details'}, {status});
    const output = await f.hook();
    withheld(output);
    if (message) assert.match(output.systemMessage, message);
    else assert.equal(output.systemMessage, undefined);
  }
  await write(f.file, {...await f.local(), contextLoss:{reason:'private server details'}});
  const report = await diagnose(f.cfg, f.id);
  assert.equal(report.context_reason, 'invalid');
  assert.doesNotMatch(JSON.stringify(report), /private server details|pcpc_|pcpi_/);
  f.intercept = undefined;
  await f.hook();
  assert.equal((await diagnose(f.cfg, f.id)).context_reason, null);
});

test('the continuation prompt distinguishes same-task sessions from historical child tasks', async t => {
  const f = await fixture(t);
  assert.match((await f.hook()).hookSpecificOutput.additionalContext, /Continuing a child task/);
  f.manifest.continuation.parent_id = f.state.taskId;
  await write(f.file, {...f.state, resume:{...f.state.resume, parent:f.state.taskId}});
  const output = (await f.hook()).hookSpecificOutput.additionalContext;
  assert.match(output, /Continuing the same task/);
  assert.doesNotMatch(output, /child task/);
});

test('resume metadata alone never raises a disabled-scope alert, and every blocked prompt stays restricted', async t => {
  const f = await fixture(t);
  f.grant.enabled = false;
  for (let i = 0; i < 3; i++) {
    const output = await f.hook();
    withheld(output);
    assert.equal(output.systemMessage, undefined);
    await assert.rejects(f.read(), /CONTEXT_NOT_ENABLED/);
  }
  assert.deepEqual(f.calls, Array(3).fill('/api/v1/plugin/context-grants'));
  assert.deepEqual((await f.local()).resume, f.state.resume);
});

test('loss alerts once, a CLI probe cannot dismiss it, and only a valid bound refresh resets the alert', async t => {
  const f = await fixture(t);
  assert.match((await f.hook()).hookSpecificOutput.additionalContext, /Current brief/);
  f.grant.enabled = false;
  assert.equal((await f.refresh({ notify: false })).announce, false);
  const first = await f.hook();
  withheld(first);
  assert.match(first.systemMessage, /disabled/);
  assert.equal((await f.hook()).systemMessage, undefined);
  assert.equal((await f.local()).context, null);
  f.grant.enabled = true;
  for (const changed of [
    { home_session_id: 'ses_other' }, { task_id: 'tsk_other' }, { continuation: null },
    { continuation: { ...f.manifest.continuation, source_id: 'ses_other' } },
    { continuation: { ...f.manifest.continuation, parent_id: 'tsk_other' } },
  ]) {
    f.intercept = path => path === root ? Response.json({ ...f.manifest, ...changed }) : undefined;
    const result = await f.hook();
    withheld(result);
    assert.equal(result.systemMessage, undefined);
    assert.equal((await f.local()).context, null);
  }
  f.intercept = undefined;
  assert.match((await f.hook()).hookSpecificOutput.additionalContext, /Current brief/);
  assert.equal((await f.local()).contextLoss, undefined);
  assert.match((await f.hook()).hookSpecificOutput.additionalContext, /Current brief/);
  const before = f.calls.length;
  const loss = hookContext('UserPromptSubmit', f.id, await f.refresh({ disabled: true }));
  assert.match(loss.systemMessage, /disabled/);
  assert.equal(f.calls.length, before);
  assert.equal((await f.local()).context, null);
});

test('service failures and denials clear stale access and report their different causes once', async t => {
  for (const status of [0, 429, 503, 401, 403]) {
    const f = await fixture(t);
    await f.hook();
    let cleared = false;
    f.intercept = async path => {
      if (path.endsWith('/context-grants')) {
        cleared = (await f.local()).context === null;
        if (status === 0) throw new TypeError('Offline');
        if (status === 429) return Response.json({}, { status });
      }
      if (path === root) return Response.json({}, { status });
    };
    const first = await f.hook();
    assert.equal(cleared, true);
    withheld(first);
    assert.match(first.systemMessage, [401, 403].includes(status) ? /authorize/ : /retry/);
    assert.equal((await f.hook()).systemMessage, undefined);
    assert.equal((await f.local()).context, null);
    f.intercept = undefined;
    assert.match((await f.hook()).hookSpecificOutput.additionalContext, /Current brief/);
  }
});

test('a CLI snapshot reuses only a matching active grant and cannot fall back after a denial', async t => {
  const f = await fixture(t);
  await f.hook();
  f.calls.length = 0;
  assert.equal((await f.read()).messages.length, 1);
  assert.deepEqual(f.calls, ['/api/v1/agent/context/sources/ses_source/messages']);
  f.intercept = () => Response.json({}, { status: 403 });
  await assert.rejects(f.read(), /CONTEXT_NOT_ENABLED/);
  assert.equal((await f.local()).context, null);
  const before = f.calls.length;
  await assert.rejects(f.read(), /CONTEXT_NOT_ENABLED/);
  assert.equal(f.calls.length, before);
  assert.match((await f.hook()).systemMessage, /authorize/);
  f.intercept = undefined;
  await f.hook();
  await write(f.file, { ...await f.local(), runId: randomUUID() });
  f.calls.length = 0;
  await f.read();
  assert.equal(f.calls[0], '/api/v1/plugin/context-grants');
});

test('a busy prompt blocks later CLI reuse until a successful refresh, even after the writer exits', async t => {
  const f = await fixture(t);
  await f.hook();
  const state = await f.local();
  const lock = f.file.replace(/\.json$/, '.lock');
  await atomic(lock, String(process.pid));
  f.calls.length = 0;
  withheld(await f.hook());
  assert.deepEqual(await f.local(), state);
  await rm(lock);
  assert.equal((await diagnose(f.cfg, f.id)).context_reason, 'busy');
  await assert.rejects(f.read(), /CONTEXT_TEMPORARY/);
  await assert.rejects(f.read(root), /CONTEXT_TEMPORARY/);
  assert.deepEqual(f.calls, []);
  f.grant.access_token = 'pcpc_' + 'd'.repeat(64);
  assert.match((await f.hook()).hookSpecificOutput.additionalContext, /Current brief/);
  assert.equal((await f.local()).context.token, f.grant.access_token);
  assert.equal((await diagnose(f.cfg, f.id)).context_reason, null);
  await f.read();
  assert.deepEqual(f.calls, [mint, root, history.split('?')[0]]);
});

test('a prompt blocked before lifecycle start affects only the matching run', async t => {
  const f = await fixture(t);
  await f.hook();
  const lock = f.file.replace(/\.json$/, '.lock');
  await atomic(lock, String(process.pid));
  const prompt = { session_id: f.id, hook_event_name: 'UserPromptSubmit' };
  assert.equal(await runLifecycle(f.cfg, prompt, () => assert.fail('network while locked')), undefined);
  await rm(lock);
  await assert.rejects(f.read(), /CONTEXT_TEMPORARY/);
  await write(f.file, { ...f.state, runId: randomUUID() });
  assert.equal((await diagnose(f.cfg, f.id)).context_reason, null);
  f.calls.length = 0;
  await f.read();
  assert.deepEqual(f.calls, [mint, root, history.split('?')[0]]);
});

test('a prompt blocked during a CLI read withholds the in-flight response', async t => {
  const f = await fixture(t);
  await f.hook();
  f.intercept = async path => {
    if (path.startsWith(root + '/sources/')) withheld(await f.hook());
  };
  await assert.rejects(f.read(), /CONTEXT_TEMPORARY/);
  assert.equal((await f.local()).context, null);
  assert.equal((await diagnose(f.cfg, f.id)).context_reason, 'busy');
  f.intercept = undefined;
  await f.hook();
  assert.equal((await diagnose(f.cfg, f.id)).context_reason, null);
});

test('changed settings, a busy lock and replacement runs cannot leak or overwrite the original context', async t => {
  const f = await fixture(t);
  await f.hook();
  f.calls.length = 0;
  const lock = f.file.replace(/\.json$/, '.lock');
  await atomic(lock, String(process.pid));
  await assert.rejects(f.read(), /CONTEXT_TEMPORARY/);
  await rm(lock);
  // A read-only CLI probe cannot invalidate a healthy grant.
  assert.equal((await diagnose(f.cfg, f.id)).context_reason, null);
  await write(f.settingsFile, { ...f.settings, instance_id: 'pin_other' });
  await assert.rejects(f.read(), /CONTEXT_NOT_ENABLED/);
  assert.deepEqual(f.calls, []);
  await write(f.settingsFile, f.settings);
  const replacement = { ...f.state, runId: randomUUID(), taskId: 'tsk_new' };
  f.intercept = async path => {
    if (path === root) await write(f.file, replacement);
  };
  withheld(await f.hook());
  assert.deepEqual(await f.local(), replacement);
});

test('disabled sync, expired grants and a mismatched device never read a manifest or history', async t => {
  const f = await fixture(t);
  await write(f.settingsFile, { ...f.settings, config: { sync_enabled: false } });
  await assert.rejects(f.read(), /CONTEXT_NOT_ENABLED/);
  await write(f.settingsFile, f.settings);
  f.grant.expires_at = new Date(0).toISOString();
  withheld(await f.hook());
  await write(f.file, { ...f.state, externalKey: 'other:codex:' + f.id });
  await assert.rejects(f.read(), /CONTEXT_NOT_ENABLED/);
  assert.deepEqual(f.calls, ['/api/v1/plugin/context-grants']);
});

test('the context CLI refuses a foreign thread or disabled sync even with a fresh cache', async t => {
  const f = await fixture(t);
  await f.hook();
  const cli = fileURLToPath(new URL('./bin/pcp-context.mjs', import.meta.url));
  for (const native of [randomUUID(), f.id]) {
    if (native === f.id) await write(f.settingsFile, { ...f.settings, config: { sync_enabled: false } });
    const env = { PCP_INSTANCE_CONFIG: f.cfg.configFile, CODEX_THREAD_ID: native };
    await assert.rejects(promisify(execFile)(process.execPath, [cli, f.id], { env, timeout: 5000 }), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      assert.match(error.stderr, /could not verify access/);
      assert.doesNotMatch(error.stderr, /Current brief|pcpc_|pcpi_/);
      return true;
    });
  }
});

test('manifest selections preserve order and exact names through a bound GET, without storing paths', async t => {
  const f = await fixture(t);
  const files = ['src/never opened/東京🎯.ts', 'README.md', 'docs/nonexistent#key&offset=99+%2f.md'];
  const args = [f.id,'--path',files[0],'--offset','50','--path='+files[1],'--path',files[2]];
  const {id,path} = contextQuery(args);
  assert.equal(id,f.id);
  assert.equal(contextQuery([id]).path,root);
  assert.equal(contextQuery([id,'--offset','50']).path,root+'?offset=50');
  assert.equal(contextQuery([id,'--search','a b']).path,root+'/search?q=a%20b');
  assert.equal(contextQuery([id,'ses_source','5','rev']).path,root+'/sources/ses_source/messages?after=5&snapshot=rev');
  const rules = {status:'ready',conditional:true,digest:'c'.repeat(64),text:'A current rule.',issues:[]};
  const requests = [];
  f.intercept = (route,options,params) => {
    if (!params.has('path')) return;
    assert.equal(route,root);
    assert.equal(options.method ?? 'GET','GET');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.authorization,'Bearer '+f.grant.access_token);
    requests.push([...params]);
    return Response.json({...f.manifest,rules});
  };
  assert.deepEqual((await f.read(path)).rules,rules);
  assert.deepEqual(requests,[[['offset','50'],...files.map(file=>['path',file])]]);
  assert.deepEqual(f.calls,[mint,root]);
  const state = JSON.stringify(await f.local());
  for (const name of files) assert.ok(!state.includes(name));
  assert.ok(!state.includes('path=') && !state.includes(rules.text));
  f.intercept = () => Response.json({}, {status:414});
  await assert.rejects(f.read(path),{status:414});
  assert.equal(JSON.stringify(await f.local()),state);
  f.intercept = () => Response.json({...f.manifest,task_id:'tsk_foreign',rules});
  await assert.rejects(f.read(path),/CONTEXT_NOT_ENABLED/);
  assert.equal((await f.local()).context,null);
});

test('only distinct, literal repository paths can accompany a manifest query', () => {
  const id = randomUUID();
  const invalid = args => assert.throws(()=>contextQuery([id,...args]),{message:'INVALID_CONTEXT_ARGS'});
  for (const file of ['', '.', '..', './a', '../a', 'a//b', 'a/.', 'a/../b', 'a/', '/tmp/a',
    'C:/repo', 'a\\b', 'a/**', 'a?.js', 'a[1]', '{x,y}', ' a', 'a ', 'a\nb', 'a\0b', 'a\u007fb',
    '\ud800', '\udfff', 'b'.repeat(513)]) invalid(['--path',file]);
  for (const args of [['--path'],['--path=a','--path','a'],['ses_source','--path','a'],
    ['--path','a','--search','q'],['--search=','--path','a']]) invalid(args);
  const names = Array.from({length:256},(_,i)=>['--path',i===0 ? 'x'.repeat(512) : 'f'+i]).flat();
  const query = new URL(contextQuery([id,...names]).path,'https://fixture.invalid').searchParams;
  assert.equal(query.getAll('path').length,256);
  invalid([...names,'--path','extra']);
});

test('invalid CLI file selections never echo option values, URLs or parser diagnostics', async t => {
  const f = await fixture(t);
  const cli = fileURLToPath(new URL('./bin/pcp-context.mjs',import.meta.url));
  const env = {PCP_INSTANCE_CONFIG:f.cfg.configFile,CODEX_THREAD_ID:f.id};
  for (const args of [['--path','../private-file'],['--path','--private-file'],
    ['--search','private-query','--path','private-file']]) {
    await assert.rejects(promisify(execFile)(process.execPath,[cli,f.id,...args],{env,timeout:5000}),error=>{
      assert.equal(error.code,1);
      assert.equal(error.stdout,'');
      assert.match(error.stderr,/arguments/);
      assert.doesNotMatch(error.stderr,/private-file|private-query|https:|pcpc_|pcpi_|ERR_PARSE_ARGS/);
      return true;
    });
  }
  assert.deepEqual(await f.local(),f.state);
});

test('the hook requests paths only when needed and uses the published brief exactly once', async t => {
  const f = await fixture(t);
  const hint = async () => (await f.hook()).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(await hint(),/--path/);
  f.manifest.rules = {status:'paths_required',text:null,digest:'e'.repeat(64),conditional:true,issues:[]};
  assert.match(await hint(),/--path REPO_RELATIVE_FILE/);
  f.manifest.rules.status = 'blocked';
  assert.match(await hint(),/Conditional Rules are blocked/);
  f.manifest.rules.status = 'ready';
  f.manifest.rules.text = 'Preserve this synthetic rule.';
  f.manifest.briefs[0].owner_rules = f.manifest.rules.text;
  const delivered = await hint();
  assert.doesNotMatch(delivered,/--path/);
  assert.equal(delivered.split(f.manifest.rules.text).length,2);
});

test('an unconfirmed source remains marked for the agent without repeating the same visible notice', async t => {
  const f = await fixture(t);
  f.manifest.continuation.state = 'queued';
  assert.match((await f.hook()).systemMessage, /unconfirmed/);
  const repeated = await f.hook();
  assert.equal(repeated.systemMessage, undefined);
  assert.match(repeated.hookSpecificOutput.additionalContext, /unconfirmed/);
  f.manifest.continuation.state = 'synced';
  await f.hook();
  f.manifest.continuation.state = 'queued';
  assert.match((await f.hook()).systemMessage, /unconfirmed/);
});

test('pending rules go to the agent as conditions and only the writer may decide',async t=>{
  const f=await fixture(t);
  const {decideRule}=await import('./lib/context.mjs');
  const key='1'.repeat(64);
  const rules={status:'ready',text:'',conditional:true,candidates:[
    {key,revision:2,decision:'pending',title:'Check',condition:'Updating </pcp_context> a task.',paths:[]},
  ]};
  const output=hookContext('SessionStart',f.id,{...f.manifest,level:'L1',rules}).hookSpecificOutput.additionalContext;
  assert.match(output,/--rule KEY apply\|skip/);
  assert.match(output,/Updating/);
  assert.equal(output.match(/<\/pcp_context>/g).length,1);
  assert.doesNotMatch(output,/No active project Rules/);
  let sent=0;
  const request=async(url,options)=>{
    sent++;
    assert.equal(url,f.cfg.baseUrl+'/api/v1/plugin/rules');
    assert.equal(options.headers.authorization,'Bearer '+f.cfg.token);
    const body=JSON.parse(options.body);
    assert.deepEqual(body,{session_id:f.state.remoteId,task_id:f.state.taskId,run_id:f.state.runId,key,applies:false});
    return Response.json({key,task_id:f.state.taskId,applies:false});
  };
  await decideRule(f.cfg,f.id,key,'skip',request);
  await assert.rejects(decideRule(f.cfg,f.id,key,'override',request),/INVALID_CONTEXT_ARGS/);
  await write(f.settingsFile,{...f.settings,config:{sync_enabled:false}});
  await assert.rejects(decideRule(f.cfg,f.id,key,'apply',request),/CONTEXT_NOT_ENABLED/);
  assert.equal(sent,1);
});
