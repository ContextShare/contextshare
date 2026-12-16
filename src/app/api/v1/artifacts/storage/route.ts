import { NextResponse, type NextRequest } from 'next/server';
import { artifactAccessCurrent } from '@/lib/artifact-access';
import { storageMap } from '@/lib/artifact-storage';
import { taskStorage } from '@/lib/task-assets/storage';
import { authenticateUi } from '@/lib/ui-auth';

export const dynamic = 'force-dynamic';

function reply(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

// Only the Artifacts settings panel requests storage details. No task, path
// or session input can select a filesystem, and file listings omit these maps.
export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return reply({ code: auth.code }, auth.status);
    const actor = auth.actor;
    const denied = () => reply({ code: 'STORAGE_FORBIDDEN' }, 403);
    if (actor.kind !== 'user' || !await artifactAccessCurrent(request, actor, 'explorer')) return denied();
    if (request.nextUrl.search) return reply({ code: 'INVALID_FILTER' }, 400);
    const [task, attachments] = await Promise.all([taskStorage(actor.isAdmin), storageMap(actor.isAdmin)]);
    if (!await artifactAccessCurrent(request, actor, 'explorer')) return denied();
    return reply({ task, attachments });
  } catch {
    return reply({ code: 'STORAGE_UNAVAILABLE' }, 503);
  }
}
