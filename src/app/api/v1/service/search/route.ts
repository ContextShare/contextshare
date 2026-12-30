import { NextRequest, NextResponse } from 'next/server';
import { searchSchema } from '@/lib/validations';
import { auditGrantRead, serviceRequest } from '@/lib/service-route';
import { searchMessages } from '@/lib/turn-sync';

export const dynamic = 'force-dynamic';

/** Substring search restricted to the grant's readable sessions. */
export async function POST(request: NextRequest) {
  return serviceRequest(request, searchSchema, {
    consequence: 'Unable to search context', needsGrant: true,
    moduleProcess: 'service sync / search', cause: 'message search query failed',
    async handle(ctx) {
      const results = await searchMessages(ctx.grant.readableSessionIds, ctx.body.query, ctx.body.limit ?? 20);
      await auditGrantRead(ctx, 'grant.search', { returned: results.length });
      return NextResponse.json({ results });
    },
  });
}
