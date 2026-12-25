import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const base=process.env.PCP_TEST_DATABASE_URL;
const target=base ? new URL(base) : null;
const safe=target && /test/i.test(target.pathname) && (
  ['localhost','127.0.0.1','[::1]'].includes(target.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(target.hostname)
);
const secret=()=>'pcpi_'+randomBytes(32).toString('hex');
const digest=(v:string)=>createHash('sha256').update(v).digest('hex');
const cred=secret(), foreign=secret();
const run=randomUUID(), home='work', session='writer';
const ack={method:'hook',definition:true,history:true,rules:true};
const root='https://pcp.test/api/v1/';
const headers=(token:string)=>({authorization:'Bearer '+token,'content-type':'application/json'});

describe.skipIf(!safe)('writer-confirmed context retrievals (disposable PostgreSQL)',()=>{
  const name='pcp_test_receipts_'+randomUUID().replaceAll('-','');
  let sql:ReturnType<typeof postgres>, created=false;
  let plugin:typeof import('../src/lib/plugin-auth');
  let context:typeof import('../src/lib/task-context');
  let index:typeof import('../src/app/api/v1/agent/context/route');
  let messages:typeof import('../src/app/api/v1/agent/context/sources/[id]/messages/route');
  let feedback:typeof import('../src/app/api/v1/plugin/context-feedback/route');
  const request=(bearer:string,path='?level=L1',extra={})=>new NextRequest(root+'agent/context'+path,
    {headers:{...headers(bearer),...extra}});
  async function grant(){
    const device=await plugin.authenticatePlugin(request(cred));
    const result=await context.mintContextGrant(device!,session,run);
    if (!result.enabled) throw Error('Missing fixture read grant');
    return result.access_token;
  }
  async function post(receipt:string, fields:object,status=200, key=cred){
    const body={session_id:session,task_id:home,run_id:run,receipt,...fields};
    const result=await feedback.POST(new NextRequest(root+'plugin/context-feedback',{
      method:'POST',headers:headers(key),body:JSON.stringify(body)}));
    const reply=await result.json();
    expect(result.status,reply.code).toBe(status);
    if (status===200) expect(reply).toEqual({ok:true});
  }
  async function read(bearer:string) {
    const response=await index.GET(request(bearer));
    expect(response.status).toBe(200);
    const id=response.headers.get('x-pcp-retrieval');
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    return {id:id!,payload:await response.json()};
  }

  beforeAll(async()=>{
    if (!safe || !target || !base) throw Error('Isolated database required');
    const admin=postgres(base,{max:1});
    try {await admin`CREATE DATABASE ${admin(name)}`;created=true;}
    finally {await admin.end();}
    target.pathname='/'+name;
    vi.stubEnv('DATABASE_URL',target.href);
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP','');
    vi.stubEnv('PCP_ADMIN_TOKEN',randomBytes(32).toString('hex'));
    vi.stubEnv('PCP_INSTANCE_SECRET',randomBytes(32).toString('hex'));
    execFileSync(process.execPath,['scripts/deploy-init.js'],{env:process.env,stdio:'pipe',timeout:20_000});
    sql=postgres(target.href,{onnotice(){}});
    await sql`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name) VALUES ('self','test','me','Home')`;
    plugin=await import('../src/lib/plugin-auth');
    context=await import('../src/lib/task-context');
    index=await import('../src/app/api/v1/agent/context/route');
    feedback=await import('../src/app/api/v1/plugin/context-feedback/route');
    messages=await import('../src/app/api/v1/agent/context/sources/[id]/messages/route');
  },30000);
  afterAll(async()=>{
    vi.unstubAllEnvs();
    await sql?.end();
    if(!created || !base)return;
    const admin=postgres(base,{max:1});
    try {await admin`DROP DATABASE ${admin(name)} WITH (FORCE)`;}
    finally {await admin.end();}
  });
  beforeEach(async()=>{
    if(!created || target?.pathname!=='/'+name) throw Error('Missing isolated fixture');
    await sql`TRUNCATE tasks,sessions,plugin_instances,events CASCADE`;
    await sql`INSERT INTO tasks(id,title,owner_user_id,description) VALUES
      ('work','My brief','self','Use 東京'),('moved','Changed','self',NULL)`;
    await sql`INSERT INTO sessions(id,title,owner_user_id,task_id,context_summary) VALUES
      ('writer','Home run','self','work',NULL),('peer','Hidden title','self','work','A previous step')`;
    await sql`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      VALUES('m','peer',1,'user','Earlier request',now())`;
    const config=sql.json({schema_version:1,sync_enabled:true,poll_seconds:30});
    await sql`INSERT INTO plugin_instances(id,owner_user_id,device_id,label,token_hash,desired_config,credential_expires_at)
      VALUES('device','self','pc','Local',${digest(cred)},${config},now()+interval '1 day'),
        ('another','self','other','Second',${digest(foreign)},${config},now()+interval '1 day')`;
    await sql`INSERT INTO connection_sessions(instance_id,session_id,purpose)
      VALUES('device','writer','upload'),('another','writer','upload')`;
    await sql`INSERT INTO session_writer_locks(session_id,run_id,owner_key,expires_at)
      VALUES('writer',${run},'plugin:device',now()+interval '5 minutes')`;
  });

  it('separates response size, included sections and an explicit rating without logging private data',async()=>{
    const bearer=await grant();
    const {id,payload}=await read(bearer);
    expect(JSON.stringify(payload)).not.toContain(id);
    const [before]=await sql`SELECT e.details_json AS d, r.received_at, r.feedback
      FROM context_retrievals r JOIN events e ON r.event_id=e.id WHERE r.receipt=${id}`;
    expect(before.received_at).toBeNull();
    expect(before.feedback).toBeNull();
    expect(before.d).toMatchObject({v:3,bytes:Buffer.byteLength(JSON.stringify(payload)),
      definition_bytes:Buffer.byteLength('My briefUse 東京'),history_bytes:Buffer.byteLength('A previous step'),rule_bytes:0});
    for (const part of [id,run,'My brief','東京','Hidden title','A previous','device',cred])
      expect(JSON.stringify(before.d)).not.toContain(part);
    await post(id,{feedback:'useful'},409);
    await post(id,{...ack,history:false});
    await post(id,{...ack,history:false});
    await post(id,ack,409);
    await post(id,{...ack,method:'read'},409);
    await post(id,{feedback:'useful',rule_key:'b'.repeat(64)},409);
    await Promise.all([post(id,{feedback:'useful'}),post(id,{feedback:'useful'})]);
    await post(id,{feedback:'not_useful'},409);
    const rows=await sql`SELECT method,definition_included,history_included,rules_included,feedback,feedback_at>=received_at AS valid
      FROM context_retrievals WHERE receipt=${id}`;
    expect([...rows]).toEqual([{method:'hook',definition_included:true,history_included:false,rules_included:false,feedback:'useful',valid:true}]);
    const cached=await index.GET(request(bearer,'?level=L1',{'x-pcp-l1-revision':payload.revision,
      'x-pcp-rules-revision':payload.rules_revision,prefer:'return=minimal'}));
    expect(cached.status).toBe(204);
    expect(cached.headers.has('x-pcp-retrieval')).toBe(false);
    expect((await sql`SELECT FROM context_retrievals`).length).toBe(1);
  });

  it('records an empty render separately from a read and rejects ratings for omitted context',async()=>{
    const {id}=await read(await grant());
    const empty={method:'hook',definition:false,history:false,rules:false};
    await post(id,empty);
    await post(id,empty);
    await post(id,ack,409);
    await post(id,{feedback:'useful'},409);
    const [row]=await sql`SELECT received_at IS NOT NULL AS received,definition_included,history_included,feedback
      FROM context_retrievals WHERE receipt=${id}`;
    expect(row).toEqual({received:true,definition_included:false,history_included:false,feedback:null});
  });

  it('a manual transcript read confirms history only, even when the plugin claims every section',async()=>{
    const result=await messages.GET(request(await grant(),'/sources/peer/messages'),{params:{id:'peer'}});
    expect(result.status).toBe(200);
    const id=result.headers.get('x-pcp-retrieval')!;
    await post(id,{...ack,method:'read'});
    const [row]=await sql`SELECT e.details_json d,r.history_included,r.definition_included,r.rules_included
      FROM context_retrievals r JOIN events e ON e.id=r.event_id WHERE receipt=${id}`;
    expect(row).toMatchObject({history_included:true,definition_included:false,rules_included:false,
      d:{history_bytes:Buffer.byteLength('Earlier request'),definition_bytes:0,rule_bytes:0}});
    expect(JSON.stringify(row.d)).not.toContain('Earlier request');
  });

  it('rejects read grants, another device, an invented receipt or run and arbitrary fields',async()=>{
    const bearer=await grant();
    const {id}=await read(bearer);
    await post(id,ack,401,bearer);
    await post(id,ack,403,foreign);
    await post(randomUUID(),ack,409);
    await post(id,{...ack,run_id:randomUUID()},403);
    await post(id,{...ack,task_id:'moved'},403);
    await post(id,{...ack,topic_id:'x'},400);
    await post(id,{feedback:'useful',body:'unauthorized'},400);
    await post(id,{...ack,feedback:'useful'},400);
    await post(id,{feedback:'maybe'},400);
    expect((await sql`SELECT FROM context_retrievals WHERE received_at IS NOT NULL`).length).toBe(0);
  });

  it('rechecks the live task, access policy, writer lock and credentials on feedback',async()=>{
    const {id}=await read(await grant());
    await post(id,ack);
    const rate={feedback:'useful'};
    await sql`UPDATE sessions SET task_id='moved' WHERE id='writer'`;
    await post(id,rate,403);
    await sql`UPDATE sessions SET task_id='work' WHERE id='writer'`;
    await sql`INSERT INTO task_context_policies(task_id,owner_user_id,enabled,instance_ids) VALUES ('work','self',false,'[]')`;
    await post(id,rate,403);
    await sql`UPDATE task_context_policies SET enabled=true,instance_ids='["device"]' WHERE task_id='work'`;
    await post(id,rate,409);
    await sql`DELETE FROM task_context_policies WHERE task_id='work'`;
    await sql`UPDATE session_writer_locks SET expires_at=clock_timestamp()-interval '1 minute'`;
    await post(id,rate,403);
    await sql`UPDATE plugin_instances SET revoked=true`;
    await post(id,rate,401);
    expect((await sql`SELECT FROM context_retrievals WHERE feedback IS NOT NULL`).length).toBe(0);
  });
});
