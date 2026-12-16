import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import postgres from 'postgres';

const base = process.env.PCP_TEST_DATABASE_URL;
const url = base && new URL(base);
const enabled = url && /test/i.test(url.pathname) && (['localhost','127.0.0.1','[::1]'].includes(url.hostname)
  || /^pcp-dbtest-\d+-\d+-db$/.test(url.hostname));
const hash = (s:string) => createHash('sha256').update(s).digest('hex');
const token = (id:string) => `pcpi_${hash(id)}`;
const identity = () => ({native_id:randomUUID(),run_id:randomUUID()});
const migration = readFileSync('drizzle/042_session_bindings.sql','utf8');

describe.skipIf(!enabled)('immutable native thread registration (PostgreSQL)',()=>{
  let raw:ReturnType<typeof postgres>;
  let lifecycle:typeof import('../src/app/api/v1/plugin/lifecycle/route');
  let sync:typeof import('../src/app/api/v1/plugin/sync/route');
  const duplicate = randomUUID();
  const request = (id:string,body:object) => new NextRequest('https://pcp.test/api/v1/plugin/lifecycle',{
    method:'POST',headers:{authorization:`Bearer ${token(id)}`,'content-type':'application/json'},body:JSON.stringify(body),
  });
  const start = (id:string,body:object) => lifecycle.POST(request(id,{action:'start',title:'Check device binding',...body}));
  const upload = (id:string,body:object) => sync.POST(request(id,{fingerprint:'a'.repeat(64),messages:[],...body}));
  async function device(id:string,label=id,owner='u') {
    await raw`INSERT INTO plugin_instances(id,device_id,owner_user_id,label,token_hash,desired_config,credential_expires_at)
      VALUES(${id},${label},${owner},${label},${hash(token(id))},'{"schema_version":1,"sync_enabled":true,"poll_seconds":30}',now()+interval '1 day')`;
  }
  beforeAll(async()=>{
    if (!url || !enabled) throw new Error('Cannot run binding tests: database setup requires local PostgreSQL');
    const admin=postgres(url.toString(),{max:1});
    const name='pcp_test_binding_'+randomUUID().replaceAll('-','');
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    await admin.end();
    url.pathname='/'+name;
    process.env.DATABASE_URL=url.toString();
    raw=postgres(url.toString(),{onnotice:()=>{}});
    execFileSync('node',['scripts/deploy-init.js'],{env:{...process.env,PCP_ADMIN_TOKEN:'x'.repeat(40)},stdio:'pipe'});
    // Recreate the pre-042 state in this disposable database even after the
    // shared bootstrap starts installing the guard automatically.
    await raw`DROP TRIGGER IF EXISTS pcp_session_binding_guard ON sessions`;
    await raw`DELETE FROM schema_migrations WHERE version='042_session_bindings'`;
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES ('u','test','u','User'),('v','test','v','Other')`;
    for(const id of ['a','b','c','old1','old2']) await device(id);
    await device('other','other','v');
    for(const id of ['old1','old2']) {
      const key=`${id}:codex:${id==='old1' ? duplicate.toUpperCase() : duplicate}`;
      await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES(${id},${id},'u')`;
      await raw`INSERT INTO sessions(id,title,task_id,owner_user_id,agent_name,device_id,external_key)
        VALUES(${id},${id},${id},'u','codex',${id},${key})`;
      await raw`INSERT INTO connection_sessions(instance_id,session_id,purpose,local_key) VALUES(${id},${id},'upload',${key})`;
      await raw`INSERT INTO messages(id,session_id,role,ordinal,content,observed_at) VALUES(${id},${id},'user',1,${id},now())`;
    }
    const rollback = new Error('test migration rollback');
    await expect(raw.begin(async tx=>{
      await tx.unsafe(migration);
      throw rollback;
    })).rejects.toBe(rollback);
    expect(await raw`SELECT version FROM schema_migrations WHERE version='042_session_bindings'`).toHaveLength(0);
    expect(await raw`SELECT 1 FROM pg_trigger WHERE tgname='pcp_session_binding_guard'`).toHaveLength(0);
    for(let i=0;i<2;i++) await raw.unsafe(migration);
    lifecycle=await import('../src/app/api/v1/plugin/lifecycle/route');
    sync=await import('../src/app/api/v1/plugin/sync/route');
  },30000);
  afterAll(async()=>{await raw?.end();});
  it('preserves both historical writers and transcripts but blocks a third copy and identity edits',async()=>{
    for(const id of ['old1','old2']) {
      const run={native_id:duplicate,run_id:randomUUID()};
      expect(await (await start(id,run)).json()).toMatchObject({session_id:id,task_id:id});
      expect(await raw`SELECT ordinal,content FROM messages WHERE session_id=${id}`).toEqual([{ordinal:1,content:id}]);
    }
    expect(await (await start('a',{...identity(),native_id:duplicate})).json()).toMatchObject({code:'NATIVE_THREAD_ALREADY_BOUND'});
    await expect(raw`UPDATE sessions SET device_id='a' WHERE id='old1'`).rejects.toThrow('immutable');
    await expect(raw`UPDATE sessions SET agent_name='claude' WHERE id='old1'`).rejects.toThrow('immutable');
    await expect(raw`UPDATE sessions SET external_key=NULL WHERE id='old1'`).rejects.toThrow('immutable');
    await expect(raw`INSERT INTO sessions(id,title,owner_user_id,device_id,agent_name,external_key)
      VALUES('copy','Copy','u','a','codex',${`a:codex:${duplicate}`})`).rejects.toThrow('NATIVE_THREAD_ALREADY_BOUND');
  });
  it('serializes competing sync registrations per owner and agent, including UUID case variants',async()=>{
    const native_id=randomUUID();
    const send=(id:string,native:string=native_id)=>upload(id,{native_id:native,title:'Verify simultaneous uploads'});
    const results=await Promise.all([send('a'),send('b',native_id.toUpperCase())]);
    expect(results.map(r=>r.status).sort()).toEqual([200,409]);
    expect(await raw`SELECT id FROM sessions WHERE lower(external_key) LIKE ${'%:'+native_id}`).toHaveLength(1);
    expect(await raw`SELECT id FROM tasks WHERE lower(external_key) LIKE ${'%:'+native_id}`).toHaveLength(1);
    expect((await send('other')).status).toBe(200);
    expect((await start('c',{...identity(),native_id,adapter:'claude'})).status).toBe(200);
    await raw`UPDATE sessions SET archived=true WHERE owner_user_id='u' AND external_key LIKE ${'%:codex:'+native_id}`;
    expect((await send('c')).status).toBe(409);
  });
  it('continues once on the source task with independent grants, history and writer',async()=>{
    const original=identity();
    const source=await (await start('a',original)).json();
    const messages=[{role:'user',content:'Source history',external_id:'source'}];
    expect((await upload('a',{...original,messages})).status).toBe(200);
    const launch={...identity(),resume_from:source.session_id,expected_parent:source.task_id};
    const before=await raw`SELECT id,title,parent_id FROM tasks ORDER BY id`;
    expect((await start('other',launch)).status).toBe(404);
    expect((await start('b',{...launch,native_id:original.native_id})).status).toBe(409);
    const [first,retry]=await Promise.all([start('b',launch),start('b',launch)]);
    expect([first.status,retry.status]).toEqual([200,200]);
    const next=await first.json();
    expect(next.task_id).toBe(source.task_id);
    expect(next.session_id).not.toBe(source.session_id);
    expect((await retry.json()).session_id).toBe(next.session_id);
    expect(await raw`SELECT id,title,parent_id FROM tasks ORDER BY id`).toEqual(before);
    expect(await raw`SELECT source_id,parent_id FROM session_continuations WHERE destination_id=${next.session_id}`)
      .toEqual([{source_id:source.session_id,parent_id:source.task_id}]);
    expect(await raw`SELECT id FROM messages WHERE session_id=${next.session_id}`).toHaveLength(0);
    expect(await raw`SELECT child_id FROM session_spawns WHERE child_id=${next.session_id}`).toHaveLength(0);
    expect(await raw`SELECT 1 FROM connection_sessions WHERE instance_id='b' AND session_id=${source.session_id}`).toHaveLength(0);
    const { contextScope, contextManifest } = await import('../src/lib/task-context');
    const { db } = await import('../src/lib/db');
    const { pluginInstances } = await import('../src/lib/schema');
    const { eq } = await import('drizzle-orm');
    const [device] = await db.select().from(pluginInstances).where(eq(pluginInstances.id,'b'));
    await raw`INSERT INTO task_context_policies(task_id,owner_user_id,enabled) VALUES(${source.task_id},'u',false)`;
    const scope = await contextScope(device,next.session_id,launch.run_id);
    expect(scope?.sources.map(s=>s.id)).toEqual([source.session_id]);
    expect(scope?.ancestors.map(t=>t.id)).toEqual([source.task_id]);
    expect((await contextManifest(scope!)).continuation?.source_id).toBe(source.session_id);
    expect((await start('b',{...launch,expected_parent:'tsk_changed'})).status).toBe(409);
    expect((await start('b',{...launch,resume_from:'ses_wrong'})).status).toBe(409);
    expect((await start('b',{native_id:launch.native_id,run_id:launch.run_id,parent_native_id:original.native_id})).status).toBe(409);
    expect((await upload('b',{...original,messages})).status).toBe(409);
    expect((await upload('b',{native_id:launch.native_id,run_id:original.run_id,messages})).status).toBe(409);
    expect((await upload('a',{...original,messages})).status).toBe(200);
    const alternate=await start('c',{...launch,...identity(),adapter:'claude'});
    expect((await alternate.json()).task_id).toBe(source.task_id);
  });
  it('requires owner verification and revocation for same-device recovery and never transfers a lease',async()=>{
    const {db}=await import('../src/lib/db');
    const {authenticatePlugin}=await import('../src/lib/plugin-auth');
    const {resolveLifecycleSession}=await import('../src/lib/session-lifecycle');
    const {recoverSessionBinding}=await import('../src/lib/session-binding-recovery');
    await device('old','workstation');
    await device('new','workstation');
    const original=identity();
    const stale=await authenticatePlugin(request('old',original));
    const source=await (await start('old',original)).json();
    const next={...original,run_id:randomUUID()};
    const recover=(userId='u')=>db.transaction(tx=>recoverSessionBinding(tx,
      {kind:'user',userId,displayName:'Test',isAdmin:false},source.session_id,'new'));
    expect((await start('new',next)).status).toBe(403);
    await raw`INSERT INTO plugin_bind_requests(id,device_id,label,plugin_version,platform,instance_id,owner_user_id,
      code_hash,poll_hash,credential_hash,approved_at,claimed_at,expires_at)
      VALUES('verify','workstation','New','test','linux','new','u','test','poll',${hash(token('new'))},now(),now(),now()+interval '5 min')`;
    await expect(recover()).rejects.toMatchObject({code:'DEVICE_RECOVERY_NOT_VERIFIED'});
    await raw`UPDATE plugin_instances SET revoked=true WHERE id='old'`;
    await expect(db.transaction(tx=>resolveLifecycleSession(tx,stale!,original,true)))
      .rejects.toMatchObject({code:'INSTANCE_CREDENTIAL_REJECTED'});
    expect((await start('old',original)).status).toBe(401);
    expect((await start('new',next)).status).toBe(403);
    await expect(recover('v')).rejects.toMatchObject({code:'DEVICE_RECOVERY_NOT_VERIFIED'});
    await raw`UPDATE plugin_bind_requests SET claimed_at=NULL WHERE id='verify'`;
    await expect(recover()).rejects.toMatchObject({code:'DEVICE_RECOVERY_NOT_VERIFIED'});
    await raw`UPDATE plugin_bind_requests SET claimed_at=now() WHERE id='verify'`;
    await recover();
    expect(await raw`SELECT actor FROM events WHERE action='session.binding_recovered'`).toEqual([{actor:'human:u'}]);
    expect((await (await start('new',next)).json()).code).toBe('SESSION_LOCKED');
    expect((await upload('new',original)).status).toBe(409);
    await raw`UPDATE session_writer_locks SET expires_at=now()-interval '1 second' WHERE session_id=${source.session_id}`;
    expect(await (await start('new',next)).json()).toMatchObject({session_id:source.session_id,task_id:source.task_id});
    expect((await upload('new',next)).status).toBe(200);
    expect(await raw`SELECT ended_at IS NOT NULL AS retired FROM session_writer_runs WHERE session_id=${source.session_id}
      AND owner_key='plugin:old'`).toEqual([{retired:true}]);
  });
  it('restores a moved thread only inside its new explicit task boundary', async () => {
    const original=identity();
    const source=await (await start('a',original)).json();
    expect((await upload('a',{...original,messages:[
      {role:'user',content:'History from a separate project',external_id:'old-project'},
    ]})).status).toBe(200);
    const launch={...identity(),resume_from:source.session_id,expected_parent:source.task_id};
    const target=await (await start('b',launch)).json();
    await raw`INSERT INTO tasks(id,title,parent_id,owner_user_id) VALUES
      ('isolated-root','Parent',NULL,'u'),('isolated-home','Home','isolated-root','u'),
      ('isolated-sibling','Neighbor','isolated-root','u')`;
    await raw`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('isolated-root','u',true,'["a"]')`;
    await raw`UPDATE sessions SET task_id='isolated-home' WHERE id=${target.session_id}`;
    const { db } = await import('../src/lib/db');
    const { pluginInstances } = await import('../src/lib/schema');
    const { eq } = await import('drizzle-orm');
    const { contextScope, contextManifest } = await import('../src/lib/task-context');
    const [reader]=await db.select().from(pluginInstances).where(eq(pluginInstances.id,'b'));
    const read=()=>contextScope(reader,target.session_id,launch.run_id);
    expect(await read()).toBeNull();
    await raw`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids)
      VALUES ('isolated-home','u',true,'["a","b"]')`;
    const scope=await read();
    expect(scope?.ancestors.map(t=>t.id)).toEqual(['isolated-home']);
    expect(scope?.siblings).toEqual([]);
    const manifest=await contextManifest(scope!);
    expect(manifest.continuation).toBeUndefined();
    expect(manifest.sources.map(s=>s.id)).toEqual([target.session_id]);
    expect(manifest.briefs.map(t=>t.task_id)).toEqual(['isolated-home']);
    expect(await raw`SELECT instance_ids FROM task_context_policies WHERE task_id='isolated-root'`)
      .toEqual([{instance_ids:['a']}]);
    expect(await raw`SELECT source_id FROM session_continuations WHERE destination_id=${target.session_id}`)
      .toEqual([{source_id:source.session_id}]);
    await raw`UPDATE task_context_policies SET enabled=false, revision=revision+1 WHERE task_id='isolated-home'`;
    expect(await read()).toBeNull();
  });
});
