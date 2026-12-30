import { eq } from 'drizzle-orm';
import { db } from './db';
import { dedupeNewMessages } from './import-merge';
import type { IngestResult } from './ingest';
import { appendMessagesToSession, recordCompaction } from './recording-store';
import { messages } from './schema';
import { appendMessagesSchema, createCompactSchema } from './validations';

type ParsedImport = Exclude<IngestResult, { kind: 'error' }>;
type Caller = 'human:import' | { tokenId: string; canRenameSession: boolean };

/** Each route authenticates and parses with its own limits. A mixed import
 * records its compaction before validating and appending the fresh messages. */
export async function saveParsedImport(sessionId: string, parsed: ParsedImport, caller: Caller) {
  const agent = caller === 'human:import' ? null : caller;
  const actor = agent ? `ai:${agent.tokenId}` : 'human:import';
  const imported = { messages: 0, compactions: 0, events: 0, duplicates_skipped: 0 };
  if ('compact' in parsed) {
    if (agent) {
      const check = createCompactSchema.safeParse(parsed.compact);
      if (!check.success) return { ok: false, kind: 'compaction', code: 'VALIDATION_ERROR', details: check.error.errors } as const;
    }
    const stored = await recordCompaction({ sessionId, compact: parsed.compact, actor });
    if (!stored.ok) return { ...stored, kind: 'compaction' } as const;
    imported.compactions++;
    imported.events++;
  }

  const incoming = 'messages' in parsed ? parsed.messages : [];
  if (incoming.length) {
    const existing = await db.select({ role: messages.role, content: messages.content })
      .from(messages).where(eq(messages.sessionId, sessionId));
    const { fresh, skipped } = dedupeNewMessages(incoming, existing);
    imported.duplicates_skipped = skipped;
    if (fresh.length) {
      let batch = fresh;
      if (agent) {
        const check = appendMessagesSchema.safeParse({ messages: fresh });
        if (!check.success) return { ok: false, kind: 'messages', code: 'VALIDATION_ERROR', details: check.error.errors } as const;
        batch = check.data.messages;
      }
      const appended = await appendMessagesToSession({
        sessionId, actor, messages: batch, canRenameSession: agent ? agent.canRenameSession : true,
        // Ignore suggestions from restricted agents and from human paste imports.
        ...(agent && { suggestedTitle: agent.canRenameSession ? parsed.suggestedTitle : undefined }),
      });
      if (!appended.ok) return { ...appended, kind: 'messages' } as const;
      // Store-level replays reduce the new count independently of paste deduplication.
      imported.messages = appended.messages.length - appended.duplicates;
      if (imported.messages > 0) imported.events++;
    }
  }
  let notice: string;
  if (imported.messages === 0 && imported.compactions > 0) {
    notice = 'Imported a compact summary. No raw messages were included.';
  } else if (imported.messages === 0 && incoming.length > 0) {
    notice = agent ? 'Everything in the payload was already recorded.' : 'Everything in the paste was already recorded.';
  } else {
    notice = agent ? 'Imported message-level content.'
      : `Imported ${imported.messages} message(s)${imported.compactions ? ' and a compact summary' : ''}.`;
  }
  return { ok: true, imported, notice } as const;
}
