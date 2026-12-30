import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { db } from './db';
import type { importReceipts } from './schema';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Receipt = typeof importReceipts.$inferSelect;

// Replays must match the original role, provider timestamp AND unmodified bytes.
// In particular, a later genuine turn repeating the same words is not suppressed.
export function receiptIndex(rows: Receipt[]) {
  const index = new Map(rows.map(r => [`${r.role}:${r.providerTimestamp.getTime()}:${r.contentSha256}`, r]));
  return (msg: {role: string; content: string; provider_timestamp?: string | null}) => {
    if (!index.size || !msg.provider_timestamp) return undefined;
    const digest = createHash('sha256').update(msg.content).digest('hex');
    return index.get(`${msg.role}:${Date.parse(msg.provider_timestamp)}:${digest}`);
  };
}

export async function lastImportOrdinal(tx: Tx, id: string) {
  // Every writer shares the same sequence, even if a previously imported
  // turn at the end of a session has been removed by its owner.
  const [row] = await tx.execute<{n:number}>(sql`SELECT greatest(0,
    (SELECT max(ordinal) FROM messages WHERE session_id=${id}),
    (SELECT max(ordinal) FROM import_compaction_receipts WHERE session_id=${id}),
    (SELECT max(ordinal) FROM chatgpt_import_receipts WHERE session_id=${id})
  ) AS n`);
  return row.n;
}
