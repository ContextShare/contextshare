import { NextResponse, NextRequest } from 'next/server';
import { and, eq, or, inArray } from 'drizzle-orm';
import { authErrorResponse } from '@/lib/ui-auth';
import { authorizeSession, canAccessSession, linkedPrincipalsFor } from '@/lib/session-access';
import { db } from '@/lib/db';
import { sessionLinks, sessions } from '@/lib/schema';
import { createId } from '@/lib/auth';
import { sessionRequest } from '@/lib/session-route';
import { createSessionLinkSchema } from '@/lib/validations';

export const dynamic = 'force-dynamic';

interface Params { id: string; }

/** List every link attached to a session, with the linked session's title. */
export async function GET(request: NextRequest, { params }: { params: Params }) {
  return sessionRequest(request, params.id, {
    consequence: 'Unable to list links', access: 'Unable to list session links',
    moduleProcess: 'session link administration / link list query',
    cause: 'link or session query failed',
  }, async authResult => {
    const rows = await db
      .select()
      .from(sessionLinks)
      .where(or(eq(sessionLinks.sessionA, params.id), eq(sessionLinks.sessionB, params.id)));

    const otherIds = rows.map((r) => (r.sessionA === params.id ? r.sessionB : r.sessionA));
    const linkedSessions = otherIds.length
      ? await db.select({
        id: sessions.id,
        title: sessions.title,
        ownerUserId: sessions.ownerUserId,
        principal: sessions.principal,
        sessionClass: sessions.sessionClass,
      }).from(sessions).where(inArray(sessions.id, otherIds))
      : [];

    // Non-admins only see links whose other end they may also see.
    const actor = authResult.actor;
    const linked = actor.isAdmin ? new Set<string>() : await linkedPrincipalsFor(actor.userId);
    const visible = linkedSessions.filter((s) => canAccessSession(actor, s, linked));
    const titleById = new Map(visible.map((s) => [s.id, s.title]));
    const links = rows.filter((r) => titleById.has(r.sessionA === params.id ? r.sessionB : r.sessionA)).map((r) => {
      const otherId = r.sessionA === params.id ? r.sessionB : r.sessionA;
      return {
        id: r.id,
        other_session_id: otherId,
        other_title: titleById.get(otherId) ?? null,
        label: r.label ?? null,
        created_at: r.createdAt,
      };
    });

    return NextResponse.json({ links });
  });
}

/** Create an undirected link between this session and another. */
export async function POST(request: NextRequest, { params }: { params: Params }) {
  return sessionRequest(request, params.id, {
    consequence: 'Unable to create link', access: 'Unable to link sessions',
    moduleProcess: 'session link administration / create link transaction',
    cause: 'internal error occurred',
    logCause: 'session lookup, link insert, or duplicate check failed',
  }, async authResult => {
    const body = await request.json().catch(() => ({}));
    const validation = createSessionLinkSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { error: 'Unable to create link: session link administration / request validation - invalid request body', code: 'VALIDATION_ERROR', details: validation.error.errors },
        { status: 400 },
      );
    }

    const toId = validation.data.to_session_id;
    if (toId === params.id) {
      return NextResponse.json(
        { error: 'Unable to create link: session link administration / target validation - cannot link a session to itself', code: 'VALIDATION_ERROR' },
        { status: 400 },
      );
    }

    const targetDenied = await authorizeSession(authResult.actor, toId, 'Unable to link sessions');
    if (targetDenied) return authErrorResponse(targetDenied);

    const sessionIds = [params.id, toId];
    const targets = await db.select({ id: sessions.id }).from(sessions).where(inArray(sessions.id, sessionIds));
    if (targets.length !== 2) {
      return NextResponse.json(
        { error: 'Unable to create link: session link administration / session lookup - one or both sessions not found', code: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    // Normalize order so the pair is unique regardless of direction.
    const sessionA = params.id < toId ? params.id : toId;
    const sessionB = params.id < toId ? toId : params.id;

    const [existing] = await db
      .select()
      .from(sessionLinks)
      .where(or(
        eq(sessionLinks.sessionA, sessionA),
        eq(sessionLinks.sessionB, sessionB),
      ));
    if (existing && existing.sessionA === sessionA && existing.sessionB === sessionB) {
      return NextResponse.json({ success: true, id: existing.id, label: existing.label, created_at: existing.createdAt, duplicate: true });
    }

    const id = createId('lnk');
    const now = new Date();
    await db.insert(sessionLinks).values({
      id,
      sessionA,
      sessionB,
      label: validation.data.label ?? null,
      createdAt: now,
    });

    return NextResponse.json({ success: true, id, label: validation.data.label ?? null, created_at: now.toISOString() });
  });
}

/** Remove a link by its id. */
export async function DELETE(request: NextRequest, { params }: { params: Params }) {
  return sessionRequest(request, params.id, {
    consequence: 'Unable to delete link', access: 'Unable to unlink sessions',
    moduleProcess: 'session link administration / permanent link deletion',
    cause: 'link delete failed',
  }, async () => {
    const body = await request.json().catch(() => ({}));
    const linkId = typeof body.link_id === 'string' ? body.link_id.trim() : '';
    if (!linkId) {
      return NextResponse.json(
        { error: 'Unable to delete link: session link administration / link_id validation - link_id is required', code: 'VALIDATION_ERROR' },
        { status: 400 },
      );
    }

    // Only links attached to the authorized session may be removed through it.
    await db.delete(sessionLinks).where(and(
      eq(sessionLinks.id, linkId),
      or(eq(sessionLinks.sessionA, params.id), eq(sessionLinks.sessionB, params.id)),
    ));
    return NextResponse.json({ success: true, id: linkId, deleted: true });
  });
}
