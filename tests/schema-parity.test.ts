import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { applyMigrations, migrations, schemaHistory, schemaStatements } from '../scripts/database-schema';
import {
  SCHEMA_STATEMENTS, IDENTITY_SCHEMA_STATEMENTS, SERVICE_SCHEMA_STATEMENTS, PROJECT_SCHEMA_STATEMENTS,
  BROKER_SCHEMA_STATEMENTS, TASK_SCHEMA_STATEMENTS, TASK_ATTR_SCHEMA_STATEMENTS,
  ACCESS_CODE_SCHEMA_STATEMENTS, SYNC_RECEIPT_SCHEMA_STATEMENTS,
  PLUGIN_INSTANCE_SCHEMA_STATEMENTS, PLUGIN_BIND_SCHEMA_STATEMENTS,
} from '../src/lib/setup-schema';

const folder = join(__dirname, '../drizzle');
const squash = (sql: string) => sql.replace(/\s+/g, ' ').trim();
const deploy = schemaStatements('test', 'deploy');
const common = {
  '0011_identity': IDENTITY_SCHEMA_STATEMENTS, '0012_service_sync': SERVICE_SCHEMA_STATEMENTS,
  '0013_projects': PROJECT_SCHEMA_STATEMENTS, '0014_broker': BROKER_SCHEMA_STATEMENTS,
  '0017_tasks': TASK_SCHEMA_STATEMENTS, '0018_task_attributes': TASK_ATTR_SCHEMA_STATEMENTS,
  '019_access_codes': ACCESS_CODE_SCHEMA_STATEMENTS,
};
const legacy = {
  ...common, '026_sync_receipts': SYNC_RECEIPT_SCHEMA_STATEMENTS, '028_plugin_bind_requests': PLUGIN_BIND_SCHEMA_STATEMENTS,
};

for (const [name, statements] of Object.entries(legacy)) {
  it(name + ' uses the complete DDL file and records its receipt separately', () => {
    const file = readFileSync(join(folder, name + '.sql'), 'utf8').replace(/^--.*$/gm, '');
    expect(squash(statements.join(';\n') + ';')).toBe(squash(file));
    for (const mode of ['deploy', 'setup'] as const)
      expect(schemaHistory(mode).join('\n')).toContain("'" + name.replace(/^00/, '0') + "'");
  });
}

it('retains all 73 historical DDL statements in the original setup and deployment orders', () => {
  // Digest the pre-consolidation arrays, including statement boundaries.
  const expected = Object.values(legacy).flat();
  expect(expected).toHaveLength(73);
  expect(createHash('sha256').update(JSON.stringify(expected.map(squash))).digest('hex'))
    .toBe('ed477afc9350fb0951d3445ac796b6f75fd3dcae8b03baf64ae74e57a2e5491a');
  const ddl = new Set(expected);
  expect(SCHEMA_STATEMENTS.filter(s => ddl.has(s))).toEqual(expected);
  expect(deploy.filter(s => ddl.has(s))).toEqual([
    ...Object.values(common).flat(), ...PLUGIN_BIND_SCHEMA_STATEMENTS, ...SYNC_RECEIPT_SCHEMA_STATEMENTS,
  ]);
});

