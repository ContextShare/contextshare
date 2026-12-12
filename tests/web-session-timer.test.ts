import { NextResponse } from 'next/server';
import { describe, expect, it } from 'vitest';
import { formatSessionTime, sessionDeadline, type SignedInUser } from '../src/lib/client-auth';
import { clearSessionCookies, CSRF_COOKIE, SESSION_COOKIE, SESSION_TTL_MS, setSessionCookies } from '../src/lib/web-session';

const user: SignedInUser = {
  user_id: 'u1', display_name: 'User', is_admin: false, method: 'oidc',
  server_time: '2026-12-12T23:30:00.000Z', session_expires_at: '2026-12-13T01:00:00.000Z',
};

describe('browser session countdown', () => {
  it('uses server time even on a fast device and catches up after a sleeping tab', () => {
    const now = Date.parse('2026-12-13T12:00:00Z');
    const deadline = sessionDeadline(user, now)!;
    expect(formatSessionTime(deadline - now)).toBe('01:30:00');
    expect(formatSessionTime(deadline - (now + 5_399_999))).toBe('00:00:01');
    expect(formatSessionTime(deadline - (now + 5_400_000))).toBe('00:00:00');
    expect(formatSessionTime(deadline - (now + 6_000_000))).toBe('00:00:00');
  });

  it('never invents an expiry for break-glass or missing timing data', () => {
    expect(sessionDeadline({ ...user, method: 'break_glass' })).toBeNull();
    expect(sessionDeadline({ ...user, session_expires_at: null })).toBeNull();
    expect(sessionDeadline({ ...user, server_time: '' })).toBeNull();
  });

  it('persists both cookies for the same fixed session and clears both on logout', () => {
    const response = new NextResponse();
    setSessionCookies(response, 'session', 'csrf');
    expect(formatSessionTime(SESSION_TTL_MS)).toBe('12:00:00');
    for (const name of [SESSION_COOKIE, CSRF_COOKIE]) {
      expect(response.cookies.get(name)).toMatchObject({
        secure: true, httpOnly: name === SESSION_COOKIE, maxAge: SESSION_TTL_MS / 1000,
      });
    }
    clearSessionCookies(response);
    for (const name of [SESSION_COOKIE, CSRF_COOKIE]) {
      expect(response.cookies.get(name)).toMatchObject({ value: '', maxAge: 0 });
    }
  });
});
