import { NextRequest, NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { sessions } from '@/lib/schema';
import { verifyScopedToken } from '@/lib/middleware';
import { boundedJson } from '@/lib/bounded-body';
import { completionId, presenceReport, recordSessionPresence, validLease } from '@/lib/session-presence-store';

const reporterKind = z.enum(['codex', 'opencode']);
const fullReport = presenceReport.extend({ reporter: reporterKind, completion_id: completionId.optional() }).strict();
const completionOnly = z.object({ reporter: reporterKind, completion_id: completionId }).strict();
const report = z.union([fullReport, completionOnly]);

export async function POST(request: NextRequest, { params }: { params: { key: string } }) {
  const auth = await verifyScopedToken(request);
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const token = auth.token;
  if (!token.permissions.create_sessions || token.scope === 'session')
    return NextResponse.json({ error: 'Session writer required' }, { status: 403 });
  const data = report.safeParse(await boundedJson(request, 4096));
  if (!data.success || ('run' in data.data && !validLease(data.data)))
    return NextResponse.json({ error: 'Invalid presence report' }, { status: 400 });
  const [session] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        eq(sessions.externalKey, params.key),
        token.scope === 'folder' ? eq(sessions.topicId, token.folderId ?? '') : undefined,
      ),
    )
    .limit(1);
  if (!session) return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  const { reporter, completion_id, ...fields } = data.data;
  const accepted = await recordSessionPresence(session.id, { reporter, lease: 'run' in fields ? fields : undefined,
    completions: completion_id ? [completion_id] : [],
  });
  if (!accepted) return NextResponse.json({ error: 'Lease ended or replaced' }, { status: 409 });
  return new NextResponse(null, { status: 204 });
}
