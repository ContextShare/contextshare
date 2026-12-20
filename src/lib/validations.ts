import { mediaInputSchema } from './media';
import { z } from 'zod';
import { MAX_CONTENT_CHARS, MAX_MESSAGES_PER_REQUEST } from './agent-protocol';
import { EXPIRATION_CHOICES } from './token-expiration';

// Message schemas
export const messageInputSchema = z.object({
  role: z.enum(['user', 'assistant', 'system', 'tool', 'correction']),
  content: z.string().min(1).max(MAX_CONTENT_CHARS),
  provider: z.string().max(100).optional(),
  base_model: z.string().max(100).optional(),
  provider_timestamp: z.string().datetime().optional(),
});

export const appendMessagesSchema = z.object({
  messages: z.array(messageInputSchema).min(1).max(MAX_MESSAGES_PER_REQUEST),
  suggested_session_title: z.string().max(200).optional(),
});

// Compaction schema (agent compact + ingest routes)
export const createCompactSchema = z.object({
  summary: z.string().min(1).max(MAX_CONTENT_CHARS),
  timeline: z.unknown().optional(),
  decisions: z.unknown().optional(),
  requirements: z.unknown().optional(),
  open_questions: z.unknown().optional(),
  artifacts: z.unknown().optional(),
  warnings: z.unknown().optional(),
  provider: z.string().max(100).optional(),
  base_model: z.string().max(100).optional(),
  metadata: z.record(z.unknown()).optional(),
});

// Topic schemas. Titles are free-text and optional: a human can click
// "New Topic" without typing, and the server auto-generates/auto-suffixes.
export const createTopicSchema = z.object({
  title: z.string().max(100).optional(),
  description: z.string().max(500).optional(),
});

export const renameTopicSchema = z.object({
  title: z.string().min(1).max(100),
});

// Session schemas. `topic_id` is optional: omit it for an uncategorized session.
export const createSessionSchema = z.object({
  title: z.string().max(200).optional(),
  topic_id: z.string().min(1).optional(),
  mode: z.enum(['wild', 'exact', 'locked']).optional(),
});

export const renameSessionSchema = z.object({
  title: z.string().min(1).max(200),
});

export const updateSessionSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  // null moves the session to "no topic" (uncategorized).
  topic_id: z.string().min(1).nullable().optional(),
  archived: z.boolean().optional(),
  public: z.boolean().optional(),
  mode: z.enum(['wild', 'exact', 'locked']).optional(),
  // Admin only: platform principal (null clears) and attribution class.
  principal: z.string().min(1).max(300).nullable().optional(),
  class: z.enum(['trusted', 'unattributed', 'group']).optional(),
}).refine((value) => (
  value.title !== undefined
  || value.topic_id !== undefined
  || value.archived !== undefined
  || value.public !== undefined
  || value.mode !== undefined
  || value.principal !== undefined
  || value.class !== undefined
), 'At least one session field is required');

// Admin message correction (human only — AI tokens remain append-only).
export const editMessageSchema = z.object({
  content: z.string().min(1).max(MAX_CONTENT_CHARS),
});

export const deleteMessagesSchema = z.object({
  message_ids: z.array(z.string().min(1)).min(1).max(1000),
});

// Token management: rename and/or revoke an issued token.
export const manageTokenSchema = z.object({
  token_id: z.string().min(1),
  name: z.string().min(1).max(100).optional(),
  revoke: z.boolean().optional(),
}).refine((value) => value.name !== undefined || value.revoke === true,
  'Provide a new name or revoke: true');

// Token schemas. `name` is optional (server defaults it) and `expires_in`
// chooses the lifetime; default is 7 days, "never" stores a NULL expiry.
// `can_rename_session` defaults to true so a recording agent can title the
// session to fit the conversation; the human can always rename afterwards.
export const createTokenSchema = z.object({
  purpose: z.enum(['recording', 'resume']).optional(),
  name: z.string().min(1).max(100).optional(),
  can_rename_session: z.boolean().optional().default(true),
  expires_in: z.enum(EXPIRATION_CHOICES).optional(),
});

