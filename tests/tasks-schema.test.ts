import { describe, it, expect } from 'vitest';
import { TASK_SCHEMA_STATEMENTS, SCHEMA_STATEMENTS } from '../src/lib/setup-schema';

describe('migration 017 (tasks)', () => {
  it('is additive: new tables, nullable or defaulted columns, indexes; nothing destructive', () => {
    for (const statement of TASK_SCHEMA_STATEMENTS) {
      expect(statement).toMatch(/^(CREATE TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS|ALTER TABLE sessions ADD COLUMN IF NOT EXISTS)/);
      expect(statement).not.toMatch(/\b(DROP|TRUNCATE|DELETE FROM|UPDATE|RENAME)\b/);
    }
  });

  it('runs after the topics and projects tables it references', () => {
    const topics = SCHEMA_STATEMENTS.findIndex((s) => s.startsWith('CREATE TABLE IF NOT EXISTS topics'));
    const projects = SCHEMA_STATEMENTS.findIndex((s) => s.startsWith('CREATE TABLE IF NOT EXISTS projects'));
    const tasks = SCHEMA_STATEMENTS.findIndex((s) => s.startsWith('CREATE TABLE IF NOT EXISTS tasks'));
    expect(topics).toBeGreaterThan(-1);
    expect(projects).toBeGreaterThan(-1);
    expect(tasks).toBeGreaterThan(topics);
    expect(tasks).toBeGreaterThan(projects);
  });
});
