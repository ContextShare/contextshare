import { APP_VERSION } from './version';
import { barkIconUrl } from './bark-icon';
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

function deriveKey(purpose: string) {
  const secret = process.env.PCP_INSTANCE_SECRET?.trim();
  if (!secret || secret.length < 32) throw new Error('PCP instance secret is unavailable');
  return createHmac('sha256', secret).update(purpose).digest();
}

export function encryptBarkKey(key: string, userId: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey('pcp:bark:v1'), iv);
  cipher.setAAD(Buffer.from(userId));
  const encrypted = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function decryptBarkKey(value: string, userId: string) {
  const bytes = Buffer.from(value, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', deriveKey('pcp:bark:v1'), bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
}

export function authorizeNotificationWorker(header: string | null) {
  if (!header || !/^Bearer [0-9a-f]{64}$/.test(header)) return false;
  if ((process.env.PCP_INSTANCE_SECRET?.trim().length ?? 0) < 32) return false;
  return timingSafeEqual(Buffer.from(header.slice(7), 'hex'), deriveKey('pcp:notification-worker:v1'));
}

export async function sendBark(key: string, title: string, body: string, request = fetch): Promise<'sent' | 'retry' | 'rejected'> {
  try {
    const response = await request('https://api.day.app/push', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_key: key, title, body: `${body}\nPCP v${APP_VERSION}`, level: 'passive', group: 'PCP',
        icon: barkIconUrl(process.env.PCP_APP_URL),
      }),
    });
    if (response.status === 429 || response.status >= 500) return 'retry';
    if (!response.ok) return 'rejected';
    return (await response.json()).code === 200 ? 'sent' : 'rejected';
  } catch {
    return 'retry';
  }
}
