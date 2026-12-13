import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { syntheticBackup, asOf } from '../scripts/recording-readiness/fixture.mjs';
import { inventory } from '../scripts/recording-readiness/inventory.mjs';
import { fingerprint, rehearse, verify } from '../scripts/recording-readiness/rehearse.mjs';

describe('legacy recording readiness (synthetic only)', () => {
  let source: ReturnType<typeof syntheticBackup>;
  beforeEach(() => { source = syntheticBackup(); });
  afterEach(() => { source.close(); });

  function varyFixture(sql: string) {
    source.pragma('query_only = OFF');
    source.exec(sql);
    source.pragma('query_only = ON');
  }

  it('requires read-only input and never changes the backup', () => {
    const before = source.serialize();
    expect(() => source.exec('CREATE TABLE forbidden(id TEXT)')).toThrow(/readonly/);
    expect(inventory(source, asOf)).toEqual(inventory(source, asOf));
    expect(source.serialize().equals(before)).toBe(true);
    source.pragma('query_only = OFF');
    expect(() => inventory(source, asOf)).toThrow(/query-only/);
    expect(() => rehearse(source, asOf)).toThrow(/query-only/);
  });

  it('holds both copies including archives, not matching IDs under other owners or agents', () => {
    const report = inventory(source, asOf);
    expect(report.duplicates).toEqual([{ reason: 'copiedNativeId', sessions: ['copy', 'original'] }]);
    const reasons = Object.fromEntries(report.sessions.map(row => [row.id, row.reasons]));
    expect(reasons.original).toContain('copiedNativeId');
    expect(reasons.copy).toContain('copiedNativeId');
    expect(reasons.imported).toEqual(['unowned', 'taskless', 'unbound', 'noCurrentUpload']);
    expect(reasons.opaque).toContain('ambiguousKey');
    expect(reasons.alternate).toEqual(expect.arrayContaining(['multipleDevices', 'alternateDevice', 'unmatchedKey']));
    expect(reasons.clean).toEqual([]);
  });

  it('separates legacy and unknown clients, direct scopes, upload grants and reads', () => {
    const report = inventory(source, asOf);
    expect(report.clients).toContainEqual(expect.objectContaining({ id: 'old', version: 'legacy', syncReady: false }));
    expect(report.clients).toContainEqual(expect.objectContaining({ id: 'unknown', version: 'unknown' }));
    expect(report.grants).toEqual(expect.arrayContaining([
      { session: 'original', client: 'direct', source: 'scope', purpose: 'upload', current: true },
      { session: 'original', client: 'handoff', source: 'scope', purpose: 'resume', current: true },
      { session: 'original', client: 'old', source: 'grant', purpose: 'resume', current: true },
      { session: 'clean', client: 'old', source: 'grant', purpose: 'upload', current: false },
      { session: 'clean', client: 'retired', source: 'grant', purpose: 'upload', current: false },
    ]));
    expect(report.credentials).toMatchObject({
      temporaryLink: { current: 1, idleExpired: 1 }, sessionToken: { current: 1, revoked: 1 },
      transcriptHandoff: { current: 1 }, managerReview: { current: 1 },
      sessionScoped: { expired: 1 }, preserveContextRead: { current: 1 },
    });
    expect(JSON.stringify(report)).not.toMatch(/fixture text|00000000-|tok_old|resume_read|alice|bob/);
    varyFixture("UPDATE access_codes SET last_used_at='2026-12-12T11:00:00Z' WHERE id='idle'");
    expect(inventory(source, asOf).credentials.temporaryLink.current).toBe(2);
  });

  it('never infers missing identity from an upload or accepts foreign evidence', () => {
    varyFixture(`UPDATE plugin_instances SET owner_user_id='bob' WHERE id='current';
      INSERT INTO connection_sessions VALUES ('current', 'imported', 'upload', 'desk:opencode:ses_claim', NULL)`);
    const report = inventory(source, asOf);
    expect(report.sessions.find(row => row.id === 'clean')?.reasons).toContain('foreignGrant');
    expect(report.sessions.find(row => row.id === 'imported')?.reasons)
      .toEqual(expect.arrayContaining(['unowned', 'unbound', 'foreignGrant']));
  });

  it('reports historical child tasks even when the source disappears', () => {
    expect(inventory(source, asOf).resumes).toEqual([{
      source_id: 'original', destination_id: 'resumed', parent_id: 'root',
      source_task: 'root', destination_task: 'old-child', destination_parent: 'root', status: 'historicalChild',
    }]);
    varyFixture('UPDATE session_continuations SET source_id=NULL');
    expect(inventory(source, asOf).resumes[0]).toMatchObject({ source_id: null, status: 'review' });
  });

  it('rehearses twice, preserving all projected rows and the serialized source', () => {
    const backup = source.serialize();
    const result = rehearse(source, asOf);
    expect(result.decisions).toEqual([{ disposition: 'candidate', total: 2 }, { disposition: 'hold', total: 7 }]);
    expect(result.counts).toMatchObject({ sessions: 9, messages: 11, tasks: 3, session_continuations: 1 });
    expect(result.before).toEqual(result.staged);
    expect(result.before).toEqual(result.rolledBack);
    expect(rehearse(source, asOf)).toEqual(result);
    expect(source.serialize().equals(backup)).toBe(true);
  });

  it.each([
    "UPDATE messages SET ordinal=3 WHERE id='answer'",
    "UPDATE messages SET content='different' WHERE id='correct'",
    "UPDATE sessions SET task_id='root' WHERE id='resumed'",
    "UPDATE sessions SET device_id='desk' WHERE id='copy'",
    "UPDATE session_continuations SET parent_id=NULL",
    "UPDATE connection_sessions SET expires_at=NULL WHERE instance_id='old'",
  ])('rejects equal row counts with changed data: %s', sql => {
    const baseline = fingerprint(source);
    varyFixture(sql);
    expect(() => verify(source, baseline)).toThrow(/metadata changed/);
  });

  it('refuses extra arguments without echoing their values', () => {
    const result = spawnSync(process.execPath, ['scripts/recording-readiness/cli.mjs', 'inventory',
      '--synthetic', '--apply', 'private-placeholder'], { env: { NODE_ENV: 'test' }, encoding: 'utf8' });
    expect(result.status).toBe(2);
    expect(result.stderr).not.toContain('private-placeholder');
    expect(result.stdout).toBe('');
  });
});
