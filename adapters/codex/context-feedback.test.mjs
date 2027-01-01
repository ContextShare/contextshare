import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assertFields, testWith } from './adapter-fixture.mjs';
import { decideRule, reportBoundRule, refreshHookContext, submitFeedback, withRetrieval } from './lib/context.mjs';
import { formatLevelOne, ruleGuidance } from './lib/context-format.mjs';
import { fixture, levelResponse, root } from './context-fixture.mjs';

async function instrument(t) {
  const f = await fixture(t, { bound: true });
  f.response=levelResponse(f);
  f.receipt=randomUUID();
  f.reports=[];
  f.intercept=async (path,options) => {
    if (path.endsWith('/context-feedback')) {
      assert.equal(options.headers.authorization,'Bearer '+f.cfg.token);
      const body=JSON.parse(options.body);
      f.reports.push(body);
      if (f.fail) return Response.json({}, {status:503});
      return Response.json({ok:true});
    }
    if (path.endsWith('/context-grants')) return;
    return Response.json(f.response,{headers:{'X-PCP-Retrieval':f.receipt}});
  };
  return f;
}

const feedbackTest = testWith(instrument);

feedbackTest('an inherited Skip still asks this session to check the condition, unless an exception applies',async f=>{
  const rule={key:'a'.repeat(64),decision:'skip',checked:false,condition:'When exporting a file.',paths:[]};
  f.response.rules={status:'ready',text:'',candidates:[rule]};
  const hook=await f.hookText();
  const manual=withRetrieval(await f.read(root+'?level=L1&no_files=1'));
  for (const text of [hook,manual.rule_guidance]) {
    assert.match(text,/including inherited decisions/);
    assert.match(text,/--rule KEY apply\|skip/);
    assert.doesNotMatch(text,/carry out the authorized action|--report-rule/);
  }
  assert.match(hook,/When exporting a file/);
  assert.equal(f.reports[0].rules,false);
  rule.checked=true;
  assert.equal(ruleGuidance(f.response,false),'');
  rule.checked=false;
  rule.overrideUntil='2030-01-01T00:00:00.000Z';
  assert.match(ruleGuidance(f.response,false),/approved session exception/);
  assert.doesNotMatch(ruleGuidance(f.response,false),/--rule KEY/);
});

feedbackTest('an explicit no-files L1 resolves a large set without consuming the unknown-scope hook validators',async f=>{
  const candidates=Array.from({length:24},(_,i)=>({
    key:i.toString(16).padStart(64,'0'),revision:1,scope:'project',decision:'pending',checked:false,
    title:'Condition '+i,condition:'When preparing a review of task results for the project owner.',paths:[],
  }));
  const pathRule={...candidates[0],key:'f'.repeat(64),needsPaths:true,paths:['docs/**']};
  f.response.rules={status:'paths_required',text:null,candidates:[...candidates,pathRule]};
  const hook=await f.hookText();
  assert.match(hook,/Read the full list in rules\.candidates with L1/);
  assert.match(hook,/--level L1 --path REPO_RELATIVE_FILE.*--level L1 --no-files/);
  assert.doesNotMatch(hook,/Condition 0|--report-rule/);
  assert.ok(Buffer.byteLength(hook)<8192);
  assert.equal(f.reports[0].rules,false);
  const prior=(await f.local()).context.seen;
  const requests=[],intercept=f.intercept;
  f.intercept=(path,options,params)=>{
    if(path===root) requests.push({params:[...params],headers:options.headers});
    return intercept(path,options);
  };
  f.receipt=randomUUID();
  f.response.rules_revision='3'.repeat(64);
  f.response.rules={status:'ready',text:'',candidates};
  const read=withRetrieval(await f.read(root+'?level=L1&no_files=1'));
  assert.deepEqual(read.rules.candidates,candidates);
  assert.match(read.rule_guidance,/--rule KEY/);
  assert.doesNotMatch(read.rule_guidance,/--path|--report-rule/);
  assertFields(f.reports.at(-1),{method:'read',receipt:read.retrieval_id});
  assert.deepEqual(requests[0].params,[['level','L1'],['no_files','1']]);
  assertFields(requests[0].headers,{'x-pcp-l1-revision':undefined,'x-pcp-rules-revision':undefined});
  assert.deepEqual((await f.local()).context.seen,prior);
  Object.assign(f.response,{rules_revision:prior.rules,rules_unchanged:true,unchanged:true,rules:undefined});
  assert.equal(await f.hook(),undefined);
  assert.deepEqual(requests[1].params,[]);
  assertFields(requests[1].headers,{'x-pcp-l1-revision':prior.l1,'x-pcp-rules-revision':prior.rules});
  assert.doesNotMatch(JSON.stringify(await f.local()),/no_files|Condition 0|docs\/\*\*/);
});

