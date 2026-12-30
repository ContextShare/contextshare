import { createHash } from 'node:crypto';
import { count, gt, lt, sql } from 'drizzle-orm';
import { createId, generateToken } from './auth';
import { db } from './db';
import { pluginBindRequests } from './schema';

export const BIND_TTL_MS = 10 * 60 * 1000;
export const bindCodeHash = (code: string) => createHash('sha256').update(code).digest('hex');
export function bindCodeValid(code: string) { return /^pcpb_[a-f0-9]{64}$/.test(code) || /^[A-F0-9]{4}(?:-[A-F0-9]{4}){2}$/.test(code); }

type Enrollment = Pick<typeof pluginBindRequests.$inferInsert,
  'deviceId' | 'clientType' | 'label' | 'pluginVersion' | 'platform' | 'credentialHash' |
  'capabilities' | 'desiredConfig' | 'oauthClientId' | 'pendingCredential'>;

/** Both enrollment protocols share one capacity limit. Only the code the
 * owner approves belongs in the URL fragment. Poll secrets stay separate. */
export async function beginEnrollment(request: {nextUrl: URL}, device: Enrollment, code = 'pcpb_' + generateToken()) {
  const id = createId('pbr'), pollCode = generateToken(), expiresAt = new Date(Date.now() + BIND_TTL_MS);
  const created = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('plugin-bind-request-limit'))`);
    const now = new Date();
    await tx.delete(pluginBindRequests).where(lt(pluginBindRequests.expiresAt, now));
    const [row] = await tx.select({n: count()}).from(pluginBindRequests).where(gt(pluginBindRequests.expiresAt, now));
    if (row.n >= 1000) return false;
    await tx.insert(pluginBindRequests).values({...device, id, codeHash: bindCodeHash(code), pollHash: bindCodeHash(pollCode), expiresAt});
    return true;
  });
  if (!created) return;
  const configured = process.env.PCP_APP_URL?.trim();
  const url = new URL('/settings/plugin-bind', configured ? new URL(configured).origin : request.nextUrl.origin);
  const verification = url.href;
  url.hash = new URLSearchParams({bind_id: id, code}).toString();
  return {id, code, pollCode, expiresAt, verification, complete: url.href};
}
