import { createHash, randomUUID } from 'node:crypto';
import { constants as flags } from 'node:fs';
import * as fs from 'node:fs/promises';
import { posix } from 'node:path';
import type { StorageMap } from '../artifacts';
import { assetLimits } from './contract';
import { AssetError, quota, unavailable } from './input';
import { isAssetMount } from './mount';

export const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const hash = /^[a-f0-9]{64}$/;
const fdPath = (dir: fs.FileHandle) => '/proc/self/fd/' + dir.fd;
const dirFlags = flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW;
const hasCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException)?.code === code;

function absolute(dir?: string): string | null {
  return dir && posix.isAbsolute(dir) && dir === posix.normalize(dir) &&
    !dir.endsWith('/') && !/[\x00-\x1f]/.test(dir) ? dir : null;
}

function assetRoot() {
  const root = absolute(process.env.PCP_TASK_ASSET_DIR);
  const blobs = absolute(process.env.PCP_BLOB_DIR);
  if (root && blobs && (root === blobs || root.startsWith(blobs + '/') || blobs.startsWith(root + '/'))) return null;
  return root;
}

// Walk each component relative to a pinned directory descriptor. Only hashes
// derived here can become new directories. No user-supplied filesystem paths.
async function directory<T>(root: string | null, taskStore: boolean, parts: string[], create: boolean,
  work: (dir: fs.FileHandle) => Promise<T>): Promise<T> {
  if (!root || process.platform !== 'linux' || !parts.every(s => /^[a-f0-9]{2}$/.test(s) || hash.test(s))) unavailable();
  let current: fs.FileHandle | undefined;
  try {
    current = await fs.open('/', dirFlags);
    const descend = async (part: string, make: boolean) => {
      const parent = current!;
      const path = fdPath(parent) + '/' + part;
      if (make) {
        try {
          await fs.mkdir(path, {mode: 0o700});
          await parent.sync();
        } catch (error) { if (!hasCode(error, 'EEXIST')) throw error; }
      }
      current = await fs.open(path, dirFlags);
      await parent.close();
    };
    for (const part of root.slice(1).split('/')) await descend(part, false);
    if (taskStore) {
      if (!await isAssetMount(root, current.fd)) unavailable();
      await fs.access(fdPath(current), flags.R_OK | flags.W_OK | flags.X_OK);
    }
    for (const part of parts) await descend(part, create);
    return await work(current);
  } catch (error) {
    if (error instanceof AssetError) throw error;
    return unavailable();
  } finally { await current?.close(); }
}

export async function taskStorage(admin: boolean): Promise<StorageMap> {
  const container = assetRoot();
  const map: StorageMap = {
    configured: !!container, container,
    host: admin && container ? absolute(process.env.PCP_TASK_ASSET_HOST_DIR) : null,
    mounted: container ? false : null, available_bytes: null, capacity_bytes: null,
  };
  if (container) {
    try {
      await directory(container, true, [], false, async dir => {
        map.mounted = true;
        if (admin) {
          const space = await fs.statfs(fdPath(dir));
          map.available_bytes = space.bavail * space.bsize;
          map.capacity_bytes = space.blocks * space.bsize;
        }
      });
    } catch { /* Listing and existing message attachments remain available. */ }
  }
  return map;
}

async function verified(dir: fs.FileHandle, sha: string, size: number, max: number) {
  if (!hash.test(sha) || !Number.isSafeInteger(size) || size < 0 || size > max) unavailable();
  const file = await fs.open(fdPath(dir) + '/' + sha, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== size) unavailable();
    // Reserve one extra byte to detect a concurrent extension. Never read an
    // unbounded file into memory, even if a damaged mount changes during I/O.
    const data = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < data.length) {
      const {bytesRead} = await file.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const bytes = data.subarray(0, size);
    if (offset !== size || digest(bytes) !== sha) unavailable();
    return bytes;
  } finally { await file.close(); }
}

export async function readAttachment(sha: string, size: number) {
  return directory(absolute(process.env.PCP_BLOB_DIR), false, [sha.slice(0, 2)], false,
    dir => verified(dir, sha, size, 6 * 1024 * 1024));
}

export async function readAsset(owner: string, task: string, sha: string, size: number) {
  return directory(assetRoot(), true, [digest(owner), digest(task)], false,
    dir => verified(dir, sha, size, assetLimits.bytes));
}

// A crash between publication and commit can leave a private immutable object
// with no DB pointer. Include such objects (and temp files) in the hard cap.
async function physicalQuota(dir: fs.FileHandle, size: number) {
  let count = 0, bytes = size;
  const root = fdPath(dir);
  for await (const entry of await fs.opendir(root)) {
    if (++count >= assetLimits.changes) quota();
    if (!entry.isFile() || (!hash.test(entry.name) && !/^\.[0-9a-f-]{36}\.tmp$/.test(entry.name))) unavailable();
    const stat = await fs.lstat(root + '/' + entry.name);
    if (!stat.isFile() || stat.nlink !== 1) unavailable();
    bytes += stat.size;
    if (bytes > assetLimits.writtenBytes) quota();
  }
}

// The caller holds the current owner's task row lock throughout. Publish only
// fully synced bytes with a no-clobber hard link, then remove our own temp.
export async function storeAsset(owner: string, task: string, data: Buffer) {
  if (data.length > assetLimits.bytes) quota();
  const sha = digest(data);
  return directory(assetRoot(), true, [digest(owner), digest(task)], true, async dir => {
    const root = fdPath(dir), target = root + '/' + sha;
    try {
      await verified(dir, sha, data.length, assetLimits.bytes);
      return sha;
    } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
    await physicalQuota(dir, data.length);
    const temp = root + '/.' + randomUUID() + '.tmp';
    const file = await fs.open(temp, flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW | flags.O_WRONLY, 0o600);
    try {
      try {
        await file.writeFile(data);
        await file.sync();
      } finally { await file.close(); }
      try { await fs.link(temp, target); }
      catch (error) { if (!hasCode(error, 'EEXIST')) throw error; }
    } finally { await fs.unlink(temp); }
    await dir.sync();
    await verified(dir, sha, data.length, assetLimits.bytes);
    return sha;
  });
}
