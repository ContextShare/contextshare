import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';

const presets = ['smtp.gmail.com', 'smtp.office365.com', 'smtp.mail.yahoo.com', 'smtp.mail.me.com', 'smtp.fastmail.com'];
const dnsName = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export function smtpHosts() {
  const extras = (process.env.PCP_SMTP_ALLOWED_HOSTS ?? '').split(',').map(host => host.trim().toLowerCase());
  return [...new Set([...presets, ...extras.filter(host =>
    dnsName.test(host) && !isIP(host) && !host.endsWith('.localhost'))])];
}

// Only plain single addresses are accepted. Never parse caller-controlled
// display names, recipient lists, envelopes, attachments or arbitrary headers.
const address = z.string().max(254).email().regex(/^[A-Za-z0-9_+%.-]+@[A-Za-z0-9.-]+$/);
export function accountAddress(value: string | null): string | null {
  const parsed = address.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const clean = z.string().min(1).max(512).regex(/^[^\x00-\x1f\x7f]+$/);
const connection = z.object({
  host: z.string().trim().toLowerCase().regex(dnsName),
  port: z.union([z.literal(465),z.literal(587)]),
  tls: z.enum(['implicit','starttls']),
  username: clean, password: clean, sender: address,
}).strict().refine(value => (value.port === 465) === (value.tls === 'implicit'));
export const allowedConnection = connection.refine(value => smtpHosts().includes(value.host));
export type SmtpConnection = z.infer<typeof connection>;

function key(purpose:string) {
  const secret = process.env.PCP_INSTANCE_SECRET?.trim();
  if (!secret || secret.length < 32) throw new Error('SMTP credentials unavailable. The instance secret is missing or too short.');
  return createHmac('sha256',secret).update('pcp:smtp:v1:' + purpose).digest();
}

export function encryptConnection(id:string, value:SmtpConnection) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',key('connection'),iv);
  cipher.setAAD(Buffer.from(id));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64url');
}

export function decryptConnection(id:string, value:string): SmtpConnection | null {
  try {
    const bytes = Buffer.from(value,'base64url');
    const decipher = createDecipheriv('aes-256-gcm',key('connection'),bytes.subarray(0,12));
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(bytes.subarray(12,28));
    const json = Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8');
    return connection.parse(JSON.parse(json));
  } catch { return null; }
}

export function proof(id:string, encrypted:string, email:string, code?:string) {
  return createHmac('sha256',key(code === undefined ? 'verified' : 'challenge'))
    .update(JSON.stringify([id,encrypted,email,code])).digest('hex');
}

export function matchesProof(expected:string | null, supplied:string) {
  return !!expected && /^[a-f0-9]{64}$/.test(expected) && /^[a-f0-9]{64}$/.test(supplied)
    && timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(supplied,'hex'));
}
