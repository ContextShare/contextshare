import { and, eq, inArray } from 'drizzle-orm';
import { NextResponse, type NextRequest } from 'next/server';
import { createId } from './auth';
import { db } from './db';
import { validationError } from './route-error';
import { events, scopedTokens, sessions, sessionTokens } from './schema';
import { visibleSessionsFilter } from './session-access';
import { uniqueTokenName } from './session-store';
import type { UiActor } from './ui-auth';
import { manageTokenSchema } from './validations';

export function tokenVisibility(actor: UiActor) {
  if (actor.isAdmin) return undefined;
  const visible = db.select({ id: sessions.id }).from(sessions).where(visibleSessionsFilter(actor));
  return and(eq(scopedTokens.scope, 'session'), inArray(scopedTokens.sessionId, visible));
}

type Target = { sessionId: string } | { actor: UiActor };

async function visibleToken(target: Target, id: string) {
  if ('sessionId' in target) {
    const [token] = await db.select({
      id: sessionTokens.id, name: sessionTokens.name, revoked: sessionTokens.revoked, sessionId: sessionTokens.sessionId,
    }).from(sessionTokens).where(and(eq(sessionTokens.id, id), eq(sessionTokens.sessionId, target.sessionId)));
    return token;
  }
  const [token] = await db.select({
    id: scopedTokens.id, name: scopedTokens.name, revoked: scopedTokens.revoked,
    sessionId: scopedTokens.sessionId, folderId: scopedTokens.folderId,
  }).from(scopedTokens).where(and(eq(scopedTokens.id, id), tokenVisibility(target.actor)));
  return token;
}

/** Session routes have already authorized the path session. Scoped routes
 * must always restrict the lookup by the signed-in actor's visibility. */
export async function changeToken(request: NextRequest, operation: 'update' | 'delete', target: Target) {
  const session = 'sessionId' in target;
  const consequence = `Unable to ${operation} ${session ? 'token' : 'scoped token'}`;
  const area = `${session ? 'session' : 'scoped'} token administration`;
  const body = await request.json().catch(() => ({}));
  let id: string, name: string | undefined, revoke = false;
  if (operation === 'delete') {
    id = typeof body?.token_id === 'string' ? body.token_id.trim() : '';
    if (!id) return validationError(consequence, `${area} / token_id validation`, undefined, 'token_id is required');
  } else {
    const parsed = manageTokenSchema.safeParse(body);
    if (!parsed.success) return validationError(consequence, `${area} / request validation`,
      parsed.error.errors, 'provide token_id and a new name or revoke: true');
    id = parsed.data.token_id;
    name = parsed.data.name;
    revoke = parsed.data.revoke === true;
  }

  const token = await visibleToken(target, id);
  if (!token) return NextResponse.json({
    error: `${consequence}: ${area} / token lookup - token not found${session ? ' for this session' : ''}`,
    code: 'NOT_FOUND',
  }, { status: 404 });
  const audit = (action: 'token.deleted' | 'token.revoked' | 'token.renamed', newName?: string) =>
    db.insert(events).values({
      id: createId('evt'), sessionId: token.sessionId, topicId: 'folderId' in token ? token.folderId : null,
      action, actor: 'human', createdAt: new Date(),
      detailsJson: newName === undefined ? { token_id: token.id, token_name: token.name }
        : { token_id: token.id, old_name: token.name, new_name: newName },
    });

  if (operation === 'delete') {
    const table = session ? sessionTokens : scopedTokens;
    await db.delete(table).where(eq(table.id, token.id));
    await audit('token.deleted');
    return NextResponse.json({ success: true, id: token.id, deleted: true });
  }

  // Recording tokens have distinct names and one event per change. A scoped
  // token instead records a single event for the request, preferring revocation.
  if (session) {
    if (name !== undefined) {
      const newName = await uniqueTokenName(target.sessionId, name, token.name, token.id);
      await db.update(sessionTokens).set({ name: newName }).where(eq(sessionTokens.id, token.id));
      await audit('token.renamed', newName);
    }
    if (revoke && !token.revoked) {
      await db.update(sessionTokens).set({ revoked: true }).where(eq(sessionTokens.id, token.id));
      await audit('token.revoked');
    }
  } else {
    if (name !== undefined) await db.update(scopedTokens).set({ name }).where(eq(scopedTokens.id, token.id));
    if (revoke && !token.revoked) await db.update(scopedTokens).set({ revoked: true }).where(eq(scopedTokens.id, token.id));
    await audit(revoke ? 'token.revoked' : 'token.renamed');
  }
  return NextResponse.json({ success: true, id: token.id, revoked: revoke || token.revoked });
}
