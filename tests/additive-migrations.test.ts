import { describe, expect, it } from 'vitest';
import {
  ACCESS_CODE_SCHEMA_STATEMENTS, PROJECT_SCHEMA_STATEMENTS, SCHEMA_STATEMENTS,
  SYNC_RECEIPT_SCHEMA_STATEMENTS, TASK_ATTR_SCHEMA_STATEMENTS, TASK_SCHEMA_STATEMENTS,
} from '../src/lib/setup-schema';

const additive = 'is additive: new tables, nullable or defaulted columns, indexes; nothing destructive';
const migrations = [
  {
    name: 'migration 013 (projects)', statements: PROJECT_SCHEMA_STATEMENTS, title: additive,
    allowed: /^(CREATE TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS|ALTER TABLE (sessions|messages) ADD COLUMN IF NOT EXISTS)/,
    column: /(NOT NULL DEFAULT|^ALTER TABLE \w+ ADD COLUMN IF NOT EXISTS \w+ text( REFERENCES [^ ]+ ON DELETE SET NULL)?$)/,
    order: 'runs after the identity tables it references', requires: ['users'], table: 'projects',
  },
  {
    name: 'migration 017 (tasks)', statements: TASK_SCHEMA_STATEMENTS, title: additive,
    allowed: /^(CREATE TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS|ALTER TABLE sessions ADD COLUMN IF NOT EXISTS)/,
    order: 'runs after the topics and projects tables it references', requires: ['topics', 'projects'], table: 'tasks',
  },
  {
    name: 'migration 018 (task attributes)', statements: TASK_ATTR_SCHEMA_STATEMENTS,
    title: 'is additive: new nullable columns and indexes only',
    allowed: /^(ALTER TABLE (sessions|tasks) ADD COLUMN IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS)/,
    order: 'runs after the tables it alters', requires: ['sessions', 'tasks'],
  },
  {
    name: 'migration 019 (access codes)', statements: ACCESS_CODE_SCHEMA_STATEMENTS,
    title: 'is additive: new table and indexes only',
    allowed: /^(CREATE TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS)/,
    order: 'runs after the sessions table it references', requires: ['sessions'],
  },
  {
    name: 'migration 026 (sync receipts)', statements: SYNC_RECEIPT_SCHEMA_STATEMENTS,
    title: 'only adds tables and indexes',
    allowed: /^(CREATE TABLE IF NOT EXISTS|CREATE INDEX IF NOT EXISTS)/,
    order: 'is applied after sessions exist', requires: ['sessions'], table: 'sync_receipts',
  },
];

const tableIndex = (name: string) => SCHEMA_STATEMENTS.findIndex(s => s.startsWith('CREATE TABLE IF NOT EXISTS ' + name));

for (const { name, statements, title, allowed, column, order, requires, table } of migrations) {
  describe(name, () => {
    it(title, () => {
      for (const statement of statements) {
        expect(statement).toMatch(allowed);
        expect(statement).not.toMatch(/\b(DROP|TRUNCATE|DELETE FROM|UPDATE|RENAME)\b/);
        if (column && statement.startsWith('ALTER TABLE')) expect(statement).toMatch(column);
      }
    });

    it(order, () => {
      for (const dependency of requires) {
        const index = tableIndex(dependency);
        expect(index, dependency).toBeGreaterThan(-1);
        if (table) expect(tableIndex(table), table).toBeGreaterThan(index);
      }
    });
  });
}
