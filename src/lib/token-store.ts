import { eq } from 'drizzle-orm';
import { createId, generateSalt, generateToken, hashToken } from './auth';
import { db } from './db';
import { events, sessions, sessionTokens } from './schema';
import { uniqueTokenName } from './session-store';
import { DEFAULT_EXPIRATION, resolveExpiresAt, type ExpirationChoice } from './token-expiration';

// Keep secrets and lookup prefixes out of both session token lists and exports.
export const sessionTokenMetadataFields = {
  name: sessionTokens.name,
  canRenameSession: sessionTokens.canRenameSession,
  revoked: sessionTokens.revoked,
  createdAt: sessionTokens.createdAt,
  expiresAt: sessionTokens.expiresAt,
  lastUsedAt: sessionTokens.lastUsedAt,
};

export async function newTokenSecret() {
  const token = generateToken();
  const salt = generateSalt();
  const tokenHash = await hashToken(token, salt);
  return { token, stored: { salt, tokenHash, tokenPrefix: token.substring(0, 16) } };
}

/** Call after the UI or manager gate has authorized the target session. */
export async function mintSessionTokenRecord(opts: {
  actor: 'human' | 'manager';
  sessionId: string;
  name?: string;
  canRename?: boolean;
  transcriptOnly?: boolean;
  expiresIn?: ExpirationChoice;
}) {
  const { actor, sessionId, transcriptOnly } = opts;
  const [session] = await db.select({ title: sessions.title, mode: sessions.mode })
    .from(sessions).where(eq(sessions.id, sessionId));
  if (!session) return null;

  const name = await uniqueTokenName(sessionId, opts.name, `${session.title} access token`);
  const canRenameSession = !transcriptOnly && (opts.canRename ?? false);
  const expiresIn = transcriptOnly ? '1h' : opts.expiresIn ?? (actor === 'human' ? DEFAULT_EXPIRATION : 'never');
  const requestedAt = actor === 'human' ? new Date() : undefined;
  const { token, stored } = await newTokenSecret();
  // The immutable ID distinguishes transcript-only credentials even after renaming.
  const tokenId = createId(transcriptOnly ? 'resume' : 'tok');
  const createdAt = requestedAt ?? new Date();
  const expiresAt = resolveExpiresAt(expiresIn, createdAt);

  await db.insert(sessionTokens).values({
    id: tokenId, sessionId, ...stored, name, canRenameSession, expiresAt, createdAt,
  });
  await db.insert(events).values({
    id: createId('evt'), sessionId, action: 'token.created', actor, createdAt,
    detailsJson: { token_id: tokenId, token_name: name, ...(actor === 'human' ? { expires_in: expiresIn } : {}) },
  });
  return { tokenId, token, name, canRenameSession, mode: session.mode, expiresIn, expiresAt, createdAt };
}
