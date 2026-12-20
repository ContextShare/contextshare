import { open, readFile, readdir, readlink } from 'node:fs/promises';

export async function findThreadWriter(id) {
  let pid = process.ppid;
  while (process.platform === 'linux' && pid > 1) {
    const directory = `/proc/${pid}/fd`;
    for (const fd of await readdir(directory).catch(() => [])) {
      const path = await readlink(`${directory}/${fd}`).catch(() => '');
      if (path.endsWith(`/thread-writer-locks/${id}.lock`) || path.endsWith(`-${id}.jsonl`)) {
        return { fd: `${directory}/${fd}`, path };
      }
    }
    const status = await readFile(`/proc/${pid}/status`, 'utf8').catch(() => '');
    pid = Number(status.match(/^PPid:\s+(\d+)/m)?.[1]);
  }
}

export async function writerIsLive(owner) {
  return Boolean(owner && (await readlink(owner.fd).catch(() => '')) === owner.path);
}

export const turnId = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value) ? value : undefined;
export const PRESENCE_INTERVAL_MS = 5_000;

export async function completedTurn(hook, file) {
  if (hook.hook_event_name !== 'Stop') return;
  const supplied = turnId(hook.turn_id);
  if (supplied || !file) return supplied;
  const marker = await latestTurnMarker(file);
  return marker?.type === 'turn_aborted' ? undefined : turnId(marker?.turn_id);
}

// A thread writer can remain open after a turn completes, even when Stop was missed.
export async function currentActivity(file, activity, changedAt) {
  if (!file) return activity;
  const marker = await latestTurnMarker(file).catch(() => null);
  if (!marker || !Number.isFinite(marker.at) || marker.at < changedAt) return activity;
  return marker.type.endsWith('_started') ? 'working' : 'idle';
}

const turnMarkers = new Set(['task_complete', 'task_started', 'turn_complete', 'turn_completed', 'turn_started', 'turn_aborted']);
async function latestTurnMarker(file) {
  for await (const event of rolloutTail(file)) {
    if (event?.type === 'event_msg' && turnMarkers.has(event.payload?.type)) {
      return { type: event.payload.type, turn_id: event.payload.turn_id, at: Date.parse(event.timestamp) };
    }
  }
}

// Most checks need one block. After a watcher restart a fresh, identified
// turn can justify walking back to its start. Keep memory bounded even when
// a single tool result spans several blocks, and never parse a partial row.
export async function* rolloutTail(file, earlier = () => false) {
  const input = await open(file, 'r');
  try {
    const limit = 1024 * 1024, empty = Buffer.alloc(0);
    let end = (await input.stat()).size, suffix = empty;
    while (end) {
      const buffer = Buffer.alloc(Math.min(end, limit));
      end -= buffer.length;
      const { bytesRead } = await input.read(buffer, 0, buffer.length, end);
      if (bytesRead !== buffer.length) return;
      let right = bytesRead;
      while (right > 0) {
        const left = buffer.lastIndexOf(10, right - 1) + 1;
        const part = buffer.subarray(left, right);
        // A null suffix skips the rest of one oversized record.
        const row = !suffix || part.length + suffix.length > limit ? null :
          suffix.length ? Buffer.concat([part, suffix]) : part;
        if (!left && end) {
          suffix = row;
          break;
        }
        suffix = empty;
        right = left - 1;
        if (!row?.length) continue;
        let event;
        try { event = JSON.parse(row.toString('utf8')); } catch { continue; }
        if (event) yield event;
      }
      if (!earlier()) break;
    }
  } finally {
    await input.close();
  }
}
