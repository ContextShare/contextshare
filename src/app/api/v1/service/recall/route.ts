import { NextRequest, NextResponse } from 'next/server';
import { recallSchema } from '@/lib/validations';
import { auditGrantRead, serviceRequest } from '@/lib/service-route';
import { recallMessages } from '@/lib/turn-sync';

export const dynamic = 'force-dynamic';

/** Recent messages from the grant's readable sessions (or one of them). */
export async function POST(request: NextRequest) {
  const consequence = 'Unable to recall context';
  return serviceRequest(request, recallSchema, {
    consequence, needsGrant: true,
    moduleProcess: 'service sync / recall', cause: 'message query failed',
    async handle(ctx) {
      const { grant, body } = ctx;
      const requested = body.session_id;
      if (requested && !grant.readableSessionIds.includes(requested)) {
        return NextResponse.json(
          { error: `${consequence}: service sync / grant scope check - that session is not readable in this turn`, code: 'FORBIDDEN' },
          { status: 403 },
        );
      }
      const ids = requested ? [requested] : grant.readableSessionIds;
      const result = await recallMessages(ids, body.limit ?? 30);
      await auditGrantRead(ctx, 'grant.recall', { session_ids: ids.length, returned: result.messages.length });
      return NextResponse.json({ home_session_id: grant.homeSessionId, ...result });
    },
  });
}
