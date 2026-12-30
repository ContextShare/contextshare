import { describe, it, expect } from 'vitest';
import { accessCodeStatus, ACCESS_CODE_IDLE_MS, ACCESS_CODE_ABSOLUTE_MS } from '../src/lib/access-code';

describe('accessCodeStatus', () => {
  const now = new Date('2026-01-01T00:00:00Z');
  const row = (partial: Partial<{ revoked: boolean; expiresAt: Date; lastUsedAt: Date }> = {}) => ({
    revoked: false,
    expiresAt: new Date(now.getTime() + ACCESS_CODE_ABSOLUTE_MS),
    lastUsedAt: now,
    ...partial,
  });

  const idleLimit = now.getTime() - ACCESS_CODE_IDLE_MS;
  it.each([
    { name: 'is active within both windows', changes: {}, status: 'active' },
    { name: 'revoked wins over everything', changes: { revoked: true }, status: 'revoked' },
    { name: 'expires at the 24h absolute cap', changes: { expiresAt: new Date(now.getTime() - 1) }, status: 'expired' },
    { name: 'idle-expires after 1h of inactivity', changes: { lastUsedAt: new Date(idleLimit - 1) }, status: 'idle_expired' },
    { name: 'is still active just inside the idle window', changes: { lastUsedAt: new Date(idleLimit + 1000) }, status: 'active' },
  ])('$name', ({ changes, status }) => {
    expect(accessCodeStatus(row(changes), now)).toBe(status);
  });
});
