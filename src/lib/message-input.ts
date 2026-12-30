import { z } from 'zod';
import { MAX_CONTENT_CHARS } from './agent-protocol';

export const messageInputSchema = z.object({
  role: z.enum(['user', 'assistant', 'system', 'tool', 'correction']),
  content: z.string().min(1).max(MAX_CONTENT_CHARS),
  provider: z.string().max(100).optional(),
  base_model: z.string().max(100).optional(),
  provider_timestamp: z.string().datetime().optional(),
});

export type AppendInput = z.infer<typeof messageInputSchema>;
// Internal merges can supply an explicit null timestamp. The HTTP schemas
// keep their own timestamp formats and reject null.
export type MessageInput = Omit<AppendInput, 'provider_timestamp'> & { provider_timestamp?: string | null };

/** Each writer supplies its own identity, ordinal and replay metadata. */
export function messageValues(input: MessageInput, now: Date) {
  return {
    role: input.role, content: input.content, contentType: 'markdown' as const,
    provider: input.provider || 'unknown', BaseModel: input.base_model || 'unknown',
    providerTimestamp: input.provider_timestamp ? new Date(input.provider_timestamp) : null,
    observedAt: now, sourceJson: null, createdAt: now,
  };
}