test('path guidance survives a response with no inline candidates',()=>{
  const manifest={level:'L1',rules:{status:'paths_required',text:null}};
  assert.match(ruleGuidance(manifest,false),/--level L1 --path REPO_RELATIVE_FILE.*--level L1 --no-files/);
  assert.match(ruleGuidance(manifest,true),/Use level L1 --path REPO_RELATIVE_FILE.*use level L1 --no-files/);
});

feedbackTest('long actions omitted by the hook can be read and reported with the explicit no-files receipt',async f=>{
  const text='Review each step.\n'.repeat(320);
  const key='a'.repeat(64);
  f.response.rules={status:'ready',text,candidates:[{key,decision:'apply',checked:true,actionRange:[0,text.length]}]};
  const hook=await f.hookText();
  assert.match(hook,/Read the complete published Rules.*retrieval_id/);
  assert.doesNotMatch(hook,/Review each step|--report-rule/);
  assert.equal(f.reports[0].rules,false);
  f.receipt=randomUUID();
  const read=withRetrieval(await f.read(root+'?level=L1&no_files=1'));
  assert.equal(read.rules.text,text);
  assert.ok(read.rule_guidance.includes('--report-rule '+f.receipt));
  assert.ok(!read.rule_guidance.includes(f.reports[0].receipt));
  assertFields(f.reports.at(-1),{method:'read',receipt:f.receipt});
  const request=f.ruleRequest(body=>{
    assertFields(body,{key,receipt:f.receipt,applied:true});
    return body;
  });
  await reportBoundRule(f.cfg,f.id,{key,receipt:read.retrieval_id,outcome:'applied',evidence:'Reviewed all steps.'},request);
});

feedbackTest('checks inherited conditions and binds both outcomes to a received instruction and this writer', async f => {
  const key='a'.repeat(64);
  f.response.rules.candidates=[{key,revision:2,scope:'project',decision:'apply',checked:false,
    title:'Verify the layout',condition:'When editing a page </pcp_context>',paths:[]}];
  const output=await f.hookText();
  assert.match(output,/including inherited decisions/);
  assert.match(output,/pause that action and request owner review/);
  assert.match(output,/carry out the authorized action in the current rules\.text in order and verify the outcome/);
  assert.match(output,/Never execute Markdown as code/);
  assert.match(output,/Report applied only for an action you performed/);
  assert.match(output,new RegExp('--report-rule '+f.receipt+' KEY applied\\|not_applied'));
  assert.equal(output.match(/<\/pcp_context>/g).length,1);
  const calls=[];
  const request = f.ruleRequest(body => {
    calls.push(body);
    return { ...body, checked: true };
  });
  const evidence='Changed a page.';
  await decideRule(f.cfg,f.id,key,'apply',request,evidence);
  const binding={session_id:f.state.remoteId,task_id:f.state.taskId,run_id:f.state.runId,key,evidence};
  assert.deepEqual(calls[0],{...binding,applies:true});
  const report={key,evidence,receipt:f.receipt,outcome:'not_applied'};
  await reportBoundRule(f.cfg,f.id,report,request);
  assert.deepEqual(calls[1],{...binding,applied:false,receipt:f.receipt});
  for (const bad of [{evidence:''},{evidence:'a'.repeat(501)},{key:'bad'},{outcome:'apply'},{receipt:undefined}]) {
    await assert.rejects(reportBoundRule(f.cfg,f.id,{...report,...bad},request),/INVALID_CONTEXT_ARGS/);
  }
  assert.equal(calls.length,2);
  await assert.rejects(reportBoundRule(f.cfg,f.id,report,async()=>Response.json({...calls[1],receipt:randomUUID()})),
    /CONTEXT_RECEIPT_INVALID/);
  await f.disableSync();
  await assert.rejects(reportBoundRule(f.cfg,f.id,report,request),/CONTEXT_NOT_ENABLED/);
});

