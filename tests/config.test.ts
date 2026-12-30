import { describe, it, expect } from 'vitest';
import { validateRuntimeConfig } from '../src/lib/config';

const GOOD = {
  DATABASE_URL: 'postgresql://user:pass@host:5432/db?sslmode=require',
  PCP_INSTANCE_SECRET: 'a'.repeat(32),
  PCP_APP_URL: 'https://pcp.example.com',
};

describe('validateRuntimeConfig', () => {
  it('passes for a valid configuration', () => {
    const result = validateRuntimeConfig(GOOD);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it.each([
    { problem: 'missing', key: 'DATABASE_URL', value: '', severity: 'error' },
    { problem: 'malformed', key: 'DATABASE_URL', value: 'mysql://host/db', severity: 'error' },
    { problem: 'too short', key: 'PCP_INSTANCE_SECRET', value: 'short', severity: 'error' },
    { problem: 'missing', key: 'PCP_APP_URL', value: '', severity: 'warning' },
    { problem: 'unexpanded template', key: 'PCP_APP_URL', value: '${VERCEL_URL}', severity: 'error' },
  ])('reports $severity for $key ($problem)', ({ key, value, severity }) => {
    const result = validateRuntimeConfig({ ...GOOD, [key]: value });
    expect(result.ok).toBe(severity === 'warning');
    expect(result.issues).toContainEqual(expect.objectContaining({ key, severity }));
  });

  it('never includes the value in an issue', () => {
    const result = validateRuntimeConfig({ ...GOOD, PCP_INSTANCE_SECRET: 'super-secret-value-1234' });
    expect(JSON.stringify(result.issues)).not.toContain('super-secret-value');
  });
});
