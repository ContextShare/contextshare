import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { assetLimits, type AssetDocument, type AssetFolder, type AssetTaskListing } from '../src/lib/task-assets/contract';
import * as mount from '../src/lib/task-assets/mount';
import * as input from '../src/lib/task-assets/input';
import { digest } from '../src/lib/task-assets/storage';

const base = process.env.PCP_TEST_DATABASE_URL;
const url = base ? new URL(base) : undefined;
const enabled = process.platform === 'linux' && !!url && /test/i.test(url.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(url.hostname)
);
type Browser = {sessionValue:string; csrfValue:string};
type Options = {task?:string; id?:string; media?:string; query?:string; body?:unknown; account?:Browser|null; token?:string};
const group = 'fixture "private"';
const mediaBody = Buffer.from('synthetic task media');
const sha = digest(mediaBody);

describe.skipIf(!enabled)('Owner-only task files (disposable PostgreSQL and temporary mount fixture)', () => {
  const database = 'pcp_test_assets_' + randomUUID().replaceAll('-','');
  const host = '/host/private-task-files';
  let created = false;
  let raw: ReturnType<typeof postgres>;
  let scratch: string, root: string;
  let web: typeof import('../src/lib/web-session');
  let list: typeof import('../src/app/api/v1/artifacts/tasks/route');
  let folder: typeof import('../src/app/api/v1/artifacts/tasks/[task_id]/route');
  let document: typeof import('../src/app/api/v1/artifacts/tasks/[task_id]/[id]/route');
  let media: typeof import('../src/app/api/v1/artifacts/tasks/[task_id]/attachments/[attachment_id]/route');
  let user: Browser, admin: Browser, other: Browser;

  beforeAll(async () => {
    if (!enabled || !url) throw new Error('Task asset tests require a disposable database');
    const server = postgres(url.toString(),{max:1});
    try { await server.unsafe(`CREATE DATABASE "${database}"`); created = true; }
    finally { await server.end(); }
    url.pathname = '/' + database;
    scratch = await mkdtemp(join(tmpdir(),'pcp-db-task-files-'));
    root = join(scratch,'assets');
    const blobs = join(scratch,'media');
    await mkdir(root);
    await mkdir(join(blobs,sha.slice(0,2)),{recursive:true});
    await writeFile(join(blobs,sha.slice(0,2),sha),mediaBody);
    vi.stubEnv('DATABASE_URL',url.toString());
    vi.stubEnv('PCP_INSTANCE_SECRET',randomBytes(32).toString('hex'));
    vi.stubEnv('PCP_APP_URL','https://pcp.test');
    vi.stubEnv('PCP_ARTIFACTS_ENABLED','true');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP',group);
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN','0');
    vi.stubEnv('PCP_TASK_ASSET_DIR',root);
    vi.stubEnv('PCP_TASK_ASSET_HOST_DIR',host);
    vi.stubEnv('PCP_BLOB_DIR',blobs);
    vi.spyOn(mount,'isAssetMount').mockImplementation(async path => path === root);
    const env = {...process.env,PCP_ADMIN_TOKEN:randomBytes(32).toString('hex')};
    execFileSync(process.execPath,['scripts/deploy-init.js'],{env,stdio:'pipe',timeout:20000});
    raw = postgres(url.toString(),{onnotice() {}});
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin,groups_json)
      SELECT name,'https://id.test',name,name,name='admin',jsonb_build_array(${group}::text)
      FROM (VALUES ('member'),('other'),('admin')) AS users(name)`;
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES
      ('one','Private %_ collection','member'),('two','Second task','member'),('secret','Private foreign','other'),
      ('own-admin','Admin task','admin'),('quota','Bounded writes','member'),('files','Bounded names','member'),
      ('races','Concurrent edits','member'),('link','Broken storage','member'),('transfer','Move ownership','member')`;
    await raw`INSERT INTO sessions(id,title,task_id,owner_user_id,class,archived,principal) VALUES
      ('valid','Multimedia','one','member','trusted',false,'astrbot:x:a'),
      ('foreign','Other owner','one','other','trusted',false,'x:other'),
      ('archived','Hidden','one','member','trusted',true,null),
      ('group','Public chat','one','member','group',false,null),
      ('wrong','Other task','two','member','trusted',false,null)`;
    await raw`INSERT INTO identities(principal,user_id,link_method) VALUES ('x:other','member','admin')`;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT 'm-'||id,id,1,'user','Sensitive message body',now() FROM sessions`;
    await raw`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,size_bytes,mime_type,filename)
      SELECT 'att-'||id,id,'m-'||id,'private-key-'||id,${sha},${sha},${mediaBody.length},'image/webp',id||'.webp'
      FROM sessions`;
    await raw`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,size_bytes,mime_type,filename)
      VALUES ('mismatch','valid','m-foreign','mismatch',${sha},${sha},${mediaBody.length},'image/webp','mismatch.webp')`;
    web = await import('../src/lib/web-session');
    user = await web.createWebSession('member');
    admin = await web.createWebSession('admin');
    other = await web.createWebSession('other');
    list = await import('../src/app/api/v1/artifacts/tasks/route');
    folder = await import('../src/app/api/v1/artifacts/tasks/[task_id]/route');
    document = await import('../src/app/api/v1/artifacts/tasks/[task_id]/[id]/route');
    media = await import('../src/app/api/v1/artifacts/tasks/[task_id]/attachments/[attachment_id]/route');
  },30000);

  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await raw?.end();
    if (scratch?.startsWith(join(tmpdir(),'pcp-db-task-files-'))) await rm(scratch,{recursive:true,force:true});
    if (!created || !base) return;
    const server = postgres(base,{max:1});
    try { await server.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`); }
    finally { await server.end(); }
  });

  async function call({task: task_id, id, media: attachment_id, body, query = '', account = user, token}: Options) {
    const headers = new Headers();
    if (account) {
      headers.set('cookie',web.SESSION_COOKIE + '=' + account.sessionValue);
      if (account.csrfValue) headers.set(web.CSRF_HEADER,account.csrfValue);
    }
    if (token) headers.set('authorization','Bearer ' + token);
    const method = body === undefined ? 'GET' : id ? 'PATCH' : 'POST';
    if (body !== undefined) headers.set('content-type','application/json');
    const req = new NextRequest('https://pcp.test/api/v1/artifacts/tasks' + query,
      {headers,method,body:JSON.stringify(body)});
    const response = !task_id ? await list.GET(req)
      : attachment_id ? await media.GET(req,{params:{task_id,attachment_id}})
      : id ? await document[method === 'GET' ? 'GET' : 'PATCH'](req,{params:{task_id,id}})
      : await folder[method === 'GET' ? 'GET' : 'POST'](req,{params:{task_id}});
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    return response;
  }
  async function json<T = unknown>(opts: Options, status = 200): Promise<T> {
    const response = await call(opts);
    const value = await response.json();
    expect(response.status,value?.code).toBe(status);
    return value;
  }
  const create = (task: string, name: string, content: string) => json<AssetDocument>({task,body:{name,content}});

  it('restricts discovery to current owned tasks and limits storage details to signed-in admins', async () => {
    const result = await json<AssetTaskListing>({query:'?q=%25_&page=999999999'});
    expect(result).toMatchObject({limit:20,total:1,page:1,tasks:[{id:'one',attachment_count:1,file_count:0,
      changes:0,bytes:0,written_bytes:0}],storage:{configured:true,mounted:true}});
    expect(JSON.stringify(result)).not.toContain(host);
    const privileged = await json<AssetTaskListing>({account:admin});
    expect(privileged).toMatchObject({total:0,page:1,tasks:[],storage:{configured:true,mounted:true}});
    for (const row of [result,privileged,await json<AssetFolder>({account:admin,task:'own-admin'})]) {
      expect(row.storage).toEqual({configured:true,mounted:true});
      expect(JSON.stringify(row)).not.toContain(host);
      expect(JSON.stringify(row)).not.toContain(root);
    }
    const {GET} = await import('../src/app/api/v1/artifacts/storage/route');
    const settings = async (browser: Browser) => {
      const headers = {cookie: web.SESSION_COOKIE+'='+browser.sessionValue};
      const response = await GET(new NextRequest('https://pcp.test/api/v1/artifacts/storage',{headers}));
      expect(response.status).toBe(200);
      return (await response.json()).task;
    };
    expect(await settings(user)).toMatchObject({host:null,container:root,available_bytes:null,capacity_bytes:null});
    expect(await settings(admin)).toMatchObject({host,container:root,mounted:true});
    await json({account:admin,task:'one'},404);
    await json({account:other,task:'one'},404);
    await json({task:'secret'},404);
    await json({query:'?page=1&page=2'},400);
    await json({query:'?owner=other'},400);
    await json({task:'one',query:'?attachment_page=01'},400);
    await json({task:'one',query:'?path=/'},400);
  });

  it('pages only tasks with visible attachments, including children of an empty parent', async () => {
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES ('bulk-root','Page sample parent','member')`;
    await raw`INSERT INTO tasks(id,title,owner_user_id,parent_id)
      SELECT 'bulk-'||i,'Page sample '||i,'member','bulk-root' FROM generate_series(1,42) n(i)`;
    await raw`INSERT INTO sessions(id,title,task_id,owner_user_id)
      SELECT 's-'||i,'Media','bulk-'||i,'member' FROM generate_series(1,42) n(i)`;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT 'item-'||i,'s-'||i,1,'user','Text',now() FROM generate_series(1,42) n(i)`;
    await raw`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,size_bytes,mime_type,filename)
      SELECT 'file-'||i,'s-'||i,'item-'||i,'key-'||i,${sha},${sha},${mediaBody.length},'image/webp','file.webp'
      FROM generate_series(1,42,2) n(i)`;
    const query = '?q=page%20sample';
    const first = await json<AssetTaskListing>({query});
    const last = await json<AssetTaskListing>({query:query+'&page=999'});
    expect(first).toMatchObject({total:21,page:1,limit:20});
    expect(first.tasks).toHaveLength(20);
    expect(last).toMatchObject({total:21,page:2,limit:20,tasks:[{attachment_count:1}]});
    const ids = [...first.tasks,...last.tasks].map(task => task.id).sort();
    expect(ids).toEqual(Array.from({length:21},(_,i) => 'bulk-'+(2*i+1)).sort());
    await raw`DELETE FROM attachments WHERE session_id='s-1'`;
    expect(await json({query:query+'&page=2'})).toMatchObject({total:20,page:1});
  });

  it('keeps direct links to private files even when their task has no attachments', async () => {
    const task = 'bulk-private';
    await raw`INSERT INTO tasks(id,title,owner_user_id) VALUES (${task},'Private notes only','member')`;
    const {file} = await create(task,'note.txt','hello');
    expect(await json({query:'?q=private%20notes'})).toMatchObject({total:0,page:1,tasks:[]});
    expect(await json({task})).toMatchObject({task:{file_count:1,attachment_count:0},files:[{id:file.id}]});
    expect(await json({task,id:file.id})).toMatchObject({content:'hello'});
  });

  it('checks grants, enabled state, CSRF and cookie identity again after the request body arrives', async () => {
    const opts = {task:'one',body:{name:'deny.txt',content:'must never appear'}};
    await json({account:null},401);
    await json({account:await web.createWebSession('member',new Date(Date.now()-86400000))},401);
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN','1');
    try { await json({token:'synthetic-agent'},401); }
    finally { vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN','0'); }
    for (const csrfValue of ['',other.csrfValue]) await json({...opts,account:{...user,csrfValue}},403);
    for (const body of [{...opts.body,path:'other'}, {...opts.body,content:'a'.repeat(65537)}, {...opts.body,name:'../bad.txt'}]) {
      await json({...opts,body},body.content.length>65536 ? 413 : 400);
    }
    vi.stubEnv('PCP_ARTIFACTS_ENABLED','false');
    try { await json(opts,403); await json({account:admin},403); }
    finally { vi.stubEnv('PCP_ARTIFACTS_ENABLED','true'); }
    await raw`UPDATE users SET component_preferences='{"contextartifacts":false}' WHERE id='member'`;
    try { await json({},403); await json(opts,403); await json({task:'one',media:'att-valid'},403); }
    finally { await raw`UPDATE users SET component_preferences='{}' WHERE id='member'`; }
    await raw`UPDATE users SET groups_json=jsonb_build_array(${group+'-extra'}::text) WHERE id IN ('member','admin')`;
    try { await json(opts,403); await json({account:admin},403); }
    finally { await raw`UPDATE users SET groups_json=jsonb_build_array(${group}::text) WHERE id IN ('member','admin')`; }
    const expired = await web.createWebSession('member');
    const change = input.change;
    const probe = vi.spyOn(input,'change').mockImplementationOnce(async req => {
      const value = await change(req);
      await web.destroyWebSession(expired.sessionValue);
      return value;
    });
    try { await json({...opts,account:expired},403); expect(probe).toHaveBeenCalledOnce(); }
    finally { probe.mockRestore(); }
    expect((await json<AssetFolder>({task:'one'})).files).toEqual([]);
  });

  it('only serves active same-task media with a matching owned private session and message', async () => {
    const view = await json<AssetFolder>({task:'one',query:'?attachment_page=5'});
    expect(view).toMatchObject({task:{attachment_count:1},attachment_page:1,attachment_total:1,
      attachments:[{id:'att-valid',sha256:sha,ordinal:1,session_id:'valid'}]});
    expect(JSON.stringify(view)).not.toMatch(/mismatch|foreign|private-key-|Sensitive message|Public chat|Other task/);
    for (const media of ['att-foreign','att-group','att-archived','att-wrong','mismatch']) {
      await json({task:'one',media},404);
    }
    for (const account of [admin,other]) await json({task:'one',media:'att-valid',account},404);
    const response = await call({task:'one',media:'att-valid'});
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('attachment;');
    expect(response.headers.get('x-accel-redirect')).toBeNull();
    expect(Buffer.from(await response.arrayBuffer())).toEqual(mediaBody);
    await raw`UPDATE sessions SET archived=true WHERE id='valid'`;
    try {
      await json({task:'one',media:'att-valid'},404);
      expect((await json<AssetFolder>({task:'one'})).attachments).toEqual([]);
      expect(await json({query:'?q=%25_'})).toMatchObject({total:0,tasks:[]});
    } finally { await raw`UPDATE sessions SET archived=false WHERE id='valid'`; }
  });

  it('round trips exact UTF-8 bytes, preserves older versions and prevents cross-account and cross-task reads', async () => {
    const task = 'one', name = 'Release notes.md', content = '\ufeffText\r\n🌐中文';
    const {file} = await create(task,name,content);
    const id = file.id;
    expect(file).toMatchObject({name,version:1,sha256:digest(content),size:Buffer.byteLength(content)});
    expect(await json({task,id})).toEqual({file,content});
    for (const account of [admin,other]) {
      await json({task,id,account},404);
      await json({task,id,account,query:'?download=1'},404);
      await json({task,id,account,body:{version:1,content:'no'}},404);
    }
    await json({task:'two',id},404);
    await json({task,id,query:'?download=0'},400);
    const response = await call({task,id,query:'?download=1'});
    expect(response.headers.get('content-disposition')).toContain('Release%20notes.md');
    expect(response.headers.get('content-type')).toBe('application/octet-stream');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(content));
    const current = await json<AssetDocument>({task,id,body:{version:1,content}});
    expect(current.file.version).toBe(1);
    const updated = await json<AssetDocument>({task,id,body:{version:1,content:'second'}});
    expect(updated.file.version).toBe(2);
    expect(await json({task,id,body:{version:1,content:'lost'}},409)).toMatchObject({code:'VERSION_CONFLICT'});
    expect(await json({task,id})).toEqual(updated);
    expect(await readFile(join(root,digest('member'),digest(task),digest(content)))).toEqual(Buffer.from(content));
    const view = await json<AssetFolder>({task});
    expect(view.task).toMatchObject({changes:2,file_count:1,bytes:6,written_bytes:Buffer.byteLength(content)+6});
    expect(JSON.stringify(view)).not.toContain('second');
  });

  it('never transfers the old owner’s documents with a reassigned task', async () => {
    const task = 'transfer';
    const original = await create(task,'a.txt','mine');
    await raw`UPDATE tasks SET owner_user_id='other' WHERE id=${task}`;
    await json({task},404);
    await json({task,id:original.file.id,account:other},404);
    expect((await json<AssetFolder>({task,account:other})).files).toEqual([]);
    const next = await json<AssetDocument>({task,account:other,body:{name:'a.txt',content:'new owner'}});
    expect(next.file.id).not.toBe(original.file.id);
  });

  it('serializes duplicate names and stale versions before publishing files', async () => {
    const task = 'races';
    const creations = await Promise.all(['Name.txt','name.TXT'].map((name,i) => call({task,body:{name,content:'create '+i}})));
    expect(creations.map(r=>r.status).sort()).toEqual([200,409]);
    expect(await creations.find(r=>r.status===409)!.json()).toMatchObject({code:'NAME_CONFLICT'});
    const {file} = await creations.find(r=>r.status===200)!.json() as AssetDocument;
    const edits = await Promise.all(['A','B'].map(content => call({task,id:file.id,body:{version:1,content}})));
    expect(edits.map(r=>r.status).sort()).toEqual([200,409]);
    expect(await edits.find(r=>r.status===409)!.json()).toMatchObject({code:'VERSION_CONFLICT'});
    expect(await readdir(join(root,digest('member'),digest(task)))).toHaveLength(2);
    expect((await json<AssetFolder>({task})).task).toMatchObject({changes:2,file_count:1});
  });

  it('charges changed versions and serializes the last allowed file and final byte', async () => {
    await raw`INSERT INTO task_assets(id,owner_user_id,task_id,name,sha256,size_bytes,written_bytes)
      SELECT gen_random_uuid(),'member','files','a-'||i||'.txt',${digest('')},0,0 FROM generate_series(1,31) n(i)`;
    const last = await Promise.all(['a.txt','b.txt'].map(name => call({task:'files',body:{name,content:'x'}})));
    expect(last.map(r=>r.status).sort()).toEqual([200,507]);
    const {file} = await create('quota','one.txt','x');
    await raw`UPDATE task_assets SET written_bytes=${assetLimits.writtenBytes - 1} WHERE id=${file.id}::uuid`;
    const bytes = await Promise.all(['aa.txt','bb.txt'].map(name => call({task:'quota',body:{name,content:'a'}})));
    expect(bytes.map(r=>r.status).sort()).toEqual([200,507]);
    await raw`UPDATE task_assets SET written_bytes=1, version=1023 WHERE id=${file.id}::uuid`;
    expect(await json({task:'quota',id:file.id,body:{version:1023,content:''}},507)).toMatchObject({code:'TASK_QUOTA'});
    expect((await json<AssetFolder>({task:'quota'})).task.changes).toBe(1024);
  });

  it('rolls back metadata when the bind is absent or a directory was redirected', async () => {
    const opts = {task:'link',body:{name:'draft.md',content:'secret words'}};
    vi.stubEnv('PCP_TASK_ASSET_DIR','');
    try {
      expect((await json<AssetFolder>({task:opts.task})).storage.configured).toBe(false);
      await json(opts,503);
    } finally { vi.stubEnv('PCP_TASK_ASSET_DIR',root); }
    const outside = join(scratch,'other');
    await mkdir(outside);
    await mkdir(join(root,digest('member')),{recursive:true});
    await symlink(outside,join(root,digest('member'),digest(opts.task)));
    const error = await json(opts,503);
    expect(JSON.stringify(error)).not.toContain(scratch);
    expect((await json<AssetFolder>({task:opts.task})).files).toEqual([]);
    expect(await readdir(outside)).toEqual([]);
  });
});
