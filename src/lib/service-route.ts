import { NextResponse, type NextRequest } from 'next/server';
import type { ZodSchema } from 'zod';
import { createId } from './auth';
import { boundedText } from './bounded-body';
import { db } from './db';
import { routeFailure } from './route-error';
import { events } from './schema';
import { verifyServiceCredential, type ResolvedServiceCredential } from './service-auth';
import { findActiveGrant, type ActiveGrant } from './turn-grants';

type Channel<T> = { credential: ResolvedServiceCredential; body: T };
type Granted<T> = Channel<T> & { grant: ActiveGrant };
type ServiceAction<T> = {
  consequence: string;
  moduleProcess: string;
  cause: string;
  onError?: (error: unknown) => NextResponse | undefined;
} & (
  | { needsGrant: false; handle: (ctx: Channel<T>, request: NextRequest) => Promise<NextResponse> }
  | { needsGrant: true; handle: (ctx: Granted<T>) => Promise<NextResponse> }
);

/** Authenticate the channel before reading the body. Only grant creation and
 * revocation can run without a live grant for this credential and session key. */
export function serviceEndpoint<T extends { session_key: string }>(
  schema: ZodSchema<T>, action: ServiceAction<T>,
) {
  const { consequence, moduleProcess, cause } = action;
  return async (request: NextRequest) => {
    try {
      const auth = await verifyServiceCredential(request);
      if (!('success' in auth)) return NextResponse.json({ error: auth.error, code: auth.code }, { status: auth.status });

      let raw: unknown;
      try { raw = JSON.parse(await boundedText(request)); }
      catch (error) {
        return NextResponse.json({
          error: `${consequence}: service/request body - invalid JSON or body exceeds twelve MiB`, code: 'INVALID_BODY',
        }, { status: error instanceof Error && error.message === 'BODY_TOO_LARGE' ? 413 : 400 });
      }
      const parsed = schema.safeParse(raw);
      if (!parsed.success) return NextResponse.json({
        error: `${consequence}: service sync / request validation - invalid request body`, code: 'VALIDATION_ERROR', details: parsed.error.errors,
      }, { status: 400 });

      const ctx = { credential: auth.credential, body: parsed.data };
      if (!action.needsGrant) return await action.handle(ctx, request);
      const grant = await findActiveGrant(ctx.credential.id, ctx.body.session_key);
      if (!grant) return NextResponse.json({
        error: `${consequence}: service sync / turn grant lookup - no live grant for this session key (expired, ended, or issued to another credential); request a new grant`, code: 'GRANT_REQUIRED',
      }, { status: 403 });
      return await action.handle({ ...ctx, grant });
    } catch (error) {
      return action.onError?.(error) ?? serviceInternalError(consequence, moduleProcess, cause, error);
    }
  };
}

export function auditGrantRead(
  { credential, grant }: Granted<unknown>, action: 'grant.recall' | 'grant.search', counts: { session_ids?: number; returned: number },
) {
  return db.insert(events).values({
    id: createId('evt'), sessionId: grant.homeSessionId, action, actor: `service:${credential.id}`,
    detailsJson: { grant_id: grant.id, ...counts }, createdAt: new Date(),
  });
}

export function serviceInternalError(consequence: string, moduleProcess: string, cause: string, error: unknown) {
  return routeFailure(error, consequence, moduleProcess, cause);
}
