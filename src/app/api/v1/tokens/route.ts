import { authorizeSession, visibleSessionsFilter } from '@/lib/session-access';
import { NextResponse, NextRequest } from 'next/server';
import { and, inArray, eq } from 'drizzle-orm';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { db } from '@/lib/db';
import { scopedTokens, topics, sessions, events } from '@/lib/schema';
import { createId, generateToken, generateSalt, hashToken } from '@/lib/auth';
import { routeFailure } from '@/lib/route-error';
import { createScopedTokenSchema, manageScopedTokenSchema } from '@/lib/validations';
import { DEFAULT_EXPIRATION, resolveExpiresAt, tokenStatus } from '@/lib/token-expiration';
import { normalizePermissions } from '@/lib/scoped-token';
import type { TokenScope } from '@/lib/scoped-token';

function tokenVisibility(actor: import('@/lib/ui-auth').UiActor) {
  if (actor.isAdmin) return undefined;
  return and(eq(scopedTokens.scope,'session'),inArray(scopedTokens.sessionId, db.select({id:sessions.id}).from(sessions).where(visibleSessionsFilter(actor))));
}

export const dynamic = 'force-dynamic';

/** List scoped-token metadata (never the secret) for the global token manager. */
export async function GET(request: NextRequest) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) return authErrorResponse(authResult);

    const rows = await db.select().from(scopedTokens).where(tokenVisibility(authResult.actor)).orderBy(scopedTokens.createdAt);
    const now = new Date();
    const tokens = rows.map((row) => ({
      id: row.id,
      name: row.name,
      scope: row.scope,
      folder_id: row.folderId ?? null,
      session_id: row.sessionId ?? null,
      permissions: normalizePermissions(row.permissionsJson, row.scope as TokenScope),
      status: tokenStatus({ revoked: row.revoked, expiresAt: row.expiresAt }, now),
      created_at: row.createdAt,
      expires_at: row.expiresAt,
      last_used_at: row.lastUsedAt,
    }));

    return NextResponse.json({ tokens });
  } catch (error) {
    return routeFailure(error, 'Unable to list scoped tokens', 'scoped token administration / token list query',
      'scoped token query failed');
  }
}

/** Create a scoped token and return it once. */
export async function POST(request: NextRequest) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) return authErrorResponse(authResult);

    const body = await request.json().catch(() => ({}));
    const validation = createScopedTokenSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { error: 'Unable to create scoped token: scoped token administration / request validation - invalid request body', code: 'VALIDATION_ERROR', details: validation.error.errors },
        { status: 400 },
      );
    }

    const { name, scope, folder_id, session_id, permissions } = validation.data;
    if (!authResult.actor.isAdmin) {
      if (scope !== 'session' || !session_id) return NextResponse.json({ error: 'Unable to issue token: credential scope exceeds your session access', code: 'FORBIDDEN' }, { status: 403 });
      const denied = await authorizeSession(authResult.actor, session_id, 'Unable to issue token');
      if (denied) return authErrorResponse(denied);
    }
    const expiresIn = validation.data.expires_in || DEFAULT_EXPIRATION;

    if (scope === 'folder') {
      const [folder] = await db.select({ id: topics.id }).from(topics).where(eq(topics.id, folder_id!));
      if (!folder) {
        return NextResponse.json({ error: 'Unable to create scoped token: scoped token administration / folder lookup - folder not found', code: 'NOT_FOUND' }, { status: 404 });
      }
    }
    if (scope === 'session') {
      const [session] = await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, session_id!));
      if (!session) {
        return NextResponse.json({ error: 'Unable to create scoped token: scoped token administration / session lookup - session not found', code: 'NOT_FOUND' }, { status: 404 });
      }
    }

    const token = generateToken();
    const salt = generateSalt();
    const tokenHash = await hashToken(token, salt);
    const tokenId = createId('stk');
    const now = new Date();
    const expiresAt = resolveExpiresAt(expiresIn, now);
    const normalizedPermissions = normalizePermissions({ create_folders:false,delete_folders:false,create_sessions:false,delete_sessions:false,mint_tokens:false,rename_sessions:false,read_all:false,manage_projects:false,...permissions }, scope);

    await db.insert(scopedTokens).values({
      id: tokenId,
      tokenHash,
      salt,
      tokenPrefix: token.substring(0, 16),
      name,
      scope,
      folderId: scope === 'folder' ? folder_id : null,
      sessionId: scope === 'session' ? session_id : null,
      permissionsJson: normalizedPermissions as never,
      revoked: false,
      createdAt: now,
      expiresAt,
    });

    await db.insert(events).values({
      id: createId('evt'),
      sessionId: scope === 'session' ? session_id : null,
      topicId: scope === 'folder' ? folder_id : null,
      action: 'token.created',
      actor: 'human',
      detailsJson: { token_id: tokenId, token_name: name, scope, permissions: normalizedPermissions },
      createdAt: now,
    });

    return NextResponse.json({
      success: true,
      token,
      access_token: token,
      id: tokenId,
      name,
      scope,
      folder_id: scope === 'folder' ? folder_id : null,
      session_id: scope === 'session' ? session_id : null,
      permissions: normalizedPermissions,
      expires_in: expiresIn,
      expires_at: expiresAt ? expiresAt.toISOString() : null,
      status: 'active',
      created_at: now.toISOString(),
    });
  } catch (error) {
    return routeFailure(error, 'Unable to create scoped token', 'scoped token administration / create scoped token transaction',
      'lookup, hash, insert, or audit event insert failed',
      'folder/session lookup, token hash, token insert, or audit event insert failed');
  }
}

