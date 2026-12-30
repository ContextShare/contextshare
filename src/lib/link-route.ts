import { NextResponse, type NextRequest } from 'next/server';
import type { SQL } from 'drizzle-orm';
import { createSessionLink, deleteSessionLink, listSessionLinks } from './link-store';
import { validationError } from './route-error';
import { createSessionLinkSchema } from './validations';

const area = 'session link administration';

export async function readLinks(id: string, visible: SQL | undefined) {
  return NextResponse.json({ links: await listSessionLinks(id, visible) });
}

export async function addLink(request: NextRequest, id: string,
  authorize: (target: string) => Promise<NextResponse | null>) {
  const parsed = createSessionLinkSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return validationError('Unable to create link', area + ' / request validation', parsed.error.errors);
  const { to_session_id: target, label } = parsed.data;
  if (id === target) return validationError('Unable to create link', area + ' / target validation',
    undefined, 'cannot link a session to itself');
  const denied = await authorize(target);
  if (denied) return denied;
  return NextResponse.json({ success: true, ...await createSessionLink(id, target, label) });
}

export async function removeLink(request: NextRequest, id: string, visible: SQL | undefined) {
  const body = await request.json().catch(() => null);
  const linkId = typeof body?.link_id === 'string' ? body.link_id.trim() : '';
  if (!linkId) return validationError('Unable to delete link', area + ' / link_id validation',
    undefined, 'link_id is required');
  await deleteSessionLink(id, linkId, visible);
  return NextResponse.json({ success: true, id: linkId, deleted: true });
}