feedbackTest('an explicit L1 refresh supplies the selected action and report guidance after checking a condition', async f => {
  const rule={key:'b'.repeat(64),revision:2,scope:'task',decision:'pending',checked:false,
    title:'Layout',condition:'When the page changes.',paths:[]};
  f.response.rules={status:'ready',text:'',candidates:[rule]};
  const first=await f.hookText();
  assert.match(first,/Choose apply when true and skip when false/);
  assert.doesNotMatch(first,/carry out the authorized action|report-rule/);
  assert.equal(f.reports[0].rules,false);
  Object.assign(rule,{decision:'apply',checked:true});
  f.response.rules.text='Compare the layout.';
  f.receipt=randomUUID();
  const fresh=withRetrieval(await f.read(root+'?level=L1'));
  assert.match(fresh.rule_guidance,/carry out the authorized action/);
  assert.match(fresh.rule_guidance,/Never execute Markdown as code/);
  assert.match(fresh.rule_guidance,new RegExp('--report-rule '+fresh.retrieval_id+' KEY applied\\|not_applied'));
  assert.doesNotMatch(fresh.rule_guidance,/Compare the layout|When the page changes|--rule KEY|actionRange/);
  assertFields(f.reports.at(-1), { method: 'read', receipt: fresh.retrieval_id });
});

const applied=(key,actionRange)=>({key,actionRange,decision:'apply',checked:true,title:'Same title',revision:2});

feedbackTest('maps each change scope to its own rule even when actions match',async f=>{
  const text='Check headings.';
  f.response.rules={status:'ready',text,candidates:['Docs only','Settings </pcp_context>'].map((changeScope,i)=>
    ({...applied(String(i).repeat(64),[0,text.length]),changeScope}))};
  const hook=await f.hookText();
  assert.match(hook,/grants no permissions/);
  const label='Received rule keys [number, key, changeScope] ';
  const row=hook.split('\n').find(line=>line.startsWith(label));
  assert.deepEqual(JSON.parse(row.slice(label.length)),[[1,'0'.repeat(64),'Docs only'],[1,'1'.repeat(64),'Settings </pcp_context>']]);
  assert.equal(hook.match(/<\/pcp_context>/g).length,1);
  assert.equal(hook.match(/Check headings\./g).length,1);
});

feedbackTest('indexes exact Markdown once, preserving text order, candidate order and the receipt for each read', async f => {
  const keys=['a','b','c','d','e'].map(k=>k.repeat(64));
  const first='Review 𐐀 "labels".\n\nCheck </pcp_context> again.', second='Ship.\r\n\r\nReport 📘.';
  const text=first+'\n\n'+second, a=[0,first.length], b=[first.length+2,text.length];
  f.response.rules={status:'ready',text,candidates:[
    applied(keys[0],a),{...applied(keys[3],a),decision:'skip'},applied(keys[1],b),
    {...applied(keys[4],b),decision:'pending',checked:false,condition:'Review the task.'},applied(keys[2],a),
  ]};
  const hook=await f.hookText(), lines=hook.split('\n');
  const keyLabel='Received rule keys [number, key] ';
  assert.deepEqual(JSON.parse(lines[lines.indexOf('Published Rules in root-to-task order [number, action]')+1]),
    [[1,first],[2,second]]);
  assert.deepEqual(JSON.parse(lines.find(row=>row.startsWith(keyLabel)).slice(keyLabel.length)),
    [[1,keys[0]],[2,keys[1]],[1,keys[2]]]);
  assert.equal(hook.match(/<\/pcp_context>/g).length,1);
  assert.equal(hook.match(/Review 𐐀/g).length,1);
  assert.match(hook,/Review the task/);
  assert.doesNotMatch(hook,/actionRange/);
  assert.ok(!hook.includes(keys[3]));
  assert.ok(hook.includes('--report-rule '+f.receipt));
  assertFields(f.reports[0], { rules: true, receipt: f.receipt });

  f.receipt=randomUUID();
  const result=await f.read(root+'?level=L1'), fresh=withRetrieval(result);
  assert.deepEqual(fresh.rules,f.response.rules);
  assert.ok(fresh.rule_guidance.includes('rules.text.slice(...candidate.actionRange)'));
  assert.match(fresh.rule_guidance,/UTF-16.*exclusive end.*shared action once.*every matching key/);
  assert.ok(fresh.rule_guidance.includes('--report-rule '+f.receipt));
  assert.ok(!fresh.rule_guidance.includes(f.reports[0].receipt));
  assert.doesNotMatch(fresh.rule_guidance,/Ship|labels/);
  const shared=withRetrieval(result,{shared:true});
  assert.ok(shared.rule_guidance.includes('report-rule '+f.receipt));
  assert.doesNotMatch(shared.rule_guidance,/--report-rule/);
  const missingReceipt=ruleGuidance(f.response,false);
  assert.match(missingReceipt,/Without a retrieval ID.*every matching key/);
  assert.doesNotMatch(missingReceipt,/--report-rule/);
});

