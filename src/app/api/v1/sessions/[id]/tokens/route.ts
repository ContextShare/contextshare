import { NextResponse, NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { sessionTokens } from '@/lib/schema';
import { validationError } from '@/lib/route-error';
import { changeToken } from '@/lib/token-route';
import { mintSessionTokenRecord } from '@/lib/token-store';
import { sessionRequest } from '@/lib/session-route';
import { createTokenSchema } from '@/lib/validations';
import { tokenMetadata } from '@/lib/token-expiration';
import { buildRecordingUrl, resolveAppBaseUrl } from '@/lib/recording-url';
import { buildAgentInstruction, buildExportInstruction, buildImportInstruction, buildMinimalInstruction, normalizeRecordingMode } from '@/lib/agent-protocol';
import { desc, eq } from 'drizzle-orm';

export const dynamic = 'force-dynamic';

/** List token metadata (never the secret) so the UI can show status. */
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  return sessionRequest(request, params.id, {
    consequence: 'Unable to list tokens', access: 'Unable to manage session tokens',
    moduleProcess: 'session token administration / token list query',
    cause: 'token metadata query failed',
  }, async () => {
    const rows = await db
      .select({
        id: sessionTokens.id,
        name: sessionTokens.name,
        canRenameSession: sessionTokens.canRenameSession,
        revoked: sessionTokens.revoked,
        createdAt: sessionTokens.createdAt,
        expiresAt: sessionTokens.expiresAt,
        lastUsedAt: sessionTokens.lastUsedAt,
      })
      .from(sessionTokens)
      .where(eq(sessionTokens.sessionId, params.id))
      .orderBy(desc(sessionTokens.createdAt));

    const now = new Date();
    const tokens = rows.map((row) => ({
      id: row.id,
      name: row.name,
      can_rename_session: row.canRenameSession,
      ...tokenMetadata(row, now),
    }));

    return NextResponse.json({ tokens });
  });
}

/** Rename and/or revoke an issued token. Revoked tokens are rejected everywhere. */
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  return sessionRequest(request, params.id, {
    consequence: 'Unable to update token', access: 'Unable to manage session tokens',
    moduleProcess: 'session token administration / manage token update',
    cause: 'token lookup, rename, revoke update, or audit event insert failed',
  }, () => changeToken(request, 'update', { sessionId: params.id }));
}

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  return sessionRequest(request, params.id, {
    consequence: 'Unable to create token', access: 'Unable to manage session tokens',
    moduleProcess: 'session token administration / create scoped token transaction',
    cause: 'session lookup, token hash, token insert, or audit event insert failed',
  }, async () => {
    const validation = createTokenSchema.safeParse(await request.json().catch(() => null));
    if (!validation.success) return validationError('Unable to create token',
      'session token administration / request validation', validation.error.errors);

    const { name: requested, purpose, can_rename_session, expires_in } = validation.data;
    const resume = purpose === 'resume';
    const minted = await mintSessionTokenRecord({
      actor: 'human', sessionId: params.id, name: requested, canRename: can_rename_session,
      transcriptOnly: resume, expiresIn: expires_in,
    });
    if (!minted) return NextResponse.json({
      error: 'Unable to create token: session token administration / session lookup - session not found', code: 'NOT_FOUND',
    }, { status: 404 });

    const { token, name, expiresIn, expiresAt, createdAt, canRenameSession } = minted;
    const mode = normalizeRecordingMode(minted.mode);
    const baseUrl = resolveAppBaseUrl(request.nextUrl.origin);
    const recordingUrl = buildRecordingUrl(baseUrl, params.id);

    if (resume) {
      return NextResponse.json({ success: true, session_id: params.id, recording_url: recordingUrl,
        access_token: token, expires_at: expiresAt?.toISOString() }, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    // The token (and the instruction containing it) are returned ONLY here.
    return NextResponse.json({
      success: true,
      token,
      access_token: token,
      recording_url: recordingUrl,
      minimal_instruction: buildMinimalInstruction(recordingUrl, token),
      instruction: buildAgentInstruction(recordingUrl, token, mode),
      import_instruction: buildImportInstruction(recordingUrl, token, mode),
      export_instruction: buildExportInstruction(recordingUrl, token, mode),
      session_id: params.id,
      name,
      can_rename_session: canRenameSession,
      recording_mode: mode,
      expires_in: expiresIn,
      expires_at: expiresAt ? expiresAt.toISOString() : null,
      status: 'active',
      created_at: createdAt.toISOString(),
    });
  });
}

/** Permanently delete a token from the database (undo countdown completed). */
export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  return sessionRequest(request, params.id, {
    consequence: 'Unable to delete token', access: 'Unable to manage session tokens',
    moduleProcess: 'session token administration / permanent token deletion',
    cause: 'token lookup or delete failed',
  }, () => changeToken(request, 'delete', { sessionId: params.id }));
}
