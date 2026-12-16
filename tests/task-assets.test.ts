import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assetLimits, validAssetName } from '../src/lib/task-assets/contract';
import { change, filters, validateId } from '../src/lib/task-assets/input';
import * as mount from '../src/lib/task-assets/mount';
import { digest, readAsset, readAttachment, storeAsset, taskStorage } from '../src/lib/task-assets/storage';

function body(payload: unknown, method = 'POST', type = 'application/json') {
  return new Request('https://pcp.test', {method, headers: {'Content-Type': type}, body: JSON.stringify(payload)});
}

describe('Private task input accepts only bounded, explicitly entered UTF-8 text', () => {
  it('allows plain labels and rejects paths, control characters, hidden and executable names', () => {
    for (const name of ['notes.txt','My hand-off.md','Résumé 2.JSON','备忘录.txt','a'.repeat(92)+'.txt']) {
      expect(validAssetName(name)).toBe(true);
    }
    for (const value of [null,42,'', 'note','x.exe','x.html','x.svg','.env.txt',' foo.txt','foo .txt','aux.md',
      'NUL.txt','con.work.md','lpt1.txt','com¹.json','a:note.txt','x..md','x /x.md','a\\b.txt','../notes.txt',
      'foo%2f.txt','file.txt\r\n','f\u202e.md','a'.repeat(93)+'.txt','界'.repeat(80)+'.txt']) {
      expect(validAssetName(value)).toBe(false);
    }
  });

  it('preserves exact text and measures bytes across code points', async () => {
    const content = '💡'.repeat(assetLimits.bytes / 4);
    const input = {name:'note.md', content};
    await expect(change(body(input))).resolves.toEqual(input);
    await expect(change(body({...input, content: content+'a'}))).rejects.toMatchObject({status:413});
    const patch = {version:1,content:'\ufeffHi\r\n\t雪'};
    await expect(change(body(patch,'PATCH'))).resolves.toEqual(patch);
    await expect(change(body({name:'n.md',content:''}))).resolves.toMatchObject({content:''});
  });

  it('rejects encodings, binary content, multipart, extra fields and ambiguous selectors', async () => {
    for (const content of [null, 1, {}, '\udfff', '\ud800', '\u0000', '\u001b']) {
      await expect(change(body({name:'note.md',content}))).rejects.toMatchObject({status:400});
    }
    for (const version of [null,'1',0, -1, 1.2, assetLimits.changes + 1]) {
      await expect(change(body({version,content:'x'},'PATCH'))).rejects.toMatchObject({status:400});
    }
    for (const payload of [null, [], {path:'/tmp',content:'x'}, {name:'a.md',content:'x',owner_user_id:'id'},
      {name:'a.md',content:'x',version:2}, {name:'a.md',encoding:'base64'}]) {
      await expect(change(body(payload))).rejects.toMatchObject({status:400});
    }
    await expect(change(body({name:'x.md',content:'x'},'POST','multipart/form-data'))).rejects.toMatchObject({status:400});
    const invalid = new Uint8Array([...Buffer.from('{"name":"n.md","content":"'),0xff,34,125]);
    await expect(change(new Request('https://pcp.test',{method:'POST',headers:{'content-type':'application/json'},
      body: invalid}))).rejects.toMatchObject({status:400});
    await expect(change(body({name:'a.md',content:'x'.repeat(500000)}))).rejects.toMatchObject({status:413});
    for (const q of ['page=01','page=1000000000','page=0','q=x&q=y','q=x%00','path=/','q='+ 'x'.repeat(161)]) {
      expect(() => filters(new URLSearchParams(q),'q','page')).toThrow();
    }
    for (const value of ['..','/etc','a\\b','%2e','a b','a'.repeat(257)]) {
      expect(() => validateId(value)).toThrow();
    }
  });
});

