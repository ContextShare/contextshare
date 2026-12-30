import { describe, expect, it } from 'vitest';
import { SYNC_RECEIPT_SCHEMA_STATEMENTS, SCHEMA_STATEMENTS } from '../src/lib/setup-schema';

describe('migration 026 (sync receipts)', () => {
  it('only adds tables and indexes', () => {
    for (const statement of SYNC_RECEIPT_SCHEMA_STATEMENTS) {
      expect(statement).toMatch(/^(CREATE TABLE IF NOT EXISTS|CREATE INDEX IF NOT EXISTS)/);
      expect(statement).not.toMatch(/\b(DROP|TRUNCATE|DELETE FROM|UPDATE|RENAME)\b/);
    }
  });

  it('is applied after sessions exist', () => {
    const sessions = SCHEMA_STATEMENTS.findIndex((s) => s.startsWith('CREATE TABLE IF NOT EXISTS sessions'));
    const receipts = SCHEMA_STATEMENTS.findIndex((s) => s.startsWith('CREATE TABLE IF NOT EXISTS sync_receipts'));
    expect(receipts).toBeGreaterThan(sessions);
  });
});
