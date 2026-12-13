import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

const base = process.env.PCP_TEST_DATABASE_URL;
const url = base && /test/i.test(new URL(base).pathname) ? new URL(base) : null;
const token = 'pcpi_'+'a'.repeat(64);
const identity = () => ({native_id:randomUUID(),run_id:randomUUID()});
type Agent = ReturnType<typeof identity>;
type Assignment = Agent & {session_id:string;task_id:string};
function request(body:object, credential=token) {
  return new NextRequest('https://pcp.test/api/v1/plugin',{method:'POST',body:JSON.stringify(body),
    headers:{authorization:`Bearer ${credential}`,'content-type':'application/json'}});
}

describe.skipIf(!url)('dedicated delegations (PostgreSQL)',()=>{
  let raw:ReturnType<typeof postgres>;
  let lifecycle:typeof import('../src/app/api/v1/plugin/lifecycle/route');
  let complete:typeof import('../src/app/api/v1/plugin/delegations/complete/route');
  let sync:typeof import('../src/app/api/v1/plugin/sync/route');
  beforeAll(async()=>{
    const admin=postgres(base!,{max:1});
    const name='pcp_test_delegations_'+randomUUID().replaceAll('-','');
    await admin`CREATE DATABASE ${admin(name)}`;
    await admin.end();
    url!.pathname='/'+name;
    process.env.DATABASE_URL=url!.toString();
    raw=postgres(url!.toString(),{onnotice:()=>{}});
    execFileSync('node',['scripts/deploy-init.js'],{env:{...process.env,PCP_ADMIN_TOKEN:'x'.repeat(40)},stdio:'pipe'});
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES
      ('owner','https://id.test','one','Owner'),('other','https://id.test','two','Other')`;
    await raw`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
      VALUES ('pin_worker','owner','desktop','Desktop',${createHash('sha256').update(token).digest('hex')},
      ${raw.json({schema_version:1,sync_enabled:true,poll_seconds:30})},now()+interval '1 day')`;
    lifecycle=await import('../src/app/api/v1/plugin/lifecycle/route');
    complete=await import('../src/app/api/v1/plugin/delegations/complete/route');
    sync=await import('../src/app/api/v1/plugin/sync/route');
  },30000);
  afterAll(async()=>{await raw?.end();});

  async function start(agent:Agent=identity(), parent?:Agent):Promise<Assignment> {
    const {native_id,run_id}=agent;
    const response=await lifecycle.POST(request({native_id,run_id,action:'start',title:'Verify assigned work',parent_native_id:parent?.native_id}));
    const result=await response.json();
    expect(response.status,JSON.stringify(result)).toBe(200);
    return {native_id,run_id,session_id:result.session_id,task_id:result.task_id};
  }
  const signal=(parent:Agent,child:Assignment)=>({action:'assignment_completed',native_id:parent.native_id,
    run_id:parent.run_id,task_id:child.task_id,child_session_id:child.session_id,completion_id:randomUUID(),completed_at:new Date().toISOString()});
  const send=(body:object)=>complete.POST(request(body));
  const upload=(worker:Agent,time:string,role='assistant',id:string=randomUUID())=>sync.POST(request({
    native_id:worker.native_id,run_id:worker.run_id,fingerprint:'a'.repeat(64),
    messages:[{external_id:id,role,content:'Execution',provider_timestamp:time}]}));
  const state=async(child:Assignment)=>(await raw`SELECT t.completed,s.archived FROM tasks t JOIN sessions s ON t.id=s.task_id
    WHERE t.id=${child.task_id} AND s.id=${child.session_id}`)[0];
  const open={completed:false,archived:false},closed={completed:true,archived:true};

  it('reuses the provisional task on parallel retries and migration replay',async()=>{
    const p=identity(),c=identity();
    const [a,b]=await Promise.all([start(c,p),start(c,p)]);
    expect(a).toEqual(b);
    expect(await raw`SELECT creator_id,task_id FROM task_delegations WHERE child_id=${a.session_id}`)
      .toEqual([{creator_id:null,task_id:a.task_id}]);
    const parent=await start(p);
    expect(await start(c,p)).toEqual(a);
    await raw.unsafe(readFileSync('drizzle/041_task_delegations.sql','utf8'));
    expect(await raw`SELECT d.creator_id,t.parent_id FROM task_delegations d JOIN tasks t ON t.id=d.task_id
      WHERE d.child_id=${a.session_id}`).toEqual([{creator_id:parent.session_id,parent_id:parent.task_id}]);
    expect(await raw`SELECT id FROM tasks WHERE external_key LIKE ${'%'+c.native_id}`).toHaveLength(1);
    expect(await raw`SELECT id FROM events WHERE action='delegation.created' AND session_id=${parent.session_id}`).toHaveLength(1);
  });

  it('only lets the creating writer complete once, leaving siblings and manual tasks open',async()=>{
    const parent=await start(),a=await start(identity(),parent),b=await start(identity(),parent);
    const nested=await start(identity(),a);
    await raw`INSERT INTO tasks(id,title,parent_id,owner_user_id) VALUES('manual','Review',${a.task_id},'owner')`;
    const done=signal(parent,a);
    expect((await send({...done,action:'cancelled'})).status).toBe(400);
    expect((await send({...done,topic_id:'no'})).status).toBe(400);
    expect((await send({...done,run_id:randomUUID()})).status).toBe(409);
    expect((await send(signal(b,a))).status).toBe(403);
    expect((await send(signal(parent,nested))).status).toBe(403);
    expect((await send({...done,task_id:b.task_id})).status).toBe(403);
    expect((await send({...done,task_id:'tsk_manual'})).status).toBe(403);
    expect(await state(a)).toEqual(open);
    const results=await Promise.all([send(done),send(done)]);
    expect(await Promise.all(results.map(r=>r.json()))).toEqual(expect.arrayContaining([
      {replayed:false,archived:2},{replayed:true}]));
    expect(await state(parent)).toEqual(open);
    expect(await state(a)).toEqual(closed);
    expect(await state(nested)).toEqual(closed);
    expect(await state(b)).toEqual(open);
    expect(await raw`SELECT completed FROM tasks WHERE id='manual'`).toEqual([{completed:false}]);
    const audit=await raw`SELECT session_id,actor,details_json FROM events WHERE action='delegation.completed' AND session_id=${parent.session_id}`;
    expect(audit).toMatchObject([{session_id:parent.session_id,actor:'plugin:pin_worker',details_json:{completion_id:done.completion_id,task_id:a.task_id}}]);
    expect((await send({...signal(parent,b),completion_id:done.completion_id})).status).toBe(409);
    const {listBoard}=await import('../src/lib/task-views');
    const board=await listBoard({kind:'user',isAdmin:false,userId:'owner',displayName:'Owner'});
    expect(board.tasks.find(t=>t.id===a.task_id)).toMatchObject({completed:true,parent_id:parent.task_id});
    expect(board.tasks.find(t=>t.id===b.task_id)).toMatchObject({completed:false,parent_id:parent.task_id});
  });

  it('does not take over pre-existing, reassigned, moved, or differently owned work',async()=>{
    const p=await start(),existing=await start();
    await raw`UPDATE tasks SET parent_id=${p.task_id} WHERE id=${existing.task_id}`;
    await start(existing,p);
    expect((await send(signal(p,existing))).status).toBe(403);
    const pending=identity(),child=await start(identity(),pending);
    await raw`UPDATE tasks SET parent_id=${existing.task_id} WHERE id=${child.task_id}`;
    const late=await start(pending);
    expect((await send(signal(late,child))).status).toBe(403);
    expect(await raw`SELECT parent_id FROM tasks WHERE id=${child.task_id}`).toEqual([{parent_id:existing.task_id}]);
    const a=await start(identity(),p),b=await start(identity(),p),c=await start(identity(),p);
    await raw`UPDATE tasks SET parent_id=NULL WHERE id=${a.task_id}`;
    await raw`UPDATE tasks SET owner_user_id='other' WHERE id=${b.task_id}`;
    await raw`UPDATE sessions SET task_id=${existing.task_id} WHERE id=${c.session_id}`;
    for(const target of [a,b,c]) expect((await send(signal(p,target))).status).toBe(409);
    expect(await raw`SELECT id FROM tasks WHERE completed AND id IN ${raw([a.task_id,b.task_id,c.task_id])}`).toHaveLength(0);
  });

  it('never treats end or expiry as completion and rejects stale signals and retired writers',async()=>{
    const p=await start(),a=await start(identity(),p),done=signal(p,a);
    expect((await upload(a,new Date(Date.parse(done.completed_at)+1).toISOString())).status).toBe(200);
    expect(await (await send(done)).json()).toMatchObject({code:'STALE_DELEGATION_COMPLETION'});
    expect((await lifecycle.POST(request({action:'end',native_id:a.native_id,run_id:a.run_id}))).status).toBe(200);
    await raw`UPDATE session_writer_locks SET expires_at=now()-interval '1 minute' WHERE session_id=${p.session_id}`;
    expect(await (await send(signal(p,a))).json()).toMatchObject({code:'SESSION_LOCK_REQUIRED'});
    expect(await state(a)).toEqual(open);
  });

  it('requires the original writer for reopening and preserves the completion receipt',async()=>{
    const p=await start(),worker=await start(identity(),p),done=signal(p,worker);
    expect((await complete.POST(request(done,'pcpi_'+'c'.repeat(64)))).status).toBe(401);
    expect((await send(done)).status).toBe(200);
    const later=new Date().toISOString();
    expect((await upload({...worker,run_id:randomUUID()},later)).status).toBe(409);
    const {mergeSessionMessages}=await import('../src/lib/sync-store');
    expect(await mergeSessionMessages(worker.session_id,[],'desktop','plugin:pin_worker')).toMatchObject({code:'SESSION_ARCHIVED'});
    expect(await state(worker)).toEqual(closed);
    expect((await upload(worker,later,'user')).status).toBe(200);
    expect(await (await send(done)).json()).toEqual({replayed:true});
    expect(await state(worker)).toEqual(open);
    expect(await raw`SELECT completion_id,archived_at FROM task_delegations WHERE child_id=${worker.session_id}`)
      .toEqual([{completion_id:done.completion_id,archived_at:null}]);
  });

  it('keeps late and duplicate uploads archived; new execution restores just the worker and task path',async()=>{
    const p=await start(),a=await start(identity(),p),worker=await start(identity(),a),peer=await start(identity(),a);
    const done=signal(p,a);
    expect((await send(done)).status).toBe(200);
    expect(await start(worker,a)).toEqual(worker);
    expect((await lifecycle.POST(request({action:'heartbeat',native_id:worker.native_id,run_id:worker.run_id}))).status).toBe(200);
    expect(await state(worker)).toEqual(closed);
    await raw`INSERT INTO task_context_grants(token_hash,instance_id,session_id,run_id,scope_hash,expires_at)
      VALUES('still-valid','pin_worker',${p.session_id},${p.run_id},'test',now()+interval '1 hour')`;
    const later=new Date().toISOString();
    expect((await upload(worker,done.completed_at,'user','old')).status).toBe(200);
    expect((await upload(worker,later,'system')).status).toBe(200);
    expect(await (await upload(worker,later,'user','old')).json()).toMatchObject({appended:0});
    expect(await state(worker)).toEqual(closed);
    expect(await raw`SELECT 1 FROM task_context_grants WHERE token_hash='still-valid'`).toHaveLength(1);
    expect(await (await upload(worker,later,'tool')).json()).toMatchObject({appended:1});
    expect(await state(worker)).toEqual(open);
    expect(await state(a)).toEqual({completed:false,archived:true});
    expect(await state(peer)).toEqual(closed);
    expect(await (await send(done)).json()).toEqual({replayed:true});
    expect((await send(signal(p,a))).status).toBe(409);
    expect(await state(worker)).toEqual(open);
    expect(await raw`SELECT id FROM events WHERE action='delegation.reopened' AND session_id=${worker.session_id}`).toHaveLength(1);
  });
});