describe.skipIf(process.platform !== 'linux')('Private, immutable task storage (isolated temporary filesystem)', () => {
  let scratch: string, root: string, media: string;
  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(),'pcp-test-task-files-'));
    root = join(scratch,'notes');
    media = join(scratch,'media');
    await mkdir(root);
    await mkdir(media);
    vi.stubEnv('PCP_TASK_ASSET_DIR', root);
    vi.stubEnv('PCP_TASK_ASSET_HOST_DIR', '/private-host/notes');
    vi.stubEnv('PCP_BLOB_DIR', media);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (scratch?.startsWith(join(tmpdir(),'pcp-test-task-files-'))) await rm(scratch,{recursive:true,force:true});
  });
  function syntheticMount() {
    vi.spyOn(mount,'isAssetMount').mockImplementation(async path => path === root);
  }
  const bytes = Buffer.from('explicit input');
  const sha = digest(bytes);

  it('refuses unmounted and overlapping stores, and never reveals the host mapping to members', async () => {
    expect(await taskStorage(false)).toMatchObject({configured:true,mounted:false,host:null,available_bytes:null});
    await expect(storeAsset('one','t',bytes)).rejects.toMatchObject({code:'STORAGE_UNAVAILABLE'});
    expect(await readdir(root)).toEqual([]);
    syntheticMount();
    expect(await taskStorage(true)).toMatchObject({mounted:true,host:'/private-host/notes',capacity_bytes:expect.any(Number)});
    vi.stubEnv('PCP_TASK_ASSET_DIR', media);
    expect((await taskStorage(true)).configured).toBe(false);
    vi.stubEnv('PCP_TASK_ASSET_DIR', '../tmp');
    expect((await taskStorage(false)).configured).toBe(false);
  });

  it('isolates equal bytes by owner and task, deduplicates within scope and refuses corruption', async () => {
    syntheticMount();
    for (const [owner,task] of [['a','x'],['a','x'],['a','y'],['b','x']]) {
      expect(await storeAsset(owner,task,bytes)).toBe(sha);
      const dir = join(root,digest(owner),digest(task));
      expect(await readdir(dir)).toEqual([sha]);
      const stat = await lstat(join(dir,sha));
      expect(stat.mode & 0o077).toBe(0);
      expect(stat.nlink).toBe(1);
      expect(await readAsset(owner,task,sha,bytes.length)).toEqual(bytes);
    }
    const file = join(root,digest('a'),digest('x'),sha);
    const damaged = Buffer.alloc(bytes.length,97);
    await writeFile(file,damaged);
    await expect(readAsset('a','x',sha,bytes.length)).rejects.toMatchObject({status:503});
    await expect(storeAsset('a','x',bytes)).rejects.toMatchObject({status:503});
    expect(await readFile(file)).toEqual(damaged);
    expect(await readAsset('b','x',sha,bytes.length)).toEqual(bytes);
  });

  it('rejects symlinked directories, final objects and media even when a digest matches', async () => {
    syntheticMount();
    const outside = join(scratch,'outside');
    await mkdir(outside);
    await symlink(outside,join(root,digest('owner')));
    await expect(storeAsset('owner','t',bytes)).rejects.toMatchObject({status:503});
    expect(await readdir(outside)).toEqual([]);
    const leaf = join(root,digest('other'),digest('t'));
    await mkdir(leaf,{recursive:true});
    await writeFile(join(outside,sha),bytes);
    await symlink(join(outside,sha),join(leaf,sha));
    await expect(readAsset('other','t',sha,bytes.length)).rejects.toMatchObject({status:503});
    await expect(storeAsset('other','t',bytes)).rejects.toMatchObject({status:503});
    await symlink(outside,join(media,sha.slice(0,2)));
    await expect(readAttachment(sha,bytes.length)).rejects.toMatchObject({status:503});
    await expect(readAttachment('../anything',0)).rejects.toMatchObject({status:503});
    expect(await readFile(join(outside,sha))).toEqual(bytes);
  });

  it('charges physical orphans even with no metadata record', async () => {
    syntheticMount();
    const leaf = join(root,digest('one'),digest('t'));
    await mkdir(leaf,{recursive:true});
    await writeFile(join(leaf,digest('orphan')),Buffer.alloc(assetLimits.writtenBytes));
    await expect(storeAsset('one','t',bytes)).rejects.toMatchObject({code:'TASK_QUOTA'});
    expect(await readdir(leaf)).toEqual([digest('orphan')]);
  });
});