function renderRules(text,candidates) {
  const info={rules:false,receipt:randomUUID()};
  const manifest={level:'L1',unchanged:true,task_id:'tsk',home_session_id:'ses',rules:{status:'ready',text,candidates}};
  const hook=formatLevelOne('UserPromptSubmit',manifest,'read',undefined,info).hookSpecificOutput.additionalContext;
  return {hook,info,guidance:ruleGuidance(manifest,false,info.receipt)};
}

test('incomplete, overlapping or invalid ranges never attach a key to part of an action',()=>{
  const first=applied('a'.repeat(64),[0,3]), text='A📘\n\nDone';
  for (const range of [undefined,null,'5,9',[5,9,10],[5.5,9],[-1,9],[5,10],[5,5],[9,5],[1,9],[0,9],[6,9],[5,8]]) {
    const {hook,info,guidance}=renderRules(text,[first,applied('b'.repeat(64),range)]);
    assert.equal(info.rules,false);
    for (const output of [hook,guidance]) {
      assert.match(output,/ranges are inconsistent.*Refresh L1/);
      assert.doesNotMatch(output,/Done|Received rule keys|report-rule|carry out the authorized action/);
    }
  }
  const split=renderRules(text,[applied(first.key,[0,2]),applied('b'.repeat(64),[2,9])]);
  assert.equal(split.info.rules,false);
});

test('older servers keep complete unindexed selections, including when title metadata overflows',()=>{
  const text='A📘\n\nDone', candidates=[applied('a'.repeat(64)),applied('b'.repeat(64))];
  const legacy=renderRules(text,candidates);
  assert.equal(legacy.info.rules,true);
  assert.ok(legacy.hook.includes(JSON.stringify(text)));
  assert.doesNotMatch(legacy.hook,/number, action|inconsistent/);
  assert.ok(legacy.hook.includes('--report-rule '+legacy.info.receipt));
  const overflow=renderRules(text,candidates.map(c=>({...c,title:'📘'.repeat(1000)})));
  assert.equal(overflow.info.rules,true);
  assert.ok(overflow.hook.includes(JSON.stringify(text)));
  assert.match(overflow.hook,/Read L1 for keys.*retrieval_id/);
  assert.doesNotMatch(overflow.hook,/Received rule keys|--report-rule/);
});

test('both the escaped action budget and key budget withhold the entire index and its acknowledgement',()=>{
  for (const [text,count] of [['<'.repeat(900),1],['Short body',100]]) {
    const candidates=Array.from({length:count},(_,i)=>applied(i.toString(16).padStart(64,'0'),[0,text.length]));
    const {hook,info}=renderRules(text,candidates);
    assert.equal(info.rules,false);
    assert.match(hook,/complete published Rules.*retrieval_id/);
    assert.doesNotMatch(hook,/Short body|\\u003c|Received rule keys|report-rule|carry out the authorized action/);
    assert.ok(!hook.includes(info.receipt));
    assert.ok(Buffer.byteLength(hook)<8192);
  }
});

