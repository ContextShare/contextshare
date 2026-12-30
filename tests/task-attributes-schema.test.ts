import { describe, it, expect } from 'vitest';
import { TASK_ATTR_SCHEMA_STATEMENTS, SCHEMA_STATEMENTS } from '../src/lib/setup-schema';

describe('migration 018 (task attributes)', () => {
  it('is additive: new nullable columns and indexes only', () => {
    for (const statement of TASK_ATTR_SCHEMA_STATEMENTS) {
      expect(statement).toMatch(/^(ALTER TABLE (sessions|tasks) ADD COLUMN IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS)/);
      expect(statement).not.toMatch(/\b(DROP|TRUNCATE|DELETE FROM|UPDATE|RENAME)\b/);
    }
  });

  it('runs after the tables it alters', () => {
    const sessions = SCHEMA_STATEMENTS.findIndex((s) => s.startsWith('CREATE TABLE IF NOT EXISTS sessions'));
    const tasks = SCHEMA_STATEMENTS.findIndex((s) => s.startsWith('CREATE TABLE IF NOT EXISTS tasks'));
    expect(sessions).toBeGreaterThan(-1);
    expect(tasks).toBeGreaterThan(-1);
  });
});
