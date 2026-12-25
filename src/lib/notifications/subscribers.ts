import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { LifecycleTx } from '../session-writer-lock';
import { accountAddress, decryptConnection, matchesProof, proof, smtpHosts } from './smtp-config';

export const emailId = z.string().regex(/^smtp(?:-[0-9a-f-]{36})?$/);
export const emailTarget = z.string().trim().max(254).refine(value => !!accountAddress(value));
export const siteSender = 'pcp:site-smtp:v1';

export type Mailbox = {
  id:string; email_target:string|null; verified_for:string|null; smtp_connection:string|null;
};

export async function readSender(tx:LifecycleTx) {
  const [row] = await tx.execute<{encrypted_config:string|null}>(sql`
    SELECT encrypted_config FROM notification_smtp_server WHERE id=1 FOR SHARE`);
  const encrypted = row?.encrypted_config;
  const config = encrypted ? decryptConnection(siteSender,encrypted) : null;
  return {encrypted, config, usable:!!config && smtpHosts().includes(config.host)};
}

// Existing verified inboxes retain the original proof binding after migration.
// No legacy user connection is decrypted, promoted or used to send email.
export function verified(userId:string, row:Mailbox) {
  const address = accountAddress(row.email_target);
  if (!address || !row.verified_for) return false;
  try {
    return matchesProof(row.verified_for, proof(userId,row.smtp_connection ?? row.id,address));
  } catch {
    // Keep other subscriptions editable when the instance secret is unavailable.
    return false;
  }
}

// A pending code is specific to one recipient and one version of the sender.
// Confirmed mailbox ownership survives a routine sender password rotation.
export function challenge(userId:string, id:string, encrypted:string, address:string, code:string) {
  return proof(userId,JSON.stringify([id,encrypted]),address,code);
}
