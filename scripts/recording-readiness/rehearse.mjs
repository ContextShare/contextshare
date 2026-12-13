import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import Database from 'better-sqlite3';
import { inventory } from './inventory.mjs';

const history = {
  tasks: 'id', sessions: 'id', messages: 'session_id, ordinal, id',
  session_continuations: 'destination_id', session_links: 'id', sync_receipts: 'session_id',
};
const access = {
  plugin_instances: 'id', connection_sessions: 'instance_id, session_id, purpose',
  session_tokens: 'id', scoped_tokens: 'id', access_codes: 'id',
  task_context_grants: 'instance_id, session_id, run_id',
};

function digest(db, tables, counts) {
  const hash = createHash('sha256');
  for (const [table, order] of Object.entries(tables)) {
    counts[table] = 0;
    hash.update(table);
    for (const row of db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).iterate()) {
      hash.update(JSON.stringify(row));
      counts[table]++;
    }
  }
  return hash.digest('hex');
}

export function fingerprint(db) {
  const counts = {};
  return { history: digest(db, history, counts), access: digest(db, access, counts), counts };
}

export function verify(db, baseline) {
  const result = fingerprint(db);
  if (!isDeepStrictEqual(result, baseline)) {
    throw Error('Cannot verify rollback: recording rehearsal / history or access metadata changed');
  }
  return { history: result.history, access: result.access };
}

export function rehearse(source, asOf) {
  const report = inventory(source, asOf);
  const baseline = fingerprint(source);
  const copy = new Database(source.serialize());
  try {
    const before = verify(copy, baseline);
    let staged, decisions;
    copy.exec('BEGIN');
    try {
      copy.exec('CREATE TABLE recording_review(session_id TEXT PRIMARY KEY, disposition TEXT NOT NULL)');
      const insert = copy.prepare('INSERT INTO recording_review VALUES (?, ?)');
      for (const session of report.sessions) {
        insert.run(session.id, session.reasons.length ? 'hold' : 'candidate');
      }
      decisions = copy.prepare(`SELECT disposition, count(*) AS total FROM recording_review
        GROUP BY disposition ORDER BY disposition`).all();
      staged = verify(copy, baseline);
    } finally {
      copy.exec('ROLLBACK');
    }
    if (copy.prepare("SELECT 1 FROM sqlite_schema WHERE name='recording_review'").get()) {
      throw Error('Cannot verify rollback: recording rehearsal / staged decisions remain');
    }
    const rolledBack = verify(copy, baseline);
    verify(source, baseline);
    return { asOf, counts: baseline.counts, decisions, before, staged, rolledBack };
  } finally {
    copy.close();
  }
}
