import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import type { UiActor } from '../src/lib/ui-auth';
import type { SearchScope } from '../src/lib/search-options';
import { parseSearch } from '../src/lib/search-query';

const base = process.env.PCP_TEST_DATABASE_URL;
const url = base ? new URL(base) : undefined;
const enabled = url && /test/i.test(url.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(url.hostname)
);

describe.skipIf(!enabled)('Core component catalog (isolated PostgreSQL)', () => {
  const database = 'pcp_test_resources_' + randomUUID().replaceAll('-', '');
  let raw: ReturnType<typeof postgres>;
  let created = false;
  const owner: UiActor = {kind:'user', userId:'owner', displayName:'Owner', isAdmin:false};
  const admin: UiActor = {kind:'user', userId:'admin', displayName:'Admin', isAdmin:true};
  const approval = randomUUID(), file = randomUUID(), rule = randomUUID();
  async function search(q: string, actor: UiActor = owner, scope: SearchScope = 'all') {
    const {searchFilters} = await import('../src/lib/search-filters');
    const {searchResources} = await import('../src/lib/search-resources');
    const query = parseSearch(q);
    return searchResources(actor, query, searchFilters(query, actor), scope);
  }
  beforeAll(async () => {
    if (!url || !enabled) throw new Error('Search tests require a disposable database');
    const root = postgres(url.toString(), {max: 1});
    try {
      await root.unsafe(`CREATE DATABASE "${database}"`);
      created = true;
    } finally { await root.end(); }
    url.pathname = '/' + database;
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.stubEnv('PCP_SEARCH_ENABLED', 'false');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', '');
    for (const key of ['APPROVAL','RULES','ARTIFACTS','STATS']) vi.stubEnv('PCP_' + key + '_ENABLED', 'true');
    const env = {...process.env, PCP_ADMIN_TOKEN: randomBytes(32).toString('hex')};
    execFileSync(process.execPath, ['scripts/deploy-init.js'], {env, stdio: 'pipe', timeout: 20000});
    raw = postgres(url.toString(), {onnotice() {}});
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin) VALUES
      ('owner','https://id.test','one','Owner',false), ('admin','https://id.test','two','Admin',true)`;
    await raw`INSERT INTO projects(id,canonical_key,display_name,owner_user_id)
      VALUES ('repo','git:example.org/name/repo','Repo','owner')`;
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('job','Job','owner')`;
    await raw`INSERT INTO task_projects(task_id,project_id) VALUES ('job','repo')`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,task_id,project_id,device_id,agent_name,external_key)
      VALUES ('s','Needle','owner','job','repo','device','codex','device:codex:native')`;
    await raw`INSERT INTO sessions(id,title,class,principal,external_key) VALUES
      ('chat','Chat','trusted','test:mine','pcp:dm:test:mine'),
      ('group','Needle group','group','test:group:1','pcp:group:test:group:1')`;
    await raw`INSERT INTO identities(principal,user_id,link_method) VALUES ('test:mine','owner','admin')`;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at,external_message_id) VALUES
      ('record','s',1,'assistant','private text',now(),repeat('a',64)||':1'),
      ('dm','chat',1,'user','Needle private chat',now(),NULL)`;
    await raw`INSERT INTO session_stats(session_id,event_key,message_id,message_key,kind,state,sequence)
      VALUES ('s',repeat('b',64),'record',repeat('a',64)||':1','message','complete',1)`;
    await raw`INSERT INTO approval_questions(id,owner_id,session_id,task_id,project_id,instance_id,device_id,agent,
      native_id,run_id,grant_created_at,state,can_clarify,request_hash,question,expires_at)
      VALUES (${approval},'owner','s','job','repo','plugin','device','codex','native','run',now(),'consumed',
        false,'hash','{"title":"Needle question","why":"private reason"}',now()-interval '1 year')`;
    await raw`INSERT INTO task_assets(id,task_id,owner_user_id,name,sha256,size_bytes,written_bytes)
      VALUES (${file},'job','owner','Needle.md',repeat('c',64),10,10)`;
    await raw`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,
      size_bytes,mime_type,filename) VALUES ('attachment','s','record','key',repeat('d',64),repeat('e',64),
      12,'text/plain','example.txt')`;
    await raw`INSERT INTO rule_nodes(id,owner_id,project_id,repository,task_id,kind)
      VALUES (${rule},'owner','repo','git:example.org/name/repo','job','addition')`;
    await raw`INSERT INTO rule_bodies(owner_id,digest,body) VALUES ('owner',repeat('f',64),'Needle private rule')`;
    await raw`INSERT INTO rule_revisions(owner_id,node_id,revision,title,state,digest,rationale)
      VALUES ('owner',${rule},1,'Instruction','draft',repeat('f',64),'example')`;
  }, 30000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await raw?.end();
    if (!created || !base) return;
    const root = postgres(base, {max: 1});
    try { await root.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`); }
    finally { await root.end(); }
  });

  it('finds live resources even with the optional index disabled and returns no private body text', async () => {
    const data = await search('Needle');
    expect(data.approvals).toMatchObject({total:1, hits:[{href:'/approvals?id=' + approval}]});
    expect(data.rules).toMatchObject({total:1, hits:[{id:rule}]});
    expect(data.artifacts).toMatchObject({total:1, hits:[{id:file}]});
    expect(data.messaging).toMatchObject({total:1, hits:[{id:'chat'}]});
    expect(data.stats).toMatchObject({total:1, hits:[{href:'/dashboard?session=s&stats=1'}]});
    expect(JSON.stringify(data)).not.toContain('private');
    expect((await search('example.txt')).artifacts?.hits[0].id).toBe('attachment');
    expect((await search('%')).approvals?.total).toBe(0);
    const scoped = await search('Needle task:job project:repo device:device', owner, 'approvals');
    expect(scoped.approvals?.hits).toHaveLength(1);
    expect(scoped.messaging?.total).toBe(0);
    expect(scoped.artifacts).toEqual({total:1,hits:[]});
    expect((await search('Needle -device:device')).approvals?.total).toBe(0);
  });
  it('keeps personal results private even from an administrator', async () => {
    const other = await search('Needle', admin);
    for (const category of ['approvals','artifacts','stats','rules'] as const) expect(other[category]?.total).toBe(0);
    expect(other.messaging?.total).toBe(2);
  });
  it('honors opt-outs and removes linked content after revocation', async () => {
    await raw`UPDATE users SET component_preferences='{"contextapproval":false,"contextartifacts":false,"contextstats":false}'
      WHERE id='owner'`;
    await raw`DELETE FROM identities WHERE principal='test:mine'`;
    await raw`DELETE FROM task_projects WHERE task_id='job'`;
    try {
      expect(await search('Needle')).toEqual({rules:{total:0,hits:[]}, messaging:{total:0,hits:[]}});
    } finally {
      await raw`UPDATE users SET component_preferences='{}' WHERE id='owner'`;
      await raw`INSERT INTO identities(principal,user_id,link_method) VALUES ('test:mine','owner','admin')`;
      await raw`INSERT INTO task_projects(task_id,project_id) VALUES ('job','repo')`;
    }
  });
});