it('keeps the 16 session, media and plugin statements in their original positions for each caller', () => {
  const ddl = (name: string) => readFileSync(join(folder, name + '.sql'), 'utf8')
    .replace(/^--.*$/gm, '').split(';').map(squash).filter(Boolean);
  const sessions = [...ddl('0008_scoped_tokens'), ...ddl('0009_session_links')];
  const media = [...ddl('0016_message_sync_keys'), ...ddl('0015_attachments')];
  const [table, index, snapshot] = ddl('027_plugin_instances');
  const tracking = [...ddl('023_import_compaction_receipts'), ...ddl('022_session_presence')];
  expect(PLUGIN_INSTANCE_SCHEMA_STATEMENTS.map(squash)).toEqual([snapshot, table, index]);

  const beforeMedia = [
    ...IDENTITY_SCHEMA_STATEMENTS, ...SERVICE_SCHEMA_STATEMENTS, ...PROJECT_SCHEMA_STATEMENTS, ...BROKER_SCHEMA_STATEMENTS,
  ];
  const afterMedia = [...TASK_SCHEMA_STATEMENTS, ...TASK_ATTR_SCHEMA_STATEMENTS, ...ACCESS_CODE_SCHEMA_STATEMENTS];
  const setup = [
    ...sessions, ...beforeMedia, ...afterMedia, ...SYNC_RECEIPT_SCHEMA_STATEMENTS,
    snapshot, table, index, ...PLUGIN_BIND_SCHEMA_STATEMENTS, ...tracking, ...media,
  ].map(squash);
  const shared = new Set(setup);
  expect(shared.size).toBe(73 + 16);
  expect(SCHEMA_STATEMENTS.map(squash).filter(s => shared.has(s))).toEqual(setup);
  expect(deploy.map(squash).filter(s => shared.has(s))).toEqual([
    ...sessions, ...beforeMedia, ...media, ...afterMedia, table, index,
    ...PLUGIN_BIND_SCHEMA_STATEMENTS, ...SYNC_RECEIPT_SCHEMA_STATEMENTS, snapshot, ...tracking,
  ].map(squash));
});

it('preserves historical statement grouping, checksums, constraints and the one-time credential correction', () => {
  const setup = schemaHistory('setup'), startup = schemaHistory('deploy');
  expect(startup).toEqual([setup[0], ...setup.slice(10), setup[4]]);
  expect(setup[4]).toContain("('005_default_token_rotates', 'reset_legacy_user_source')");
  expect(setup[4]).toContain("WHERE source = 'user' AND EXISTS (SELECT 1 FROM applied)");
  expect(setup.join('\n').match(/\('\d{3}_/g)).toHaveLength(29);
  expect(startup.join('\n').match(/\('\d{3}_/g)).toHaveLength(21);
  const fresh = schemaStatements("1'2", 'setup');
  expect(fresh[0]).toContain("DEFAULT '1''2'");
  expect(fresh[2]).toContain('external_key text UNIQUE');
  expect(deploy[2]).not.toContain('external_key text UNIQUE');
  for (const statements of [fresh, deploy]) {
    const receipt = statements.indexOf(SYNC_RECEIPT_SCHEMA_STATEMENTS[0]);
    expect(statements.findIndex(s => s.startsWith('ALTER TABLE sync_receipts'))).toBeGreaterThan(receipt);
    expect(statements.join('\n')).not.toContain('UPDATE tasks SET priority = 3');
  }
});

it('registers every numbered SQL file since 030 exactly once in historical execution order', () => {
  const files = readdirSync(folder).filter(file => /^\d{3}_.*\.sql$/.test(file) && Number(file.slice(0, 3)) >= 30);
  expect(migrations.map(name => name + '.sql').sort()).toEqual(files.sort());
  expect(migrations.slice(0, 3)).toEqual(['030_notifications', '032_notification_history', '031_connections']);
  expect(migrations.at(-1)).toBe('037_plugin_outdated_notifications');
  for (const name of migrations) {
    expect(readFileSync(join(folder, name + '.sql'), 'utf8')).toContain("'" + name + "'");
  }
});

it('locks before checking receipts, skips installed files and stops at the first failure', async () => {
  const calls: string[] = [];
  await expect(applyMigrations(async query => {
    calls.push(query);
    if (query === 'SQL 031_connections') throw new Error('migration failed');
  }, async name => {
    calls.push('check ' + name);
    return name === '030_notifications';
  }, async name => {
    calls.push('read ' + name);
    return 'SQL ' + name;
  })).rejects.toThrow('migration failed');
  expect(calls).toEqual([
    'SELECT pg_advisory_xact_lock(21980, 30)', 'check 030_notifications',
    'check 032_notification_history', 'read 032_notification_history', 'SQL 032_notification_history',
    'check 031_connections', 'read 031_connections', 'SQL 031_connections',
  ]);
});
