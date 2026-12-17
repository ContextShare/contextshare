import { DEFAULT_CUTOFF_SECONDS, DEFAULT_REFRESH_SECONDS } from './site-preferences';

export const LEASE_MS = DEFAULT_CUTOFF_SECONDS * 1000;
export type Light = 'live' | 'problem';
export type Connection = 'working' | 'idle' | 'connected' | 'lost' | 'closed';
export type Lights = {
  sessions: Record<string, Light>; // Sync health, for the session table.
  connection: Record<string, Connection>;
  sync: Record<string, SyncSummary>;
  tasks: Record<string, 'live'>;
  sessionSeenAt: Record<string, number>;
  taskSeenAt: Record<string, number>;
  asOf: number;
  cutoffSeconds: number;
  refreshSeconds: number;
  // Only fresh reporters. No device, run or plugin identifiers leave PCP.
  leases: Array<{ id: string; until: number; connection: Connection }>;
};
export type SyncSummary = { state: 'synced' | 'queued' | 'failed' | 'conflict' | 'never'; cursor: number; confirmedAt: number | null; attemptedAt: number | null; lastError: string | null };
type Report = { id: string; taskId: string | null; state: string; seenAt: Date; activity?: 'working' | 'idle' | null; sync?: SyncSummary | null };

export function sessionActivityLight(lights: Lights, id: string): 'live' | undefined {
  const seen = lights.sessionSeenAt[id];
  return seen !== undefined && lights.asOf - seen < lights.cutoffSeconds * 1000 ? 'live' : undefined;
}

const rank: Record<Connection, number> = { closed: 0, lost: 0, connected: 1, idle: 2, working: 3 };

export function presenceLights(
  reports: Report[], parents: { id: string; parentId: string | null }[], now: number,
  { cutoffSeconds = DEFAULT_CUTOFF_SECONDS, refreshSeconds = DEFAULT_REFRESH_SECONDS } = {},
): Lights {
  const result: Lights = { sessions: {}, connection: {}, sync: {}, tasks: {}, sessionSeenAt: {}, taskSeenAt: {}, asOf: now,
    cutoffSeconds, refreshSeconds, leases: [] };
  const connectionSeen = new Map<string, number>();
  const parent = new Map(parents.map((t) => [t.id, t.parentId]));
  for (const row of reports) {
    if (row.sync) result.sync[row.id] = row.sync;
    else if (!result.sync[row.id]) result.sync[row.id] = { state: 'never', cursor: 0, confirmedAt: null, attemptedAt: null, lastError: null };
    const seen = row.seenAt.getTime();
    const until = seen + cutoffSeconds * 1000;
    const fresh = now < until;
    const connection = row.state === 'closed' ? 'closed' : fresh ? row.activity ?? 'connected' : 'lost';
    const previous = result.connection[row.id];
    if (!previous || rank[connection] > rank[previous] || (rank[connection] === rank[previous] && seen > (connectionSeen.get(row.id) ?? -Infinity))) {
      result.connection[row.id] = connection;
      connectionSeen.set(row.id, seen);
    }
    if (row.state === 'closed') continue;
    if (fresh) result.leases.push({ id: row.id, until, connection });
    if (!fresh || row.state !== 'synced') result.sessions[row.id] = 'problem';
    // Idle renews the connection, not the activity of this task or its ancestors.
    // Legacy reporters without an activity field still use heartbeat freshness.
    if (row.activity === 'idle') continue;
    result.sessionSeenAt[row.id] = Math.max(result.sessionSeenAt[row.id] ?? -Infinity, seen);
    if (result.sessions[row.id] !== 'problem') result.sessions[row.id] = 'live';
    let task = row.taskId;
    while (task && parent.has(task) && (result.taskSeenAt[task] ?? -Infinity) < seen) {
      result.taskSeenAt[task] = seen;
      if (fresh) result.tasks[task] = 'live';
      task = parent.get(task) ?? null;
    }
  }
  result.leases.sort((a, b) => a.until - b.until);
  return result;
}

/** Expire highlights between polls using elapsed time against the server snapshot. */
export function expireLights(snapshot: Lights, now: number): Lights {
  if (!snapshot.leases.length || snapshot.leases[0].until > now) return snapshot;
  const connection = { ...snapshot.connection };
  const sessions = { ...snapshot.sessions };
  const tasks = { ...snapshot.tasks };
  const leases = snapshot.leases.filter(lease => {
    if (lease.until > now) return true;
    connection[lease.id] = 'lost';
    sessions[lease.id] = 'problem';
    return false;
  });
  // A session can have two reporters. Expiring work can leave an idle connection.
  for (const lease of leases) {
    if (rank[lease.connection] > rank[connection[lease.id]]) connection[lease.id] = lease.connection;
  }
  for (const id of Object.keys(tasks)) {
    if (snapshot.taskSeenAt[id] + snapshot.cutoffSeconds * 1000 <= now) delete tasks[id];
  }
  return { ...snapshot, asOf: now, connection, sessions, tasks, leases };
}
