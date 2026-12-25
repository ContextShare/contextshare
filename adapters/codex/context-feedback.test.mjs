import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { refreshHookContext, submitFeedback, withRetrieval } from './lib/context.mjs';
import { fixture, homeBinding, levelResponse, root, write } from './context-fixture.mjs';

async function instrument(t) {
  const f=await fixture(t);
  f.grant.binding=homeBinding(f);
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

test('reports only the sections the hook rendered and stores no receipt or text in the local cache',async t=>{
  const f=await instrument(t);
  const output=await f.hook();
  assert.match(output.hookSpecificOutput.additionalContext,new RegExp('--feedback '+f.receipt));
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
  await write(f.settingsFile,{...f.settings,config:{sync_enabled:false}});
  await assert.rejects(submitFeedback(f.cfg,f.id,vote,request),/CONTEXT_NOT_ENABLED/);
  assert.equal(f.reports.length,2);
});

test('a changed turn does not repeat prior task text, but a new session start restores it',async t=>{
  const f=await instrument(t);
  const first=(await f.hook()).hookSpecificOutput.additionalContext;
  assert.match(first,/Only the current task/);
  f.receipt=randomUUID();
  Object.assign(f.response,{revision:'3'.repeat(64),rules_unchanged:true,rules:undefined});
  f.response.history.unshift({title:'Updated decision',description:'Inspect successful jobs.'});
  const second=(await f.hook()).hookSpecificOutput.additionalContext;
  assert.match(second,/Inspect successful jobs/);
  assert.doesNotMatch(second,/Only the current task|Previous description|Prior work|Follow the published/);
  assert.ok(second.length<first.length);
  assert.equal(f.reports[1].history,true);
  assert.equal(f.reports[1].definition,false);
  assert.equal(f.reports[1].rules,false);
  f.response=levelResponse(f);
  const res=await refreshHookContext('SessionStart',f.cfg,f.id,(url,options)=>f.intercept(new URL(url).pathname,options));
  assert.match(res.hookSpecificOutput.additionalContext,/Only the current task/);
  assert.match(res.hookSpecificOutput.additionalContext,/Previous description/);
});

test('a refresh without new prompt content omits the feedback command',async t=>{
  const f=await instrument(t);
  await f.hook();
  f.receipt=randomUUID();
  Object.assign(f.response,{revision:'3'.repeat(64),rules_unchanged:true,rules:undefined});
  const output=await f.hook();
  assert.doesNotMatch(JSON.stringify(output),/--feedback|Only the current task|Prior work/);
  assert.equal(f.reports.length,2);
  assert.equal(f.reports[1].history || f.reports[1].rules || f.reports[1].definition,false);
});

test('oversized or missing text is not acknowledged, failed telemetry cannot hide usable context',async t=>{
  const f=await instrument(t);
  f.response.rules.text='Lengthy'.repeat(1000);
  f.response.history=[{description:'Long item'.repeat(1200)}];
  f.response.briefs[0].description='朝'.repeat(10000);
  f.fail=true;
  const text=(await f.hook()).hookSpecificOutput.additionalContext;
  assert.ok(Buffer.byteLength(text)<8192);
  assert.match(text,/朝.*truncated/);
  assert.doesNotMatch(text,/Long item|Lengthy/);
  assert.equal(f.reports[0].definition,true);
  assert.equal(f.reports[0].history,false);
  assert.equal(f.reports[0].rules,false);
  assert.match(text,/complete published Rules/);
});

test('explicit reads carry an opaque ID outside the server body and never consume hook validators',async t=>{
  const f=await instrument(t);
  const body=await f.read(root+'?level=L1');
  assert.deepEqual(body,f.response);
  assert.deepEqual(withRetrieval(body),{...f.response,retrieval_id:f.receipt});
  assert.equal(f.reports.length,1);
  assert.equal(f.reports[0].method,'read');
  assert.equal((await f.local()).context.seen,undefined);
  assert.match((await f.hook()).hookSpecificOutput.additionalContext,/Only the current task/);
});

test('changed bindings, invalid bodies and untrusted receipt strings cannot produce a receipt',async t=>{
  for (const patch of [{task_id:'other'}, {rules_revision:'bad'}]) {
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
