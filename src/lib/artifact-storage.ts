import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { StorageMap } from './artifacts';

// The app may know its configured bind source. A mount namespace alone
// cannot prove the host path. Never enumerate unrelated mounts in the UI.
async function isMount(target: string): Promise<boolean | null> {
  if (process.platform !== 'linux') return null;
  try {
    const body = await fs.readFile('/proc/self/mountinfo', 'utf8');
    return body.split('\n').some(line => {
      const mount = line.split(' ', 6)[4]?.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
      return mount === target;
    });
  } catch { return null; }
}

export async function storageMap(admin: boolean): Promise<StorageMap> {
  const dir = process.env.PCP_BLOB_DIR || '';
  const host = process.env.PCP_BLOB_HOST_DIR || '';
  const container = path.isAbsolute(dir) ? path.resolve(dir) : null;
  const [mounted, space] = container
    ? await Promise.all([isMount(container), admin ? fs.statfs(container).catch(() => null) : null])
    : [null, null] as const;
  return {
    configured: !!container,
    container,
    host: admin && container && path.isAbsolute(host) ? path.resolve(host) : null,
    mounted,
    available_bytes: space ? space.bavail * space.bsize : null,
    capacity_bytes: space ? space.blocks * space.bsize : null,
  };
}