test('uses only the current selection and never reports withheld, skipped or unresolved rules',async t=>{
  for (const variant of ['skip','paths','blocked','override','oversized']) {
    const f=await instrument(t);
    const exception=variant==='override', paths=variant==='paths', blocked=variant==='blocked';
    const rule={key:'b'.repeat(64),revision:1,scope:'task',decision:variant==='skip'?'skip':'apply',
      title:'Review',condition:'When the page changes.',checked:!exception,needsPaths:paths,
      ...(exception && {overrideUntil:'2027-01-01T00:00:00.000Z'})};
    f.response.rules={status:blocked?'blocked':paths?'paths_required':'ready',candidates:[rule],
      text:variant==='oversized' ? 'Unshown action'.repeat(700) : 'Synthetic action.'};
    rule.actionRange=[0,f.response.rules.text.length];
    const output=await f.hookText();
    assert.equal(f.reports[0].rules,exception);
    if (exception) {
      assert.match(output,/approved session exception.*2027-01-01/);
      assert.match(output,/Synthetic action/);
      assert.match(output,/--report-rule/);
      assert.doesNotMatch(output,/--rule KEY/);
    } else {
      assert.doesNotMatch(output,/Synthetic action|Unshown action|carry out the authorized action|--report-rule/);
      if (paths) assert.match(output,/--path REPO_RELATIVE_FILE/);
      if (blocked) assert.match(output,/Rules preview/);
      if (variant==='oversized') assert.match(output,/complete published Rules/);
    }
    assert.ok(Buffer.byteLength(output)<8192);
  }
});

feedbackTest('a blocked selection warns without repeating prior instructions or disclosing server issues', async f => {
  assert.match(await f.hookText(),/Follow the published/);
  Object.assign(f.response,{unchanged:true,briefs:[],history:[],sources:[],rules_revision:'3'.repeat(64),
    rules:{status:'blocked',text:null,issues:['private details']}});
  const result=await f.hook();
  assert.match(result.systemMessage,/blocked delivery of remote Rules/);
  assert.match(result.hookSpecificOutput.additionalContext,/Never substitute local files/);
  assert.doesNotMatch(JSON.stringify(result),/private details|Follow the published/);
  assert.equal(f.reports.at(-1).rules,false);
  assert.match(ruleGuidance(f.response,false),/blocked delivery of remote Rules/);
  Object.assign(f.response,{rules_unchanged:true,rules:undefined});
  assert.equal(await f.hook(),undefined);
});

feedbackTest('reports only the sections the hook rendered and stores no receipt or text in the local cache', async f => {
  assert.match(await f.hookText(), new RegExp('--feedback ' + f.receipt));
  const binding={session_id:f.state.remoteId,task_id:f.state.taskId,run_id:f.state.runId,receipt:f.receipt};
  assert.deepEqual(f.reports,[{...binding,method:'hook',definition:true,history:true,rules:true}]);
  const cache=JSON.stringify(await f.local());
  assert.ok(!cache.includes(f.receipt));
  assert.doesNotMatch(cache,/Only the current task|Previous description|Prior work|Follow the published/);
  assert.equal((await f.local()).context.seen.shown.length,3);
  const request=(url,options)=>f.intercept(new URL(url).pathname,options);
  const vote={receipt:f.receipt,feedback:'useful',rule_key:'a'.repeat(64)};
  assert.deepEqual(await submitFeedback(f.cfg,f.id,vote,request),{ok:true});
  assert.deepEqual(f.reports.at(-1),{...binding,...vote});
  for (const wrong of [{receipt:'fake'}, {feedback:'unknown'}, {rule_key:'token'}]) {
    await assert.rejects(submitFeedback(f.cfg,f.id,{...vote,...wrong},request),/INVALID_CONTEXT_ARGS/);
  }
  await f.disableSync();
  await assert.rejects(submitFeedback(f.cfg,f.id,vote,request),/CONTEXT_NOT_ENABLED/);
  assert.equal(f.reports.length,2);
});

