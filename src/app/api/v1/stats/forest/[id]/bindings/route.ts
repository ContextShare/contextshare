import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { authenticateUi } from '@/lib/ui-auth';
import { SESSION_COOKIE, sha256Hex } from '@/lib/web-session';
import { statsError, statsFailure, statsReply } from '@/lib/session-stats/http';
import { reviewBinding } from '@/lib/session-stats/binding-repair';

export const dynamic = 'force-dynamic';

const id = z.string().min(1).max(256);
const requestSchema = z.union([
  z.object({action:z.literal('preview'), query:z.string().trim().max(180).optional()}).strict(),
  z.object({action:z.enum(['claim','restore','move']), confirmed:z.literal(true),
    session_id:id, source_id:id.nullable(), revision:id}).strict(),
]);

// Keep search terms out of URLs. Both preview and apply require the browser's CSRF token.
export async function POST(request: NextRequest, {params}: {params:{id:string}}) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return statsError(auth.code,auth.status);
    if (auth.actor.kind!=='user' || !auth.actor.isAdmin) return statsError('ADMIN_REQUIRED',403);
    const body = requestSchema.safeParse(await request.json().catch(()=>null));
    if (!body.success || request.nextUrl.search || !id.safeParse(params.id).success) return statsError('INVALID_REVIEW',400);
    const hash = sha256Hex(request.cookies.get(SESSION_COOKIE)!.value);
    return statsReply(await reviewBinding(auth.actor.userId,hash,params.id,body.data));
  } catch (error) {
    return statsFailure(error);
  }
}
