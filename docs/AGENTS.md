# ContextShare project instructions

These rules extend the canonical [Trance-0/AGENTS.md](https://github.com/Trance-0/AGENTS.md).

Apply the [PCP root rules](rules/root.md) to every component. While an
owner decision is pending, keep independent work moving.

## Project context

ContextShare records scoped AI sessions and connects tasks, projects and optional services. It runs on PostgreSQL.

## Critical invariants

### AI must NOT manage topics

- AI-facing APIs reject any `topic_id`, `topic_name`, or topic-related fields in request bodies
- AI session tokens cannot call `/api/v1/topics/*` routes (403)
- Topic creation is available to signed-in members. Rename/archive require ownership or admin scope.
- Backend may resolve `topic_id` internally from session, but never expose to AI

### Messages are append-only for AI

- AI tokens may only append; they never UPDATE or DELETE existing messages
- AI corrections are appended as new messages with `role: "correction"` or `role: "system"`
- Each message gets a monotonically increasing `ordinal` within its session
- Corrections reference the original message via metadata if needed
- Exception (human UI only): a signed-in member with session access may edit or delete a message to
  fix a wrongly-recorded or wrongly-imported entry, via
  `PATCH /api/v1/sessions/:id/messages/:messageId` and
  `POST /api/v1/sessions/:id/messages/delete`. These are audited
  (`message.edited`, `message.deleted`). This human path does not relax the
  AI-token rule above.

### Token scoping

- Each `session_token` is bound to exactly one `session_id`
- Token validation MUST verify session match on every request
- Revoked tokens (soft delete) must be rejected
- Never return plaintext tokens after initial generation

### Human auth is Casdoor OIDC (v0.2+)

- Humans sign in with the configured Casdoor OIDC provider only (no other
  OAuth/SSO providers). Missing `PCP_OIDC_*` configuration must disable
  sign-in, never fall open.
- Web UI routes authenticate with `authenticateUi()` (`src/lib/ui-auth.ts`)
  and authorize per session with `authorizeSession()` /
  `visibleSessionsFilter()` (`src/lib/session-access.ts`), or `requireAdmin()`
  for admin-only actions. Never add a UI route that skips these.
- Admins (admin group) see all sessions; other users see owned or
  principal-linked sessions; unowned and `group` sessions are admin-only.
- The single UI/admin token is a break-glass path, accepted only when
  `PCP_BREAK_GLASS_ADMIN_LOGIN=1`. It is still generated at setup and stored as
  a hash; if lost, rotate it.
- Agent credentials (session tokens, scoped manager tokens) are never accepted
  on web UI routes, and web sessions are never accepted on agent routes.
- See `docs/auth-oidc.md`.

## Development rules

### Verify before claiming

Use the [Jenkins push workflow](deployment-jenkins.md#main-job) for every
build and test. Review sources and write checks locally. Leave execution,
including migration replays, API checks and container builds, to Jenkins.
Verify token hashing, validation and revocation on the worker. Share this
rule with every delegated worker.

### No unrelated refactors

- Fix the specific issue, don't "clean up" unrelated code
- If you see code smells outside your scope, note them in `docs/TODO.md` but don't fix them now
- Split commits: API changes separate from UI changes separate from tests

### File size discipline

- Keep files under 1000 lines
- If a file crosses 1000 lines, split by responsibility
- Do NOT shrink files by deleting documentation
- Prefer many small, well-named files over few large ones

### Error messages

Every error message must include:
1. **Consequence** - what the user can't do
2. **Module/process** - where the error occurred
3. **Cause** - the specific condition

Example:
- ❌ "Invalid token"
- ✅ "Unable to append messages: session token validation — token revoked or expired. Please generate a new token."

### Git discipline

- Follow the canonical shared Git rule: by default, push verified changes to
  `main`; if `main` is protected, use a PR instead.
- When the owner requests testing and deployment, verify that the update to
  `main` on the configured Jenkins SCM remote triggers the webhook build and
  that the deployed health SHA matches the commit on `main` that triggered it.
  A full deployment must not use the `PCP-Test-Only` trailer.
- Force-push requires explicit per-task approval
- Check `git diff --cached --stat` before committing
- Never commit `.env` files or files with real secrets

## Testing requirements

### Required tests for PR

1. **Token validation tests**
   - Valid token accepts requests
   - Invalid token rejects with 401
   - Revoked token rejects with 401
   - Wrong session token rejects with 403

2. **AI token scoping tests**
   - AI token cannot call topic routes (403)
   - AI token cannot access other sessions (403)
   - AI token can only append to its session

3. **Append-only tests**
   - Cannot UPDATE existing messages
   - Cannot DELETE existing messages
   - Corrections are new messages
   - Ordinal assignment is monotonic

4. **Migration tests**
   - Fresh DB: init creates all tables
   - Empty schema: migration applies successfully
   - Existing schema: migration is idempotent
   - No data loss on migration

5. **Setup flow tests**
   - Uninitialized app shows setup page
   - Setup generates UI token (shown once)
   - After setup, UI token unlocks admin functions

### CI verification

Check the Jenkins report for the full test, type and production build
results. A test-only push uses the `PCP-Test-Only: true` trailer. Release
pushes omit that trailer and require a matching deployed commit.

## Documentation updates

When making changes, update docs in the same commit:

| Change type | Update docs |
|-------------|-------------|
| New API endpoint | `docs/protocol.md` |
| Schema change | `docs/data-model.md`, `docs/migrations.md` |
| Deploy change | `docs/deployment-vercel-neon.md` |
| Security change | `docs/security.md` |
| Agent instruction change | `docs/agent-instructions.md` |

## Common pitfalls to avoid

### Pitfall 1: Accidentally exposing topic fields to AI

**Wrong:**
```typescript
// AI receives topic_id in response
return { sessionId, topicId, messages };
```

**Correct:**
```typescript
// AI only sees session_id, never topic_id
return { sessionId, messages };
```

### Pitfall 2: Allowing message updates

**Wrong:**
```typescript
// AI tries to "correct" a message
await db.messages.update({ where: { id }, data: { content: "corrected" } });
```

**Correct:**
```typescript
// Append correction as new message
await db.messages.insert({
  sessionId,
  role: "correction",
  content: "Correction to message X: ...",
  metadata: { corrects_message_id: "msg_..." }
});
```

### Pitfall 3: Token leakage in logs

**Wrong:**
```typescript
console.log("Token received:", token);
```

**Correct:**
```typescript
console.log("Token received:", token ? "present" : "missing");
// Store hash only
const tokenHash = await hashToken(token);
```

### Pitfall 4: Breaking migrations

**Wrong:**
```sql
-- Destructive: deletes all messages
DROP TABLE messages;
```

**Correct:**
```sql
-- Safe: adds column, preserves data
ALTER TABLE messages ADD COLUMN metadata_json JSONB DEFAULT '{}';
```

## File locations

- **Setup wizard**: `src/app/setup/*`
- **Admin UI**: `src/app/(admin)/*`
- **API routes**: `src/app/api/v1/*`
- **DB schema**: `drizzle/schema.ts`
- **Migrations**: `drizzle/000*.sql`
- **Tests**: `tests/`

## Questions to ask the user

Before proceeding, if uncertain:

1. "Is this scope correct, or should I focus on X first?"
2. "Which data should a migration preserve if the two sources disagree?"

When in doubt, ask. Better to clarify than to build the wrong thing.
