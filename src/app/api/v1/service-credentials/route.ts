import { NextRequest, NextResponse } from 'next/server';
import { desc, eq } from 'drizzle-orm';
import { requireAdmin } from '@/lib/ui-auth';
import { validationError } from '@/lib/route-error';
import { uiRequest } from '@/lib/ui-route';
import { createServiceCredentialSchema } from '@/lib/validations';
import { createServiceCredential, credentialShapeError } from '@/lib/service-auth';
import { resolveExpiresAt, tokenMetadata } from '@/lib/token-expiration';
import { db } from '@/lib/db';
import { events, serviceCredentials } from '@/lib/schema';
import { createId } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/** Admin: list service credentials (never their hashes). */
export async function GET(request: NextRequest) {
  return uiRequest(request, {
    consequence: 'Unable to list service credentials', access: requireAdmin,
    moduleProcess: 'service credential administration / list', cause: 'credential query failed',
  }, async () => {
    const rows = await db.select().from(serviceCredentials).orderBy(desc(serviceCredentials.createdAt));
    const now = new Date();
    return NextResponse.json({
      credentials: rows.map((row) => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        principal_prefixes: row.principalPrefixesJson,
        ...tokenMetadata(row, now),
      })),
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  });
}

/** Admin: mint a service credential; the plaintext token is returned once. */
export async function POST(request: NextRequest) {
  return uiRequest(request, {
    consequence: 'Unable to create service credential', access: requireAdmin,
    moduleProcess: 'service credential administration / create', cause: 'credential hash or insert failed',
  }, async ({ actor }) => {
    const parsed = createServiceCredentialSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return validationError('Unable to create service credential',
      'service credential administration / request validation', parsed.error.errors);
    // The admin API mints channel credentials only; ingress and broker
    // credentials (with signing key / delegate) come from scripts/pcp-operator.js.
    const shapeError = credentialShapeError('channel', parsed.data.principal_prefixes, null);
    if (shapeError) {
      return NextResponse.json({ error: `Unable to create service credential: service credential administration / request validation - ${shapeError}`, code: 'VALIDATION_ERROR' }, { status: 400 });
    }
    const now = new Date();
    const expiresAt = resolveExpiresAt(parsed.data.expires_in ?? 'never', now);
    const { id, token } = await createServiceCredential(parsed.data.name, parsed.data.principal_prefixes, expiresAt);
    await db.insert(events).values({
      id: createId('evt'),
      action: 'service_credential.created',
      actor: 'human',
      detailsJson: { credential_id: id, name: parsed.data.name, principal_prefixes: parsed.data.principal_prefixes, by: actor.userId },
      createdAt: now,
    });
    return NextResponse.json({ success: true, id, token, expires_at: expiresAt?.toISOString() ?? null }, { headers: { 'Cache-Control': 'private, no-store' } });
  });
}

/** Admin: revoke a service credential (body `{ id }`). */
export async function DELETE(request: NextRequest) {
  return uiRequest(request, {
    consequence: 'Unable to revoke service credential', access: requireAdmin,
    moduleProcess: 'service credential administration / revoke', cause: 'credential update failed',
  }, async ({ actor }) => {
    const body = await request.json().catch(() => ({}));
    const id = typeof body?.id === 'string' ? body.id : '';
    const rows = await db.update(serviceCredentials).set({ revoked: true }).where(eq(serviceCredentials.id, id)).returning({ id: serviceCredentials.id });
    if (rows.length === 0) {
      return NextResponse.json({ error: 'Unable to revoke service credential: service credential administration / lookup - credential not found', code: 'NOT_FOUND' }, { status: 404 });
    }
    await db.insert(events).values({
      id: createId('evt'),
      action: 'service_credential.revoked',
      actor: 'human',
      detailsJson: { credential_id: id, by: actor.userId },
      createdAt: new Date(),
    });
    return NextResponse.json({ success: true, id, revoked: true });
  });
}
