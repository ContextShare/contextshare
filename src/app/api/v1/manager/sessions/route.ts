import { NextResponse, NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import { managerRequest } from '@/lib/manager-route';
import { db } from '@/lib/db';
import { sessions, topics, tasks } from '@/lib/schema';
import { createSessionRecord, findSessionByExternalKey, stampSessionIdentity } from '@/lib/manager-store';
import { mintSessionTokenRecord } from '@/lib/token-store';
import { buildRecordingUrl, resolveAppBaseUrl } from '@/lib/recording-url';
import { normalizeExternalKey } from '@/lib/external-key';
import { agentTaskTitle } from '@/lib/agent-task-title';

export const dynamic = 'force-dynamic';

/**
 * Scoped-token session creation: `POST /api/v1/manager/sessions` with
 * Authorization: Bearer <scoped-token>. Requires `create_sessions`; when
 * `mint_tokens` is granted it also mints a never-expiring session token and
 * returns it. A folder-scoped token is forced into its own folder.
 */
export async function POST(request: NextRequest) {
  return managerRequest(request, {
    permission: 'create_sessions', consequence: 'Unable to create session',
    operation: 'create session transaction', cause: 'internal error occurred',
    logCause: 'permission check, folder lookup, session insert, token mint, or audit event insert failed',
  }, async tok => {
    const body = await request.json().catch(() => ({}));
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined;
    const mode: 'wild' | 'exact' = body.mode === 'exact' ? 'exact' : 'wild';
    const agentName = typeof body.agent_name === 'string' && body.agent_name.trim() ? body.agent_name.trim() : null;
    const deviceId = typeof body.device_id === 'string' && body.device_id.trim() ? body.device_id.trim() : null;
    let taskId: string | null = null;
    if (typeof body.task_id === 'string' && body.task_id.trim()) {
      const requestedTaskId = body.task_id.trim();
      const [task] = await db.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, requestedTaskId)).limit(1);
      if (!task) {
        return NextResponse.json({ error: 'Unable to create session: scoped token manager / task lookup - task_id does not exist', code: 'NOT_FOUND' }, { status: 404 });
      }
      taskId = requestedTaskId;
    }
    let externalKey: string | null;
    try {
      externalKey = normalizeExternalKey(body.external_key);
    } catch (error) {
      return NextResponse.json(
        {
          error: `Unable to create session: scoped token manager / external key validation - ${error instanceof Error ? error.message : 'invalid external_key'}`,
          code: 'VALIDATION_ERROR',
        },
        { status: 400 },
      );
    }

    async function sessionResponse(session: Pick<typeof sessions.$inferSelect, 'id' | 'topicId' | 'title' | 'mode'>, created: boolean) {
      const minted = tok.permissions.mint_tokens ? await mintSessionTokenRecord({
        actor: 'manager', sessionId: session.id, name: created ? 'manager' : 'session-manager', canRename: true, expiresIn: 'never',
      }) : null;
      return NextResponse.json({
        success: true, created, session_id: session.id, title: session.title, folder_id: session.topicId,
        mode: session.mode, access_token: minted?.token ?? null,
        recording_url: buildRecordingUrl(resolveAppBaseUrl(request.nextUrl.origin), session.id),
      });
    }

    // An external key makes the create idempotent: a sync worker that retries
    // after a network failure must reuse its session rather than fork a new one.
    if (externalKey) {
      const existing = await findSessionByExternalKey(externalKey);
      if (existing) {
        if (tok.scope === 'folder' && existing.topicId !== tok.folderId) {
          return NextResponse.json({ error: 'Unable to create session: scoped token permissions / folder scope check - existing session is outside this folder', code: 'FORBIDDEN' }, { status: 403 });
        }
        if (agentName || deviceId || taskId) {
          await stampSessionIdentity(existing.id, { agentName: agentName ?? undefined, deviceId: deviceId ?? undefined });
          if (taskId) await db.update(sessions).set({ taskId, updatedAt: new Date() }).where(eq(sessions.id, existing.id));
        }
        return sessionResponse(existing, false);
      }
    }

    let folderId: string | null = null;
    if (tok.scope === 'folder') {
      folderId = tok.folderId;
    } else if (tok.scope === 'global') {
      if (typeof body.folder_id === 'string' && body.folder_id) {
        const [folder] = await db
          .select({ id: topics.id, archived: topics.archived })
          .from(topics)
          .where(eq(topics.id, body.folder_id));
        if (!folder || folder.archived) {
          return NextResponse.json(
            { error: 'Unable to create session: scoped token permissions / folder lookup - folder not found or archived', code: 'NOT_FOUND' },
            { status: 404 },
          );
        }
        folderId = body.folder_id;
      }
    } else {
      return NextResponse.json(
        { error: 'Unable to create session: scoped token permissions / scope check - session-scoped token cannot create sessions', code: 'FORBIDDEN' },
        { status: 403 },
      );
    }

    if ((agentName?.toLowerCase() === 'codex' || externalKey?.includes(':codex:')) && !agentTaskTitle(title)) {
      return NextResponse.json({ error: 'Unable to create session: Codex registration / task naming - supply a short action and target as title.', code: 'TASK_TITLE_REQUIRED' }, { status: 422 });
    }
    const { sessionId, title: finalTitle } = await createSessionRecord({
      topicId: folderId,
      title,
      mode,
      externalKey: externalKey ?? undefined,
      agentName,
      deviceId,
      taskId,
    });
    return sessionResponse({ id: sessionId, title: finalTitle, topicId: folderId, mode }, true);
  });
}
