import { it, expect } from 'vitest';
import { expireLights, LEASE_MS, presenceLights, sessionActivityLight } from '../src/lib/presence';
const now = 100_000;
const tree = [{ id: 'child', parentId: 'root' }, { id: 'root', parentId: null }];
const report = (state: string, age = 0, id = 'session') => ({ id, taskId: 'child', state, seenAt: new Date(now - age) });

it('keeps sync warnings on sessions and only shows fresh activity on tasks and the dashboard', () => {
  for (const state of ['synced', 'unsynced']) {
    for (const age of [LEASE_MS - 1, LEASE_MS]) {
      const fresh = age < LEASE_MS;
      const result = presenceLights([report(state, age)], tree, now);
      expect(result.sessions.session).toBe(fresh && state === 'synced' ? 'live' : 'problem');
      expect(sessionActivityLight(result, 'session')).toBe(fresh ? 'live' : undefined);
      expect(result.tasks).toEqual(fresh ? { child: 'live', root: 'live' } : {});
      expect(result.sync.session.state).toBe('never');
      expect(result.taskSeenAt.root).toBe(now - age);
    }
  }
});
it('stops flashing on idle without losing connection state or sync warnings', () => {
  for (const state of ['synced', 'unsynced']) {
    const result = presenceLights([{ ...report(state), activity: 'idle' }], tree, now);
    expect(result.connection.session).toBe('idle');
    expect(result.sessions.session).toBe(state === 'synced' ? undefined : 'problem');
    expect(sessionActivityLight(result, 'session')).toBeUndefined();
    expect(result.tasks).toEqual({});
    expect(result.taskSeenAt).toEqual({});
  }
});

it('keeps working descendants live even with newer idle reports, until the last worker stops', () => {
  const idle = { ...report('synced'), activity: 'idle' as const };
  const working = { ...report('unsynced', 5000, 'worker'), activity: 'working' as const };
  for (const rows of [[working, idle], [idle, working]]) {
    const result = presenceLights(rows, tree, now);
    expect(result.tasks).toEqual({ child: 'live', root: 'live' });
    expect(result.taskSeenAt.root).toBe(now - 5000);
  }
  expect(presenceLights([idle, { ...working, state: 'closed' }], tree, now).tasks).toEqual({});
});
it('preserves latest heartbeat, sync warnings and live ancestors regardless of report order', () => {
  const reports = [report('synced'), report('unsynced', LEASE_MS), report('closed', 0, 'other')];
  for (const rows of [reports, [...reports].reverse()]) {
    const result = presenceLights(rows, tree, now);
    expect(result.sessions).toEqual({ session: 'problem' });
    expect(result.sessionSeenAt).toEqual({ session: now });
    expect(result.taskSeenAt.root).toBe(now);
    expect(result.tasks.root).toBe('live');
  }
  expect(presenceLights(reports, [], now).taskSeenAt).toEqual({});
  expect(presenceLights(reports, [{ id: 'child', parentId: 'child' }], now).tasks.child).toBe('live');
});

it('expires on the exact cutoff before the next poll and preserves live siblings', () => {
  expect(LEASE_MS).toBe(30_000);
  for (const cutoffSeconds of [20, 30, 300]) {
    const period = cutoffSeconds * 1000;
    const first = { ...report('synced', period - 10), activity: 'working' as const };
    const sibling = { ...report('unsynced', period - 100, 'second'), activity: 'working' as const };
    const snapshot = presenceLights([first, sibling], tree, now, { cutoffSeconds, refreshSeconds: 10 });
    expect(sessionActivityLight(expireLights(snapshot, now + 9), 'session')).toBe('live');
    const elapsed = expireLights(snapshot, now + 10);
    expect(elapsed.connection.session).toBe('lost');
    expect(sessionActivityLight(elapsed, 'session')).toBeUndefined();
    expect(elapsed.tasks.root).toBe('live');
    expect(sessionActivityLight(elapsed, 'second')).toBe('live');
    expect(expireLights(elapsed, now + 100).tasks).toEqual({});
    expect(snapshot.connection.session).toBe('working');
  }
});

it('falls back to fresh idle when work times out and never reopens an explicit close', () => {
  const idle = { ...report('synced'), activity: 'idle' as const };
  const worker = { ...report('synced', LEASE_MS - 1), activity: 'working' as const };
  const snapshot = presenceLights([idle, worker, report('closed', 0, 'explicit')], tree, now);
  expect(snapshot.leases.map(lease => lease.id)).toEqual(['session', 'session']);
  const elapsed = expireLights(snapshot, now + 1);
  expect(elapsed.connection).toEqual({ session: 'idle', explicit: 'closed' });
  expect(elapsed.tasks).toEqual({});
  expect(sessionActivityLight(elapsed, 'session')).toBeUndefined();
  expect(expireLights(elapsed, now + LEASE_MS).connection.session).toBe('lost');
});
