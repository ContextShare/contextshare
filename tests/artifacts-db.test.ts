import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import postgres from 'postgres';
import type { ArtifactListing } from '../src/lib/artifacts';

const base = process.env.PCP_TEST_DATABASE_URL;
const url = base ? new URL(base) : undefined;
const enabled = !!url && /test/i.test(url.pathname) && (
  ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || /^pcp-dbtest-(?:\d+|local)-\d+-db$/.test(url.hostname)
);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
type Browser = {sessionValue: string};
const totals = {sessions: 3, references: 4, objects: 3, bytes: 33, folder_total: 3};
const noStorage = {configured: false, container: null, host: null, mounted: null, available_bytes: null, capacity_bytes: null};
const noMount = {configured: false, mounted: null};
const day = (n: number) => new Date(Date.UTC(2026, 0, n));

describe.skipIf(!enabled)('Artifacts file and folder catalogue (isolated PostgreSQL)', () => {
  const database = 'pcp_test_artifacts_' + randomUUID().replaceAll('-', '');
  const token = randomBytes(32).toString('hex');
  const group = 'fixture "files"';
  let raw: ReturnType<typeof postgres>;
  let route: typeof import('../src/app/api/v1/artifacts/route');
  let web: typeof import('../src/lib/web-session');
  let member: Browser, admin: Browser, empty: Browser, paged: Browser;
  let created = false;

  beforeAll(async () => {
    if (!enabled || !url) throw new Error('Artifacts verification requires a disposable database');
    const root = postgres(url.toString(), {max: 1});
    try {
      await root.unsafe(`CREATE DATABASE "${database}"`);
      created = true;
    } finally { await root.end(); }
    url.pathname = '/' + database;
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.stubEnv('PCP_INSTANCE_SECRET', randomBytes(32).toString('hex'));
    vi.stubEnv('PCP_APP_URL', 'https://pcp.test');
    vi.stubEnv('PCP_ARTIFACTS_ENABLED', 'true');
    vi.stubEnv('PCP_OIDC_REQUIRED_GROUP', group);
    vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '0');
    vi.stubEnv('PCP_BLOB_DIR', '');
    vi.stubEnv('PCP_BLOB_HOST_DIR', '');
    const env = {...process.env, PCP_ADMIN_TOKEN: token};
    execFileSync(process.execPath, ['scripts/deploy-init.js'], {env, stdio: 'pipe', timeout: 20000});
    raw = postgres(url.toString(), {onnotice() {}});
    await raw`INSERT INTO users(id,oidc_issuer,oidc_sub,display_name,is_admin,groups_json)
      SELECT name,'https://id.test',name,name,name='admin',
        CASE WHEN name='admin' THEN '[]'::jsonb ELSE jsonb_build_array(${group}::text) END
      FROM (VALUES ('member'),('other'),('admin'),('empty'),('paged')) AS accounts(name)`;
    await raw`INSERT INTO identities(principal,user_id,link_method) VALUES ('test:linked','member','admin')`;
    await raw`INSERT INTO sessions(id,title,owner_user_id,class,archived,principal) VALUES
      ('alpha','Copper migration','member','trusted',false,NULL),
      ('beta','Field review','member','unattributed',false,NULL),
      ('linked','Shared notes','other','trusted',false,'test:linked'),
      ('private','Private title','other','trusted',false,NULL),
      ('archived','Archived title','member','trusted',true,NULL),
      ('group','Group title','member','group',false,NULL),
      ('blank','No files','member','trusted',false,NULL)`;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT 'm-'||id,id,8,'user','Sensitive transcript content',now() FROM sessions`;
    const attach = async (id: string, session: string, name: string, size: number, n: number,
      object = id, message = session) => {
      await raw`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,
          size_bytes,mime_type,filename,created_at)
        VALUES (${id},${session},${'m-' + message},${'sensitive-external-' + id},${hash(object)},
          ${hash('original-' + id)},${size},'text/plain',${name},${day(n)})`;
    };
    await attach('a1','alpha','alpha.log',13,1);
    await attach('a2','alpha','Delta_%\\notes.txt',7,3);
    await attach('b1','beta','Beacon.txt',13,3,'a1');
    await attach('c1','linked','Appendix.txt',0,2);
    await attach('hidden','private','Private file.txt',100,4);
    await attach('old','archived','Archived file.txt',70,5);
    await attach('group-file','group','Group file.txt',51,6);
    // Both foreign keys exist independently. A cross-session message ID is
    // invalid, including for an administrator who could read both sessions.
    await attach('cross','alpha','Invalid reference.txt',400,7,'cross','private');

    web = await import('../src/lib/web-session');
    member = await web.createWebSession('member');
    admin = await web.createWebSession('admin');
    empty = await web.createWebSession('empty');
    paged = await web.createWebSession('paged');
    route = await import('../src/app/api/v1/artifacts/route');
  }, 30000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await raw?.end();
    if (!created || !base) return;
    const root = postgres(base, {max: 1});
    try { await root.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`); }
    finally { await root.end(); }
  });

  async function read(query = '', auth: Browser | string | null = member, status = 200) {
    const headers: Record<string, string> = {};
    if (typeof auth === 'string') headers.authorization = 'Bearer ' + auth;
    else if (auth) headers.cookie = web.SESSION_COOKIE + '=' + auth.sessionValue;
    const result = await route.GET(new NextRequest('https://pcp.test/api/v1/artifacts' + query, {headers}));
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    const body = await result.json();
    expect(result.status, body.code).toBe(status);
    return body;
  }
  const list = (query = '', auth?: Browser | string): Promise<ArtifactListing> => read(query, auth);
  async function storage(auth: Browser | string | null, status = 200, query = '') {
    const headers = new Headers();
    if (typeof auth === 'string') headers.set('authorization','Bearer ' + auth);
    else if (auth) headers.set('cookie', web.SESSION_COOKIE + '=' + auth.sessionValue);
    const {GET} = await import('../src/app/api/v1/artifacts/storage/route');
    const result = await GET(new NextRequest('https://pcp.test/api/v1/artifacts/storage' + query, {headers}));
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(result.status).toBe(status);
    return result.json();
  }
  const fileIds = async (query: string) => (await list(query)).files.map(f => f.id);

  async function attachment(kind: 'session' | 'file', id: string, status: number, browser: Browser | null = member) {
    const files = kind === 'session';
    const handler = files ? (await import('../src/app/api/v1/sessions/[id]/attachments/route')).GET
      : (await import('../src/app/api/v1/attachments/[id]/content/route')).GET;
    const path = files ? 'sessions/' + id + '/attachments' : 'attachments/' + id + '/content';
    const headers = new Headers();
    if (browser) headers.set('cookie', web.SESSION_COOKIE + '=' + browser.sessionValue);
    const response = await handler(new NextRequest('https://pcp.test/api/v1/' + path, {headers}), {params: {id}});
    expect(response.status).toBe(status);
    if (status !== 200) expect(response.headers.get('x-accel-redirect')).toBeNull();
    return response;
  }

  it('counts logical bytes and distinct objects only for valid visible references', async () => {
    const result = await list();
    expect(result).toMatchObject({...totals, total: 4, page: 1, limit: 20, folder_page: 1, selected_folder: null, storage: noMount});
    expect(result.folders).toEqual([
      {id: 'alpha', title: 'Copper migration', count: 2},
      {id: 'beta', title: 'Field review', count: 1},
      {id: 'linked', title: 'Shared notes', count: 1},
    ]);
    expect(result.files.map(f => f.id)).toEqual(['a2','b1','c1','a1']);
    const file = result.files[0];
    expect(file).toEqual({id: 'a2', name: 'Delta_%\\notes.txt', session_id: 'alpha', session_title: 'Copper migration',
      message_id: 'm-alpha', ordinal: 8, mime: 'text/plain', size: 7, created_at: expect.any(String), sha256: hash('a2')});
    expect(Date.parse(file.created_at)).toBe(day(3).getTime());
    for (const secret of ['Sensitive', 'sensitive-external-', hash('original-a2'), 'Private', 'Invalid reference', 'Group file', 'Archived']) {
      expect(JSON.stringify(result)).not.toContain(secret);
    }
    expect(await list('?session=private')).toEqual(await list('?session=missing'));
    expect(await list('?session=private', admin)).toMatchObject({total: 1, files: [{id: 'hidden'}]});
    expect(await list('?session=group', admin)).toMatchObject({total: 1, files: [{id: 'group-file'}]});
    expect(await list('?session=archived', admin)).toMatchObject({total: 0, files: []});
    expect((await list('?session=alpha', admin)).files.map(f => f.id)).toEqual(['a2','a1']);
    expect(await list('?page=24&folder_page=98', empty)).toEqual({
      sessions: 0, references: 0, objects: 0, bytes: 0, total: 0, page: 1, limit: 20, files: [],
      folder_total: 0, folder_page: 1, folders: [], selected_folder: null, storage: noMount,
    });
  });

  it('performs literal case-insensitive filtering with independent unfiltered counters and folder list', async () => {
    expect(await fileIds('?order=name')).toEqual(['a1','c1','b1','a2']);
    expect(await fileIds('?order=size')).toEqual(['a1','b1','a2','c1']);
    expect(await fileIds('?order=recent')).toEqual(['a2','b1','c1','a1']);
    for (const term of ['%', '_', '\\', 'Ta_%', 'Delta_%\\notes']) {
      expect(await fileIds('?q=' + encodeURIComponent(term))).toEqual(['a2']);
    }
    expect(await fileIds('?q=PPER%20MiGr')).toEqual(['a2','a1']);
    expect(await fileIds('?q=beac&session=alpha')).toEqual([]);
    expect(await fileIds('?q=ALPHA.Log')).toEqual(['a1']);
    const selected = await list('?session=beta&q=field&page=24');
    expect(selected).toMatchObject({...totals, page: 1, total: 1, files: [{id: 'b1'}]});
    expect(selected.folders).toEqual((await list()).folders);
    expect(await read('?q=' + 'a'.repeat(160))).toMatchObject({total: 0});
    expect(await read('?session=' + 'a'.repeat(256))).toMatchObject({total: 0});
  });

  it('rejects ambiguous, unsafe and noncanonical selectors before listing anything', async () => {
    for (const invalid of ['0','01','-1','1000000000','1.0','1e2','%201','1%20','']) {
      for (const key of ['page','folder_page']) await read('?' + key + '=' + invalid, member, 400);
    }
    for (const invalid of ['owner=other','path=%2Fprivate','order=date','session=','session=x%00','q=x%0A',
      'session=' + 'x'.repeat(257), 'q=' + 'x'.repeat(161), 'order=name&order=size', 'session=beta&session=alpha',
      'q=a&q=b','page=1&page=1','folder_page=1&folder_page=2']) {
      expect(await read('?' + invalid, member, 400)).toEqual({code: 'INVALID_FILTER'});
    }
  });

  it('paginates files and folders independently and clamps each selector to a real page', async () => {
    await raw`INSERT INTO sessions(id,title,owner_user_id)
      SELECT 'folder-' || lpad(i::text,2,'0'), 'Batch '||i, 'paged' FROM generate_series(1,13) AS t(i)`;
    await raw`INSERT INTO messages(id,session_id,ordinal,role,content,observed_at)
      SELECT 'm-'||id,id,1,'user','Files',now() FROM sessions WHERE owner_user_id='paged'`;
    await raw`INSERT INTO attachments(id,session_id,message_id,external_key,blob_sha256,upload_sha256,
        size_bytes,mime_type,filename,created_at)
      SELECT 'file-'||i, sid, 'm-'||sid, 'external-'||i, lpad(to_hex(i),64,'0'), lpad(to_hex(i),64,'0'),
        i,'image/png','asset-'||lpad(i::text,2,'0')||'.png',to_timestamp(1762000000+i)
      FROM (SELECT i, 'folder-'||lpad(((i-1)%13+1)::text,2,'0') AS sid FROM generate_series(1,25) AS t(i)) AS f`;
    const first = await list('', paged);
    expect(first).toMatchObject({sessions: 13, folder_total: 13, folder_page: 1, page: 1, total: 25, limit: 20,
      references: 25, objects: 25, bytes: 325});
    expect(first.files.map(f => f.id)).toEqual(Array.from({length: 20}, (_, i) => 'file-' + (25-i)));
    expect(first.folders.map(f => f.id)).toEqual(Array.from({length: 12}, (_, i) => 'folder-' + String(12-i).padStart(2,'0')));
    const last = await list('?page=999999999&folder_page=999999999', paged);
    expect(last).toMatchObject({page: 2, folder_page: 2, total: 25, folder_total: 13});
    expect(last.folders).toEqual([{id: 'folder-13', title: 'Batch 13', count: 1}]);
    expect(last.files.map(f => f.id)).toEqual(['file-5','file-4','file-3','file-2','file-1']);
    expect((await list('?page=2&order=name', paged)).files.map(f => f.id))
      .toEqual(['file-21','file-22','file-23','file-24','file-25']);
    expect(await list('?session=folder-13&page=3&folder_page=2', paged)).toMatchObject({
      total: 1, page: 1, folder_page: 2, folder_total: 13, sessions: 13, references: 25, objects: 25, bytes: 325,
      folders: last.folders, selected_folder: last.folders[0], files: [{id: 'file-13'}],
    });
    const offPage = '?session=folder-13&folder_page=1&q=absent';
    expect(await list(offPage, paged)).toMatchObject({
      total: 0, files: [], folders: first.folders, selected_folder: last.folders[0],
    });
    await raw`UPDATE sessions SET title='Renamed' WHERE id='folder-13'`;
    const refreshed = await list(offPage, paged);
    expect(refreshed.selected_folder).toEqual({id: 'folder-13', title: 'Renamed', count: 1});
    expect(JSON.stringify(refreshed)).not.toContain('Batch 13');
    await raw`UPDATE sessions SET owner_user_id='other' WHERE id='folder-13'`;
    const withdrawn = await list(offPage, paged);
    expect(withdrawn).toEqual(await list('?session=missing&folder_page=1&q=absent', paged));
    expect(withdrawn.selected_folder).toBeNull();
    expect(JSON.stringify(withdrawn)).not.toMatch(/folder-13|Renamed/);
  });

  it('applies current browser credentials, group membership, settings, linked identity and archive state', async () => {
    await read('', null, 401);
    await read('', 'synthetic-token', 401);
    const expired = await web.createWebSession('member', new Date(Date.now() - 86400000));
    await read('', expired, 401);
    const signedOut = await web.createWebSession('member');
    await web.destroyWebSession(signedOut.sessionValue);
    await read('', signedOut, 401);
    vi.stubEnv('PCP_ARTIFACTS_ENABLED', 'false');
    try {
      await read('', member, 403);
      await read('', admin, 403);
    } finally { vi.stubEnv('PCP_ARTIFACTS_ENABLED', 'true'); }
    await raw`UPDATE users SET component_preferences='{"contextartifacts":false}' WHERE id='member'`;
    try {
      expect(await read('', member, 403)).toEqual({code: 'ARTIFACTS_DISABLED'});
      expect((await list('?session=alpha', admin)).total).toBe(2);
    } finally { await raw`UPDATE users SET component_preferences='{}' WHERE id='member'`; }
    await raw`UPDATE users SET groups_json='[]' WHERE id='member'`;
    try { await read('', member, 403); }
    finally { await raw`UPDATE users SET groups_json=jsonb_build_array(${group}::text) WHERE id='member'`; }

    await raw`DELETE FROM identities WHERE principal='test:linked'`;
    try {
      expect(await list('?session=linked')).toMatchObject({sessions: 2, references: 3, objects: 2, total: 0, files: [], selected_folder: null});
    } finally { await raw`INSERT INTO identities(principal,user_id,link_method) VALUES ('test:linked','member','admin')`; }
    await raw`UPDATE sessions SET archived=true WHERE id='alpha'`;
    try {
      expect(await list()).toMatchObject({sessions: 2, references: 2, objects: 2, bytes: 13});
      expect(await list('?session=alpha')).toEqual(await list('?session=missing'));
    } finally { await raw`UPDATE sessions SET archived=false WHERE id='alpha'`; }
    expect(await list()).toMatchObject(totals);
  });

  it('does not retain the former folder title if the link disappears during the storage probe', async () => {
    const storage = await import('../src/lib/artifact-storage');
    const probe = vi.spyOn(storage, 'storageMap').mockImplementationOnce(async () => {
      await raw`DELETE FROM identities WHERE principal='test:linked'`;
      return noStorage;
    });
    try {
      const result = await list('?session=linked');
      expect(result).toEqual(await list('?session=missing'));
      expect(result.selected_folder).toBeNull();
      expect(JSON.stringify(result)).not.toMatch(/Shared notes|Appendix|linked/);
    } finally {
      probe.mockRestore();
      await raw`INSERT INTO identities(principal,user_id,link_method) VALUES ('test:linked','member','admin')
        ON CONFLICT DO NOTHING`;
    }
  });

  it('checks browser grants and same-session message bindings on attachment lists and downloads', async () => {
    const previous = process.env.PCP_MEDIA_ACCEL;
    vi.stubEnv('PCP_MEDIA_ACCEL', '1'); // inspect authorization without reading real media
    async function both(status: number, auth: Browser | null = member) {
      await attachment('session', 'alpha', status, auth);
      await attachment('file', 'a1', status, auth);
    }
    try {
      await both(401, null);
      await both(401, await web.createWebSession('member', new Date(Date.now() - 86400000)));
      await both(403, empty);
      await both(200, admin);
      await attachment('file', 'hidden', 403);
      await attachment('file', 'cross', 404, admin);
      const session = await attachment('session', 'alpha', 200);
      const body = await session.json();
      expect(body.attachments.map((row: {id: string}) => row.id).sort()).toEqual(['a1','a2']);
      const file = await attachment('file', 'c1', 200);
      expect(file.headers.get('x-accel-redirect')).toBe('/_pcp_blobs/' + hash('c1').slice(0,2) + '/' + hash('c1'));
      await raw`DELETE FROM identities WHERE principal='test:linked'`;
      await attachment('session', 'linked', 403);
      await attachment('file', 'c1', 403);
      await raw`UPDATE users SET groups_json='[]' WHERE id='member'`;
      await both(403);
      await raw`UPDATE users SET groups_json=jsonb_build_array(${group}::text), component_preferences='{"contextartifacts":false}'
        WHERE id='member'`;
      // Artifacts hides the explorer and previews. Existing session attachment
      // APIs still work for an authorized reader with either switch off.
      await read('', member, 403);
      await both(200);
      vi.stubEnv('PCP_ARTIFACTS_ENABLED', 'false');
      await read('', admin, 403);
      await both(200, admin);
    } finally {
      vi.stubEnv('PCP_MEDIA_ACCEL', previous);
      vi.stubEnv('PCP_ARTIFACTS_ENABLED', 'true');
      await raw`UPDATE users SET groups_json=jsonb_build_array(${group}::text), component_preferences='{}' WHERE id='member'`;
      await raw`INSERT INTO identities(principal,user_id,link_method) VALUES ('test:linked','member','admin')
        ON CONFLICT DO NOTHING`;
    }
  });

  it('drops results on a preference change while the storage check is in progress', async () => {
    const storage = await import('../src/lib/artifact-storage');
    const probe = vi.spyOn(storage, 'storageMap').mockImplementationOnce(async () => {
      await raw`UPDATE users SET component_preferences='{"contextartifacts":false}' WHERE id='member'`;
      return noStorage;
    });
    try {
      expect(await read('', member, 403)).toEqual({code: 'ARTIFACTS_DISABLED'});
      expect(probe).toHaveBeenCalledOnce();
    } finally {
      probe.mockRestore();
      await raw`UPDATE users SET component_preferences='{}' WHERE id='member'`;
    }
  });

  it('rechecks access after both Settings probes and rejects path selection', async () => {
    await storage(null, 401);
    await storage(admin, 400, '?path=/');
    const adapter = await import('../src/lib/artifact-storage');
    const probe = vi.spyOn(adapter, 'storageMap').mockImplementationOnce(async () => {
      await raw`UPDATE users SET component_preferences='{"contextartifacts":false}' WHERE id='member'`;
      return {...noStorage, host:'/do-not-return'};
    });
    try {
      expect(await storage(member,403)).toEqual({code:'STORAGE_FORBIDDEN'});
      expect(probe).toHaveBeenCalledOnce();
      await storage(member,403);
      expect(probe).toHaveBeenCalledOnce();
    } finally {
      probe.mockRestore();
      await raw`UPDATE users SET component_preferences='{}' WHERE id='member'`;
    }
  });

  it('discloses only absolute configured paths and restricts the host path to signed-in OIDC admins', async () => {
    const dir = resolve('/synthetic-artifact-container/blobs');
    const host = resolve('/synthetic-artifact-host/blobs');
    vi.stubEnv('PCP_BLOB_HOST_DIR', host);
    try {
      vi.stubEnv('PCP_BLOB_DIR', 'relative/blobs');
      expect((await list('', admin)).storage).toEqual(noMount);
      expect((await storage(admin)).attachments).toEqual(noStorage);
      vi.stubEnv('PCP_BLOB_DIR', dir);
      const result = await list();
      expect(Object.keys(result.storage).sort()).toEqual(['configured','mounted']);
      expect(Object.keys((await list('', admin)).storage).sort()).toEqual(['configured','mounted']);
      expect((await storage(member)).attachments).toMatchObject({configured: true, container: dir, host: null,
        available_bytes: null, capacity_bytes: null});
      expect(JSON.stringify(result)).not.toContain(host);
      expect((await storage(admin)).attachments).toMatchObject({configured: true, container: dir, host});
      vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '1');
      expect(Object.keys((await list('', token)).storage).sort()).toEqual(['configured','mounted']);
      await storage(token,403);
      vi.stubEnv('PCP_BLOB_HOST_DIR', 'relative/host');
      expect((await storage(admin)).attachments.host).toBeNull();
    } finally {
      vi.stubEnv('PCP_BLOB_DIR', '');
      vi.stubEnv('PCP_BLOB_HOST_DIR', '');
      vi.stubEnv('PCP_BREAK_GLASS_ADMIN_LOGIN', '0');
    }
  });
});
