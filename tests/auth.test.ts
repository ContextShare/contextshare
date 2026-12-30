import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { generateToken, generateSalt, hashToken, verifyToken, createId } from '../src/lib/auth';
import { bearerToken } from '../src/lib/auth-failure';

describe('auth', () => {
  it('requires the exact Bearer prefix and leaves the credential untouched for its verifier', () => {
    const area = 'Unable to authenticate: session token validation';
    for (const header of [null, '', 'Bearer', 'bearer token', 'Bearer\ttoken', 'Basic token']) {
      expect(bearerToken(header, area)).toEqual({
        error: `${area} / bearer header validation - missing or invalid authorization header`,
        code: 'UNAUTHORIZED', status: 401,
      });
    }
    expect(bearerToken('Bearer ', area)).toBe('');
    expect(bearerToken('Bearer  token ', area)).toBe(' token ');
  });

  describe('generateToken', () => {
    it('should generate a 64-character hex string', () => {
      const token = generateToken();
      expect(token).toHaveLength(64);
      expect(token).toMatch(/^[a-f0-9]+$/);
    });

    it('should generate unique tokens', () => {
      const token1 = generateToken();
      const token2 = generateToken();
      expect(token1).not.toBe(token2);
    });
  });

  describe('hashToken and verifyToken', () => {
    it.each([
      { name: 'should hash and verify correctly', change: 'none', expected: true },
      { name: 'should reject incorrect tokens', change: 'token', expected: false },
      { name: 'should reject wrong salt', change: 'salt', expected: false },
    ])('$name', async ({ change, expected }) => {
      const token = generateToken();
      const salt = generateSalt();
      const suppliedSalt = change === 'salt' ? generateSalt() : salt;
      const hash = await hashToken(token, salt);
      const suppliedToken = change === 'token' ? generateToken() : token;
      expect(hash).toBeDefined();
      expect(await verifyToken(suppliedToken, hash, suppliedSalt)).toBe(expected);
    });
  });

  describe('createId', () => {
    it('should create ID with prefix', () => {
      const id = createId('test');
      expect(id).toMatch(/^test_\d{13}_[a-f0-9]{8}$/);
    });

    it('should create unique IDs', () => {
      const id1 = createId('test');
      const id2 = createId('test');
      expect(id1).not.toBe(id2);
    });
  });
});
