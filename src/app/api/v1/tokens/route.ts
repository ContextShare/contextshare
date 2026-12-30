import { authorizeSession } from '@/lib/session-access';
import { NextResponse, NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import { authErrorResponse } from '@/lib/ui-auth';
import { uiRequest } from '@/lib/ui-route';
import { db } from '@/lib/db';
import { scopedTokens, topics, sessions, events } from '@/lib/schema';
import { createId } from '@/lib/auth';
import { validationError } from '@/lib/route-error';
import { changeToken, tokenVisibility } from '@/lib/token-route';
import { newTokenSecret } from '@/lib/token-store';
import { createScopedTokenSchema } from '@/lib/validations';
import { DEFAULT_EXPIRATION, resolveExpiresAt, tokenMetadata } from '@/lib/token-expiration';
import { normalizePermissions } from '@/lib/scoped-token';
import type { TokenScope } from '@/lib/scoped-token';

export const dynamic = 'force-dynamic';

/** List scoped-token metadata (never the secret) for the global token manager. */
export async function GET(request: NextRequest) {
  return uiRequest(request, {
    consequence: 'Unable to list scoped tokens', access: 'signed-in',
    moduleProcess: 'scoped token administration / token list query', cause: 'scoped token query failed',
  }, async ({ actor }) => {
    const rows = await db.select().from(scopedTokens).where(tokenVisibility(actor)).orderBy(scopedTokens.createdAt);
    const now = new Date();
    const tokens = rows.map((row) => ({
      id: row.id,
      name: row.name,
      scope: row.scope,
      folder_id: row.folderId ?? null,
      session_id: row.sessionId ?? null,
      permissions: normalizePermissions(row.permissionsJson, row.scope as TokenScope),
      ...tokenMetadata(row, now),
    }));

    return NextResponse.json({ tokens });
  });
}

/** Create a scoped token and return it once. */
export async function POST(request: NextRequest) {
  return uiRequest(request, {
    consequence: 'Unable to create scoped token', access: 'signed-in',
    moduleProcess: 'scoped token administration / create scoped token transaction', cause: 'lookup, hash, insert, or audit event insert failed',
    logCause: 'folder/session lookup, token hash, token insert, or audit event insert failed',
  }, async ({ actor }) => {
    const body = await request.json().catch(() => ({}));
    const validation = createScopedTokenSchema.safeParse(body);
    if (!validation.success) return validationError('Unable to create scoped token',
      'scoped token administration / request validation', validation.error.errors);

    const { name, scope, folder_id, session_id, permissions } = validation.data;
    if (!actor.isAdmin) {
      if (scope !== 'session' || !session_id) return NextResponse.json({ error: 'Unable to issue token: credential scope exceeds your session access', code: 'FORBIDDEN' }, { status: 403 });
      const denied = await authorizeSession(actor, session_id, 'Unable to issue token');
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

    const { token, stored } = await newTokenSecret();
    const tokenId = createId('stk');
    const now = new Date();
    const expiresAt = resolveExpiresAt(expiresIn, now);
    const normalizedPermissions = normalizePermissions({ create_folders:false,delete_folders:false,create_sessions:false,delete_sessions:false,mint_tokens:false,rename_sessions:false,read_all:false,manage_projects:false,...permissions }, scope);

    await db.insert(scopedTokens).values({
      id: tokenId,
      ...stored,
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
  });
}

/** Rename and/or revoke a scoped token. */
export async function PATCH(request: NextRequest) {
  return uiRequest(request, {
    consequence: 'Unable to update scoped token', access: 'signed-in',
    moduleProcess: 'scoped token administration / manage scoped token update', cause: 'lookup, update, or audit event insert failed',
    logCause: 'token lookup, rename/revoke update, or audit event insert failed',
  }, ({ actor }) => changeToken(request, 'update', { actor }));
}

/** Permanently delete a scoped token. */
export async function DELETE(request: NextRequest) {
  return uiRequest(request, {
    consequence: 'Unable to delete scoped token', access: 'signed-in',
    moduleProcess: 'scoped token administration / permanent token deletion', cause: 'token lookup or delete failed',
  }, ({ actor }) => changeToken(request, 'delete', { actor }));
}
