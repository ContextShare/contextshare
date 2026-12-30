import { promises as fs } from 'fs';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { serviceRequest } from '@/lib/service-route';
import { db } from '@/lib/db';
import { attachments } from '@/lib/schema';
import { blobPath } from '@/lib/media';

export const dynamic = 'force-dynamic';
const schema = z.object({ session_key: z.string().max(300), attachment_id: z.string().max(100) }).strict();
export async function POST(request: NextRequest) {
  return serviceRequest(request, schema, {
    consequence: 'Unable to recall image', needsGrant: true,
    moduleProcess: 'media/grant read', cause: 'attachment storage is unavailable',
    async handle({ grant, body }) {
      const [attachment] = await db.select().from(attachments).where(eq(attachments.id, body.attachment_id)).limit(1);
      if (!attachment || !grant.readableSessionIds.includes(attachment.sessionId)) return NextResponse.json({ error: 'Image unavailable: media/grant authorization - attachment is outside this turn scope', code: 'FORBIDDEN' }, { status: 403 });
      if (!attachment.mimeType.startsWith('image/')) return NextResponse.json({ error: 'Image recall unavailable: media/type - voice is retained in PCP; use its recorded transcript for reasoning', code: 'MEDIA_TYPE' }, { status: 415 });
      const data = await fs.readFile(blobPath(attachment.blobSha256));
      return NextResponse.json({ data: data.toString('base64'), mime_type: attachment.mimeType }, { headers: { 'Cache-Control': 'no-store' } });
    },
  });
}