// Setup schemas
export const unlockSchema = z.object({
  ui_token: z.string().min(1),
});

// Error response schema
export const errorResponseSchema = z.object({
  error: z.string(),
  code: z.string(),
  details: z.record(z.unknown()).optional(),
});

// Success response schema
export const successResponseSchema = z.object({
  success: z.literal(true),
});

// Scoped token schemas (global token manager). A folder-scoped token must name
// a folder_id; a session-scoped token must name a session_id.
export const scopedPermissionsSchema = z.object({
  create_folders: z.boolean().optional(),
  delete_folders: z.boolean().optional(),
  create_sessions: z.boolean().optional(),
  delete_sessions: z.boolean().optional(),
  mint_tokens: z.boolean().optional(),
  rename_sessions: z.boolean().optional(),
  read_all: z.boolean().optional(),
  manage_projects: z.boolean().optional(),
});

export const createScopedTokenSchema = z
  .object({
    name: z.string().min(1).max(100),
    scope: z.enum(['global', 'folder', 'session']),
    folder_id: z.string().min(1).optional(),
    session_id: z.string().min(1).optional(),
    permissions: scopedPermissionsSchema.optional(),
    expires_in: z.enum(EXPIRATION_CHOICES).optional(),
  })
  .refine(
    (value) => (value.scope === 'folder' ? Boolean(value.folder_id) : true),
    { message: 'folder scope requires folder_id' },
  )
  .refine(
    (value) => (value.scope === 'session' ? Boolean(value.session_id) : true),
    { message: 'session scope requires session_id' },
  );

export const manageScopedTokenSchema = z
  .object({
    token_id: z.string().min(1),
    name: z.string().min(1).max(100).optional(),
    revoke: z.boolean().optional(),
  })
  .refine((value) => value.name !== undefined || value.revoke === true, {
    message: 'Provide a new name or revoke: true',
  });

// Session-to-session link. `label` is optional and free-text (e.g. "records",
// "continuation", "fork").
export const createSessionLinkSchema = z.object({
  to_session_id: z.string().min(1),
  label: z.string().max(100).optional(),
});

// Service sync (channel plugins). Session keys are OpenClaw session keys.
const sessionKeySchema = z.string().min(1).max(300);

export const createGrantSchema = z.object({
  session_key: sessionKeySchema,
  principal: z.string().min(1).max(300),
  chat: z.enum(['direct', 'group']),
  group_id: z.string().min(1).max(128).optional(),
  ttl_seconds: z.number().int().positive().optional(),
  issue_claim: z.boolean().optional(),
}).strict();

export const endGrantSchema = z.object({ session_key: sessionKeySchema }).strict();

export const syncTurnSchema = z.object({
  // Optional telemetry is validated independently inside appendTurn's savepoint.
  measurements: z.unknown().optional(),
  media: z.array(mediaInputSchema.extend({ message_index: z.number().int().min(0).max(49) })).max(4).optional(),
  session_key: sessionKeySchema,
  external_key: z.string().min(1).max(200),
  messages: z.array(messageInputSchema).min(1).max(MAX_MESSAGES_PER_REQUEST),
}).strict();

export const recallSchema = z.object({
  session_key: sessionKeySchema,
  session_id: z.string().min(1).max(100).optional(),
  limit: z.number().int().min(1).max(200).optional(),
}).strict();

export const searchSchema = z.object({
  session_key: sessionKeySchema,
  query: z.string().min(1).max(200),
  limit: z.number().int().min(1).max(50).optional(),
}).strict();

export const createServiceCredentialSchema = z.object({
  name: z.string().min(1).max(100),
  principal_prefixes: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,63}:$/)).min(1).max(20),
  expires_in: z.enum(EXPIRATION_CHOICES).optional(),
}).strict();
