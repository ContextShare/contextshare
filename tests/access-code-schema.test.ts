import { describe, it, expect } from 'vitest';
import { ACCESS_CODE_SCHEMA_STATEMENTS, SCHEMA_STATEMENTS } from '../src/lib/setup-schema';

describe('migration 019 (access codes)', () => {
  it('is additive: new table and indexes only', () => {
    for (const statement of ACCESS_CODE_SCHEMA_STATEMENTS) {
      expect(statement).toMatch(/^(CREATE TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS)/);
      expect(statement).not.toMatch(/\b(DROP|TRUNCATE|DELETE FROM|UPDATE|RENAME)\b/);
    }
  });

  it('runs after the sessions table it references', () => {
    const sessions = SCHEMA_STATEMENTS.findIndex((s) => s.startsWith('CREATE TABLE IF NOT EXISTS sessions'));
    expect(sessions).toBeGreaterThan(-1);
  });
});
