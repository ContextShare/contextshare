import { NextRequest, NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { artifactAccessCurrent, attachmentForbidden } from '@/lib/artifact-access';
import { db } from '@/lib/db';
import { attachments, messages } from '@/lib/schema';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { authorizeSession } from '@/lib/session-access';
import { serviceInternalError } from '@/lib/service-route';

export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    if (!await artifactAccessCurrent(request, auth.actor, 'core')) return attachmentForbidden();
    const denied = await authorizeSession(auth.actor, params.id, 'Unable to list attachments');
    if (denied) return authErrorResponse(denied);
    const rows = await db.select({ id: attachments.id, messageId: attachments.messageId, filename: attachments.filename,
      mimeType: attachments.mimeType, sizeBytes: attachments.sizeBytes }).from(attachments)
      .innerJoin(messages, and(eq(messages.id, attachments.messageId), eq(messages.sessionId, attachments.sessionId)))
      .where(eq(attachments.sessionId, params.id));
    if (!await artifactAccessCurrent(request, auth.actor, 'core', params.id)) return attachmentForbidden();
    return NextResponse.json({ attachments: rows }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) { return serviceInternalError('Unable to list attachments', 'media/session lookup', 'attachment lookup failed', error); }
}
