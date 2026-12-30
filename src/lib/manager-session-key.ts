import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { sessions } from './schema';
import { normalizeExternalKey } from './external-key';

type Rejected = { response: NextResponse };

/** Decode path keys exactly once. A malformed escape or invalid key must fail
 * before any lookup. Optional JSON fields use normalizeExternalKey directly. */
export function managerSessionKey(rawKey: string, label: string): { externalKey: string } | Rejected {
  try {
    const externalKey = normalizeExternalKey(decodeURIComponent(rawKey));
    if (!externalKey) throw new Error('external key is required');
    return { externalKey };
  } catch (error) {
    const cause = error instanceof Error ? error.message : 'invalid external key';
    return { response: NextResponse.json({ error: `${label} - ${cause}`, code: 'VALIDATION_ERROR' }, { status: 400 }) };
  }
}

/** The project/sync callers already hold the global project write capability. */
export async function sessionByExternalKey(rawKey: string, consequence: string): Promise<{ id: string } | Rejected> {
  const parsed = managerSessionKey(rawKey, `${consequence}: session sync / external key validation`);
  if ('response' in parsed) return parsed;
  const [row] = await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.externalKey, parsed.externalKey)).limit(1);
  return row ?? { response: NextResponse.json({
    error: `${consequence}: session sync / session lookup - no session has this external key`, code: 'NOT_FOUND',
  }, { status: 404 }) };
}
