import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { createId, generateToken } from './auth';
import { authenticateUi } from './ui-auth';
import { ImportFailure, importResponse, importError, label, uuid } from './chatgpt-import-http';
import { db } from './db';
import { activeAccount, oidcMember } from './oidc-access';
import { events } from './schema';
import type { LifecycleTx } from './session-writer-lock';
import { resolveExpiresAt } from './token-expiration';
import { csrfMatches, CSRF_HEADER, SESSION_COOKIE, sha256Hex } from './web-session';
import type { WebPluginToken } from './web-plugins-contract';

export const issueTokenSchema = z.object({
  name:label(80).default('ChatGPT userscript'),
  expires_in:z.enum(['1h','24h','7d','30d']).default('30d'),
}).strict();
export const revokeTokenSchema = z.object({token_id:uuid, revoke:z.literal(true)}).strict();
type Change = z.infer<typeof issueTokenSchema> | z.infer<typeof revokeTokenSchema>;

const metadata = sql`id,name,created_at,expires_at,last_used_at,
  CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at<=clock_timestamp() THEN 'expired'
    ELSE 'active' END AS status`;

// Read and validate the bounded body before taking any locks, then verify the
// same session and owner again inside the transaction that performs the write.
export async function withImportOwner<T>(request: NextRequest, read: () => Promise<T>,
  run: (tx: LifecycleTx, owner: string, body: T, sessionHash: string) => Promise<object>, status = 200) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return importResponse({code:auth.code,error:auth.error},auth.status);
    if (auth.actor.kind !== 'user' || auth.method !== 'oidc') {
      throw new ImportFailure(403,'ACCOUNT_REQUIRED','Sign in with your identity provider.');
    }
    const body = await read();
    const result = await db.transaction(async tx => {
      const sessionHash = await lockImportOwner(tx,request,auth.userId);
      return run(tx,auth.userId,body,sessionHash);
    });
    // A failed code check can still commit a bounded attempt counter.
    if (result instanceof ImportFailure) return importError(result);
    return importResponse(result,status);
  } catch (error) {
    return importError(error);
  }
}

async function lockImportOwner(tx: LifecycleTx, request: NextRequest, owner: string) {
  const cookie = request.cookies.get(SESSION_COOKIE)?.value;
  if (!cookie) throw new ImportFailure(401,'SESSION_EXPIRED','Please sign in again.');
  const sessionHash = sha256Hex(cookie);
  const account = await activeAccount(tx,owner,sessionHash,'share');
  if (!account?.allowed || !account.oidc) throw new ImportFailure(403,'ACCOUNT_REQUIRED','Please sign in with your identity provider.');
  if (request.method !== 'GET' && !csrfMatches(request.headers.get(CSRF_HEADER),account.csrf_hash)) {
    throw new ImportFailure(403,'CSRF_REJECTED','Reload the page and try again.');
  }
  return sessionHash;
}

export async function listImportTokens(tx: LifecycleTx, owner: string) {
  const tokens = await tx.execute<WebPluginToken>(sql`SELECT ${metadata} FROM chatgpt_import_tokens
    WHERE owner_id=${owner} ORDER BY created_at DESC,id`);
  return Array.from(tokens);
}

async function auditToken(tx: LifecycleTx, actor: string, id: string, action: 'issued' | 'revoked') {
  await tx.insert(events).values({id:createId('evt'),actor,
    action:'chatgpt_import.'+action,detailsJson:{token_id:id}});
}

async function revokeImportToken(tx: LifecycleTx, owner: string, id: string, actor: string) {
  const updated = await tx.execute(sql`UPDATE chatgpt_import_tokens SET revoked_at=clock_timestamp()
    WHERE owner_id=${owner} AND id=${id}::uuid AND revoked_at IS NULL RETURNING id`);
  if (updated.length) await auditToken(tx,actor,id,'revoked');
  else {
    const existing = await tx.execute(sql`SELECT 1 FROM chatgpt_import_tokens
      WHERE owner_id=${owner} AND id=${id}::uuid`);
    if (!existing.length) throw new ImportFailure(404,'NOT_FOUND','Import token not found.');
  }
  return {ok:true,id,revoked:true};
}

export async function issueImportToken(tx: LifecycleTx, owner: string, hash: string, change: z.infer<typeof issueTokenSchema>) {
  const id = randomUUID(), now = new Date();
  const expires = resolveExpiresAt(change.expires_in,now)!;
  const [record] = await tx.execute<WebPluginToken>(sql`INSERT INTO chatgpt_import_tokens
    (id,owner_id,token_hash,name,created_at,expires_at)
    VALUES (${id}::uuid,${owner},${hash},${change.name},${now.toISOString()},${expires.toISOString()})
    ON CONFLICT (token_hash) DO NOTHING
    RETURNING ${metadata}`);
  if (!record) throw new ImportFailure(409,'CREDENTIAL_IN_USE','Start a new pairing with a fresh credential.');
  await auditToken(tx,'user:'+owner,id,'issued');
  return record;
}

export async function manageImportTokens(tx: LifecycleTx, owner: string, change?: Change) {
  if (!change) return {tokens:await listImportTokens(tx,owner)};
  if ('revoke' in change) return revokeImportToken(tx,owner,change.token_id,'user:'+owner);
  const token = 'pcp_cgpt_'+generateToken();
  return {...await issueImportToken(tx,owner,sha256Hex(token),change),token};
}

export async function disconnectImportToken(tx: LifecycleTx, request: Request) {
  const {owner,id} = await lockImportToken(tx,readImportToken(request));
  return revokeImportToken(tx,owner,id,'chatgpt:'+id);
}

export function readImportToken(request: Request) {
  const match = /^Bearer (pcp_cgpt_[a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '');
  if (!match) throw tokenRejected();
  return sha256Hex(match[1]);
}

function tokenRejected() {
  return new ImportFailure(401,'IMPORT_TOKEN_REJECTED','Check or replace the ChatGPT import token.');
}

export async function lockImportToken(tx: LifecycleTx, hash: string) {
  const [token] = await tx.execute<{id:string; owner:string}>(sql`
    SELECT t.id,u.id AS owner FROM chatgpt_import_tokens t JOIN users u ON u.id=t.owner_id
    WHERE t.token_hash=${hash} AND t.revoked_at IS NULL AND t.expires_at>clock_timestamp() AND ${oidcMember()}
    FOR UPDATE OF t FOR SHARE OF u`);
  if (!token) throw tokenRejected();
  return token;
}

export async function markImportUsed(tx: LifecycleTx, id: string) {
  const result = await tx.execute(sql`UPDATE chatgpt_import_tokens SET last_used_at=clock_timestamp()
    WHERE id=${id}::uuid AND revoked_at IS NULL AND expires_at>clock_timestamp() RETURNING id`);
  if (!result.length) throw tokenRejected();
}