/** Rename and/or revoke a scoped token. */
export async function PATCH(request: NextRequest) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) return authErrorResponse(authResult);

    const body = await request.json().catch(() => ({}));
    const validation = manageScopedTokenSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { error: 'Unable to update scoped token: scoped token administration / request validation - provide token_id and a new name or revoke: true', code: 'VALIDATION_ERROR', details: validation.error.errors },
        { status: 400 },
      );
    }

    const [token] = await db.select().from(scopedTokens).where(and(eq(scopedTokens.id, validation.data.token_id),tokenVisibility(authResult.actor)));
    if (!token) {
      return NextResponse.json({ error: 'Unable to update scoped token: scoped token administration / token lookup - token not found', code: 'NOT_FOUND' }, { status: 404 });
    }

    if (validation.data.name !== undefined) {
      await db.update(scopedTokens).set({ name: validation.data.name }).where(eq(scopedTokens.id, token.id));
    }
    if (validation.data.revoke === true && !token.revoked) {
      await db.update(scopedTokens).set({ revoked: true }).where(eq(scopedTokens.id, token.id));
    }

    await db.insert(events).values({
      id: createId('evt'),
      sessionId: token.sessionId,
      topicId: token.folderId,
      action: validation.data.revoke === true ? 'token.revoked' : 'token.renamed',
      actor: 'human',
      detailsJson: { token_id: token.id, token_name: token.name },
      createdAt: new Date(),
    });

    return NextResponse.json({ success: true, id: token.id, revoked: validation.data.revoke === true || token.revoked });
  } catch (error) {
    return routeFailure(error, 'Unable to update scoped token', 'scoped token administration / manage scoped token update',
      'lookup, update, or audit event insert failed',
      'token lookup, rename/revoke update, or audit event insert failed');
  }
}

/** Permanently delete a scoped token. */
export async function DELETE(request: NextRequest) {
  try {
    const authResult = await authenticateUi(request);
    if ('error' in authResult) return authErrorResponse(authResult);

    const body = await request.json().catch(() => ({}));
    const tokenId = typeof body.token_id === 'string' ? body.token_id.trim() : '';
    if (!tokenId) {
      return NextResponse.json({ error: 'Unable to delete scoped token: scoped token administration / token_id validation - token_id is required', code: 'VALIDATION_ERROR' }, { status: 400 });
    }

    const [token] = await db.select().from(scopedTokens).where(and(eq(scopedTokens.id, tokenId),tokenVisibility(authResult.actor)));
    if (!token) {
      return NextResponse.json({ error: 'Unable to delete scoped token: scoped token administration / token lookup - token not found', code: 'NOT_FOUND' }, { status: 404 });
    }

    await db.delete(scopedTokens).where(eq(scopedTokens.id, token.id));

    await db.insert(events).values({
      id: createId('evt'),
      sessionId: token.sessionId,
      topicId: token.folderId,
      action: 'token.deleted',
      actor: 'human',
      detailsJson: { token_id: token.id, token_name: token.name },
      createdAt: new Date(),
    });

    return NextResponse.json({ success: true, id: token.id, deleted: true });
  } catch (error) {
    return routeFailure(error, 'Unable to delete scoped token', 'scoped token administration / permanent token deletion',
      'token lookup or delete failed');
  }
}
