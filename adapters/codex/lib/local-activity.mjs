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

// Read just the rollout tail for structured markers; never publish its contents.
export async function* rolloutTail(file) {
  const input = await open(file, 'r');
  try {
    const size = (await input.stat()).size;
    const buffer = Buffer.alloc(Math.min(size, 1024 * 1024));
    const { bytesRead } = await input.read(buffer, 0, buffer.length, size - buffer.length);
    for (const line of buffer.subarray(0, bytesRead).toString('utf8').split('\n').reverse()) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      yield event;
    }
  } finally {
    await input.close();
  }
}