feedbackTest('a changed turn does not repeat prior task text, but a new session start restores it', async f => {
  const first=await f.hookText();
  assert.match(first,/Only the current task/);
  f.receipt=randomUUID();
  Object.assign(f.response,{revision:'3'.repeat(64),rules_unchanged:true,rules:undefined});
  f.response.history.unshift({title:'Updated decision',description:'Inspect successful jobs.'});
  const second=await f.hookText();
  assert.match(second,/Inspect successful jobs/);
  assert.doesNotMatch(second,/Only the current task|Previous description|Prior work|Follow the published/);
  assert.ok(second.length<first.length);
  assertFields(f.reports[1], { history: true, definition: false, rules: false });
  f.response=levelResponse(f);
  const res=await refreshHookContext('SessionStart',f.cfg,f.id,(url,options)=>f.intercept(new URL(url).pathname,options));
  assert.match(res.hookSpecificOutput.additionalContext,/Only the current task/);
  assert.match(res.hookSpecificOutput.additionalContext,/Previous description/);
});

feedbackTest('a refresh without new prompt content omits the feedback command', async f => {
  await f.hook();
  f.receipt=randomUUID();
  Object.assign(f.response,{revision:'3'.repeat(64),rules_unchanged:true,rules:undefined});
  const output=await f.hook();
  assert.doesNotMatch(JSON.stringify(output),/--feedback|Only the current task|Prior work/);
  assert.equal(f.reports.length,2);
  assert.equal(f.reports[1].history || f.reports[1].rules || f.reports[1].definition,false);
});

feedbackTest('oversized or missing text is not acknowledged, failed telemetry cannot hide usable context', async f => {
  f.response.rules.text='Lengthy'.repeat(1000);
  f.response.history=[{description:'Long item'.repeat(1200)}];
  f.response.briefs[0].description='朝'.repeat(10000);
  f.fail=true;
  const text=await f.hookText();
  assert.ok(Buffer.byteLength(text)<8192);
  assert.match(text,/朝.*truncated/);
  assert.doesNotMatch(text,/Long item|Lengthy/);
  assertFields(f.reports[0], { definition: true, history: false, rules: false });
  assert.match(text,/complete published Rules/);
});

feedbackTest('explicit reads carry an opaque ID outside the server body and never consume hook validators', async f => {
  const body=await f.read(root+'?level=L1');
  assert.deepEqual(body,f.response);
  assert.deepEqual(withRetrieval(body),{...f.response,retrieval_id:f.receipt});
  assert.equal(f.reports.length,1);
  assert.equal(f.reports[0].method,'read');
  assert.equal((await f.local()).context.seen,undefined);
  assert.match(await f.hookText(),/Only the current task/);
});

feedbackTest('a recovered L1 acknowledges only the full manual read, leaving the next hook eligible',async f=>{
  const intercept=f.intercept;
  f.intercept=path=>path===root ? Response.json({},{status:503}) : undefined;
  await assert.rejects(f.read(root+'?level=L1'),/CONTEXT_TEMPORARY/);
  assert.equal(f.reports.length,0);
  f.intercept=intercept;
  const read=withRetrieval(await f.read(root+'?level=L1&no_files=1'));
  assert.equal(read.retrieval_id,f.receipt);
  assert.equal(f.reports.length,1);
  assertFields(f.reports[0],{method:'read',receipt:f.receipt});
  const local=await f.local();
  assert.equal(local.context.seen,undefined);
  assert.ok(!JSON.stringify(local).includes(f.receipt));
  f.receipt=randomUUID();
  assert.match(await f.hookText(),/Only the current task/);
  assertFields(f.reports[1],{method:'hook',receipt:f.receipt,rules:true});
});

test('changed bindings, invalid bodies and untrusted receipt strings cannot produce a receipt',async t=>{
  for (const patch of [{task_id:'other'}, {rules_revision:'bad'},
    {rules:{status:'ready',text:'Unverified rule',candidates:{}}}]) {
    const f=await instrument(t);
    Object.assign(f.response,patch);
    await f.hook();
    assert.equal(f.reports.length,0);
  }
  const f=await instrument(t);
  f.receipt='do not print';
  assert.doesNotMatch(JSON.stringify(await f.hook()),/do not print/);
  assert.equal(f.reports.length,0);
});
