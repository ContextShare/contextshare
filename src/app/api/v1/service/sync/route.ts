import { MediaError, normalizeMedia } from '@/lib/media';
import { attachMedia } from '@/lib/attachments';
import { NextRequest, NextResponse } from 'next/server';
import { syncTurnSchema } from '@/lib/validations';
import { serviceRequest } from '@/lib/service-route';
import { appendTurn } from '@/lib/turn-sync';
import { upsertSyncReceipt } from '@/lib/sync-receipts';

export const dynamic = 'force-dynamic';

/** Append one turn to the grant's home session, idempotent by external_key. */
export async function POST(request: NextRequest) {
  const consequence = 'Unable to sync turn';
  return serviceRequest(request, syncTurnSchema, {
    consequence, needsGrant: true,
    moduleProcess: 'service sync / append turn', cause: 'turn ledger or message insert failed',
    onError: error => error instanceof MediaError
      ? NextResponse.json({ error: error.message, code: error.code }, { status: error.status }) : undefined,
    async handle({ grant, body, credential }) {
      if (grant.origin === 'broker') {
        // The broker records its own turns; a delegate (openclaw-pcp) only reads.
        return NextResponse.json(
          { error: `${consequence}: service sync / grant scope check - broker turn grants are read-only for plugins; the broker records the turn`, code: 'FORBIDDEN' },
          { status: 403 },
        );
      }
      const inputs = body.media || [];
      if (inputs.some(m => m.message_index >= body.messages.length)) return NextResponse.json({ error: 'Unable to sync media: service/message index - attachment references a missing message' }, { status: 400 });
      const media = await normalizeMedia(inputs);
      const result = await appendTurn(grant, body.external_key, body.messages, `service:${credential.id}`, new Date(), body.measurements);
      if (!result.ok) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
      for (const index of new Set(inputs.map(m => m.message_index))) {
        await attachMedia(grant.homeSessionId, result.firstOrdinal + index, `${body.external_key}:m${index}`,
          media.filter((_, i) => inputs[i].message_index === index));
      }
      await upsertSyncReceipt({
        sessionId: result.sessionId,
        // Linked channels can share an OpenClaw routing key but have distinct PCP homes.
        sourceKey: `service-session:${result.sessionId}`,
        provider: credential.name.slice(0, 64),
        cursor: result.messageCount,
        state: 'synced',
      });
      return NextResponse.json({
        success: true,
        duplicate: result.duplicate,
        session_id: result.sessionId,
        first_ordinal: result.firstOrdinal,
        message_count: result.messageCount,
      });
    },
  });
}
