import { readFile } from 'node:fs/promises';

// Check the opened directory's own mount ID as well as its mountpoint. A
// replaced directory must never silently fall back to the container layer.
export async function isAssetMount(root: string, fd: number) {
  const [info, mounts] = await Promise.all([
    readFile('/proc/self/fdinfo/' + fd, 'utf8'), readFile('/proc/self/mountinfo', 'utf8'),
  ]);
  const id = /^mnt_id:\s*(\d+)$/m.exec(info)?.[1];
  return !!id && mounts.split('\n').some(line => {
    const fields = line.split(' ', 6);
    const target = fields[4]?.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
    return fields[0] === id && target === root && fields[5]?.split(',').includes('rw');
  });
}
