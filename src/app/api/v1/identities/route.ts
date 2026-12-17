import { NextRequest, NextResponse } from 'next/server';
import { and, desc, eq, sql } from 'drizzle-orm';
import { authenticateUi, authErrorResponse } from '@/lib/ui-auth';
import { db } from '@/lib/db';
import { events, identities, users } from '@/lib/schema';
import { createId } from '@/lib/auth';
import { logError } from '@/lib/logging';

export const dynamic = 'force-dynamic';

// Preserve PostgreSQL microseconds when confirming a specific link. A JS
// Date alone would lose precision for a rapidly unlinked and re-linked account.
const linkRevision = sql<string>`extract(epoch from ${identities.linkedAt})::text`;

/** Admin: list linked platform identities, or (non-admin) your own. */
export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);
    const query = db
      .select({
        principal: identities.principal,
        user_id: identities.userId,
        display_name: users.displayName,
        link_method: identities.linkMethod,
        linked_at: identities.linkedAt,
        revision: linkRevision,
      })
      .from(identities)
      .innerJoin(users, eq(users.id, identities.userId))
      .orderBy(desc(identities.linkedAt));
    const rows = auth.actor.isAdmin ? await query : await query.where(eq(identities.userId, auth.actor.userId));
    return NextResponse.json({ identities: rows }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    logError({ consequence: 'Unable to list identities', moduleProcess: 'identity administration / list identities', cause: 'identity query failed', error });
    return NextResponse.json({ error: 'Unable to list identities: identity administration / list identities - identity query failed', code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

/** Unlink a principal. The admin panel supplies the owner and revision it displayed. */
export async function DELETE(request: NextRequest) {
  try {
    const auth = await authenticateUi(request);
    if ('error' in auth) return authErrorResponse(auth);

    const body = await request.json().catch(() => ({}));
    const principal = typeof body?.principal === 'string' ? body.principal : '';
    const guarded = body?.expected_user_id !== undefined || body?.expected_revision !== undefined;
    if (guarded && (typeof body.expected_user_id !== 'string' || typeof body.expected_revision !== 'string')) {
      return NextResponse.json({ error: 'Provide the expected owner and link revision.', code: 'VALIDATION_ERROR' }, { status: 400 });
    }
    const actor = auth.actor;
    const removed = await db.transaction(async tx => {
      const [link] = await tx.delete(identities).where(and(
        eq(identities.principal, principal),
        actor.isAdmin ? undefined : eq(identities.userId, actor.userId),
        guarded ? eq(identities.userId, body.expected_user_id) : undefined,
        guarded ? eq(linkRevision, body.expected_revision) : undefined,
      )).returning({ userId: identities.userId });
      if (!link) return false;
      await tx.insert(events).values({
        id: createId('evt'),
        action: 'identity.unlinked',
        actor: 'human',
        detailsJson: { principal, user_id: link.userId, by: actor.userId },
        createdAt: new Date(),
      });
      return true;
    });
    if (!removed) {
      if (guarded) return NextResponse.json({ error: 'This link has changed. Refresh and review it again.', code: 'STALE_LINK' }, { status: 409 });
      return NextResponse.json({ error: 'Unable to unlink identity: identity administration / identity lookup - principal is not linked', code: 'NOT_FOUND' }, { status: 404 });
    }
    return NextResponse.json({ success: true, principal });
  } catch (error) {
    logError({ consequence: 'Unable to unlink identity', moduleProcess: 'identity administration / unlink identity', cause: 'identity delete or audit insert failed', error });
    return NextResponse.json({ error: 'Unable to unlink identity: identity administration / unlink identity - identity delete or audit insert failed', code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}
