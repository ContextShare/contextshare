import { promises as fs } from 'fs';
import { NextRequest, NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { artifactAccessCurrent, attachmentForbidden } from '@/lib/artifact-access';
import { db } from '@/lib/db';
import { attachments, messages } from '@/lib/schema';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { authorizeSession } from '@/lib/session-access';
import { blobPath } from '@/lib/media';
import { serviceInternalError } from '@/lib/service-route';

export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    if (!await artifactAccessCurrent(request, auth.actor, 'core')) return attachmentForbidden();
    const [attachment] = await db.select({
      sessionId: attachments.sessionId, filename: attachments.filename,
      mimeType: attachments.mimeType, blobSha256: attachments.blobSha256,
    }).from(attachments).innerJoin(messages, and(eq(messages.id, attachments.messageId), eq(messages.sessionId, attachments.sessionId)))
      .where(eq(attachments.id, params.id)).limit(1);
    if (!attachment || !/^[a-f0-9]{64}$/.test(attachment.blobSha256)) {
      return NextResponse.json({ error: 'Image unavailable: media/content lookup - attachment not found' }, { status: 404 });
    }
    const denied = await authorizeSession(auth.actor, attachment.sessionId, 'Unable to read attachment');
    if (denied) return authErrorResponse(denied);
    const headers: Record<string, string> = { 'Content-Type': attachment.mimeType, 'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(attachment.filename)}` };
    const bytes = process.env.PCP_MEDIA_ACCEL === '1' ? null : new Uint8Array(await fs.readFile(blobPath(attachment.blobSha256)));
    if (!await artifactAccessCurrent(request, auth.actor, 'core', attachment.sessionId)) return attachmentForbidden();
    // nginx may serve bytes only after the final authorization check.
    if (bytes === null) {
      headers['X-Accel-Redirect'] = `/_pcp_blobs/${attachment.blobSha256.slice(0, 2)}/${attachment.blobSha256}`;
    }
    return new NextResponse(bytes, { headers });
  } catch (error) { return serviceInternalError('Unable to read attachment', 'media/content lookup', 'stored image is unavailable', error); }
}
