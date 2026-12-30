import { createHash } from 'node:crypto';

export function sha256Hex(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}

/** Preserve the caller's key order and JSON encoding for existing revisions and receipts. */
export const sha256Json = (value: unknown) => sha256Hex(JSON.stringify(value));
