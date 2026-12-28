# End-of-round checklist

Run this checklist before declaring any modification round complete.

## Common mistakes seen in this project

- **Token leakage**: Accidentally logging or returning plaintext tokens
- **Topic exposure**: Including topic fields in AI-facing APIs
- **Mutable messages**: Attempting to update/delete existing messages instead of appending corrections
- **Scoping bugs**: Session tokens that can access multiple sessions
- **Migration failures**: Not testing migrations end-to-end before claiming success
- **Env var gaps**: Missing required env vars (`DATABASE_URL`, `PCP_INSTANCE_SECRET`, `PCP_APP_URL`)
- **Build failures**: Not running `npm run build` before claiming deploy readiness
- **Fixed overlays inside filtered ancestors**: a `position: fixed` modal rendered inside an element with `backdrop-filter`, `filter` or `transform` (the sticky `backdrop-blur` nav) is positioned relative to that element, not the viewport. Use `src/components/modal.tsx` (portal on `document.body`, focus trap, Esc) for every dialog, and run `deploy/docker/test-ui-browser.sh`

## Round-end checklist

### Verification

- [ ] All tests pass: `npm run test`
- [ ] Type check passes: `npm run typecheck`
- [ ] Build succeeds: `npm run build`
- [ ] Patch version bumped for this change round across release metadata
- [ ] If DB changes: migrations generated and tested locally
- [ ] If API changes: tested with curl/POSTMAN
- [ ] If token flows changed: verified token hashing + validation
- [ ] No `.env` files staged: `git status --short`
- [ ] No files over 1000 lines: check new/modified files
- [ ] No unrelated refactors in this commit

### Docs audit

- [ ] `README.md` still reflects current architecture
- [ ] `docs/protocol.md` updated if API changed
- [ ] `docs/data-model.md` updated if schema changed
- [ ] `docs/deployment-vercel-neon.md` updated if deploy steps changed
- [ ] Error messages include consequence + module + cause (per AGENTS.md)
- [ ] Bark notification text includes app name and version if notifications are sent

### Security audit

- [ ] No plaintext tokens in logs or responses
- [ ] AI tokens cannot call topic management routes
- [ ] Session tokens are properly scoped
- [ ] CORS configured correctly
- [ ] No real secrets in repo
- [ ] No `*.bark.env` values or URL templates echoed in logs, docs, commits, or summaries

### Git hygiene

- [ ] `git diff --cached --stat` shows only intended changes
- [ ] Commit message follows convention: `area: concise description`
- [ ] Force-push not needed (if force-push is required, request explicit approval)
- [ ] Branch is correct (work on feature branch if repo has non-main branches)

## Current round log
- 2026-12-28 UTC · Core 0.4.63, Rules 0.4.5 and Approval 0.2.2 passed 1,233 Linux tests and 79 standalone checks.
  Verified global rules, cited imports, session reports, mobile history and three remote sample previews.

Append what this round actually did below:

- 2026-12-20 UTC - Core 0.4.50 recommends ContextShare for Codex 0.4.25.
  The published archive matched the Jenkins build and release checksum.
  Verified private Rules delivery in nine isolated tests and in the
  authenticated L1 and startup context of a projectless child session.
  Windows and Linux kept their enrollments and sync receipts and checked
  in with 0.4.25. Native hook review is a separate user step.

- 2026-12-20 UTC - ContextShare for Codex 0.4.25 and core 0.4.49.
  Tested fresh prompt delivery, migration, update consent, account opt-out
  and delivery once on disposable PostgreSQL. Build and types passed.
  Rechecked native modules on Node 22 and POSIX permissions on Linux.
  Verified 31 live reports across repeated Windows writer renewals,
  including work beyond the first MiB of rollout history. Rechecked
  217 adapter tests on Linux and 57 PostgreSQL cases covering Approvals,
  Rules, task scope and Stats. Tested watcher startup and reinstallation.

- 2026-12-19 - Stats session actions. Verified the combined review,
  descendant navigation, search, move, claim, mirror warning and restore
  on disposable PostgreSQL with desktop and phone browser checks. Passed
  the forest tests, typecheck, build, curl preview and diff checks.
  No production binding changes or schema changes.

- 2026-12-17 - Stats binding review (v0.4.47). Verified personal scope,
  admin binding counts, source key matches, filtering and descendant logic.
  Typecheck and production build passed. Checked curl and all four review
  lists on a disposable database at desktop and phone widths. Rechecked
  Windows runtime failures using Node 22 and the POSIX mode test on Linux.
  Production investigation used read-only transactions. No schema change.

- 2026-12-12 - Board-to-local Codex launch (v0.4.26): owner/device-bound
  tickets, direct task registration, loopback detection, and launch controls.
  Added PostgreSQL race, replay, CSRF, and adapter regression tests.

- 2026-11-05 - Projects across machines, sync conflict policy, UI fixes (v0.2.2)
  - Root cause of the unusable token dialog: `ScopedTokenManager` rendered inside
    the sticky nav whose `backdrop-blur` made it the containing block for the
    fixed overlay (panel at y=-235 at 1280x800). All dialogs now use the shared
    portal `Modal` (role=dialog, focus trap, Esc/Close, focus restore).
  - Nav: Sessions and Projects for signed-in users, phone menu (Tokens/Settings
    were unreachable below 640 px); signed-in home and `/login` no longer offer a
    second login; break-glass return path uses the server's sanitizer.
  - Migration 013 (additive): projects, aliases, workspaces, session project link
    and task context, sync clocks, conflicts, merge tasks. APIs for agents
    (global scoped token + `manage_projects`) and the admin UI; conflict policy
    documented in `docs/protocol.md`.
  - `organize-projects.mjs` + read-only `pcp-operator.js sessions export`;
    production dry run only (deployed version had no migration 013).
  - Verified: typecheck, `npm run build` (Docker builder target), vitest 302/302
    with a throwaway Postgres (300 + 2 skipped in the CI image, which excludes
    `adapters/`), adapter node tests 18 + 19, 152 browser checks, reorg
    e2e on the test stack with a byte-identical rerun.

- 2026-06-26 - Consent-framed token prompts + dashboard scroll fix (v0.1.21)
  - Rewrote the three token instruction builders (`buildAgentInstruction` /
    `buildImportInstruction` / `buildExportInstruction`) through a shared
    consent-framed `buildRecordingPrompt`. Agents were refusing the prior text
    as prompt-injection because it read like exfiltration ("fetch the recording
    URL to discover upload routes", "recall ALL past conversation history",
    "upload every message", token presented as page content). New framing:
    states this is a first-party request (user's own instance, user's own
    credential), gates direct upload behind the agent having a real web/MCP
    tool, and offers "produce import JSON for the user to paste" as a preferred
    non-refusal fallback. Mode now shown under its display name (exact→strict).
  - Layout: added the `min-h-0` chain so the nested message/events scrollers are
    no longer clipped by the fixed-height `h-[calc(100vh-57px)] overflow-hidden`
    page grid (workspace section + inner column, the messages/events grid row,
    and an independent scroller on the events column). The pinned Import
    composer and footer are reachable again.
  - typecheck clean; 122 tests pass (added a refusal-safe wording assertion,
    updated the exact-mode instruction test to the strict display name); build clean.
- [Round date] - Initial rewrite to Next.js + Neon
  - Created project structure
  - Set up AGENTS.md, CLAUDE.md, CODEX.md
  - Created documentation skeleton
  - TODO: Implement actual application code
- 2026-06-23 - Fixed Sphinx documentation build root document configuration
  - Removed `index.rst` from Sphinx exclude patterns so the root document loads
  - Repaired the `docs/index.rst` heading underline
  - Added root `VERSION` with the current project version
  - Allowed placeholder `.env.example` files to remain trackable
- 2026-06-23 - Revised diagnostic logs and frontend setup error context
  - Added shared TypeScript diagnostic logging helpers with secret redaction
  - Replaced vague frontend fallback errors with consequence, module/process, and cause
  - Replaced vague API `console.error` labels with structured diagnostic log messages
  - Updated Python logging examples and startup log text to follow the same diagnostic format
  - Added missing Python and TypeScript generated-file ignore rules
  - Added `docs/TODO.md` for future implementation work
- 2026-06-23 - Compacted user-facing docs and removed route terminology
  - Removed route labels from README and docs
  - Replaced stale API docs with implemented endpoints only
  - Moved roadmap, hardening, and non-current feature notes into `docs/TODO.md`
- 2026-06-23 - Added Tailwind session workspace
  - Added Tailwind CSS and lucide icons
  - Added session listing and session metadata update APIs
  - Replaced inline dashboard/setup/session UI with a chat-style workspace
  - Updated docs for implemented session edit/archive routes
- 2026-06-23 - Fixed setup API routing and non-JSON setup errors
  - Moved API route handlers under `src/app/api/v1` so Next.js serves them
  - Made database client initialization return structured handler errors when `DATABASE_URL` is missing
  - Added setup-page handling for non-JSON API responses
  - Replaced the native Argon2 package with built-in scrypt hashing so App Router routes bundle cleanly
  - Removed runtime Drizzle index exports while keeping SQL migration indexes intact
  - Marked API routes dynamic so production builds do not execute runtime database handlers
- 2026-06-23 - Added themed intro page and split dashboard UI
  - Added light, dark, and system theme modes with a reusable toggle
  - Replaced the setup-only landing screen with a project introduction, login portal, and documentation/footer links
  - Split dashboard topic, session, and workspace rendering into focused components with JSDoc comments
  - Added dark-mode-aware dashboard and landing page colors
- 2026-06-23 - Added admin login gate and automatic schema bootstrap
  - Added `/login` so the login portal prompts for the admin token before opening the dashboard
  - Added `/api/v1/auth/check` for validating UI tokens before storing them in browser local storage
  - Redirected direct dashboard access without `ui_token` to `/login?next=/dashboard`
  - Added automatic Postgres schema creation when setup status or init runs with `DATABASE_URL` configured
- 2026-06-23 - Updated docs links, TODO tracking, and safe startup diagnostics
  - Pointed frontend documentation footer links at the published GitHub Pages docs
  - Rewrote `docs/TODO.md` as a checked versioned tracker with completed subitems
  - Replaced build/runtime token-printing scripts with secret-safe configuration diagnostics
  - Preserved setup/login token display in the browser instead of exposing admin tokens in Vercel logs
- 2026-06-23 - Added safe admin token recovery and settings rotation
  - Added `PCP_ADMIN_TOKEN` reconciliation so a lost admin token can be replaced through Vercel env without printing secrets in logs
  - Added `/api/v1/auth/token` for logged-in admins to set a custom token from settings
  - Added `/settings` with token confirmation and local storage update after successful rotation
  - Updated build/runtime diagnostics to show whether `PCP_ADMIN_TOKEN` is configured without revealing its value
  - Added setup/init repair for initialized databases missing the `ui_auth` credential row
- 2026-06-23 - Added Docker Compose deployment path
  - Added versioned Dockerfile and docker-compose.yml with image tag default personal-context-protocol:0.1.2
  - Added root VERSION consistency checks for package, Dockerfile, Compose, and runtime fallback
  - Updated deployment docs for admin token reset through PCP_ADMIN_TOKEN
- 2026-06-23 - Added zero-config first-login admin token flow
  - Generated and logged first-login admin tokens only when PCP_ADMIN_TOKEN is absent
  - Added credential-state-specific setup/login errors and deployment guide links
  - Updated deployment, security, and protocol docs for the generated-token exception
- 2026-06-23 - Bumped app version and added Bark notification helper
  - Bumped release metadata to 0.1.1 for the current change round
  - Added `npm run notify:bark` with app name/version prefixes and passive Bark delivery
  - Added a Bark env example and checklist rules for version bumps and notification secrecy
- 2026-06-25 - Trash model, drag-to-move, events toggle, scroll fixes (v0.1.14)
  - Replaced archive with trashcan: NavSidebar shows a Trash section with archived items, restore/delete-permanently context menu, and "Empty trash" for bulk permanent deletion. New DELETE endpoints for sessions and topics. Topic archive POST now accepts {archived:false} to restore.
  - Drag-to-move sessions: drag a session item onto a topic group; the topic auto-expands on hover and the session moves.
  - Events sidebar auto-hides: a toggle button on the right edge (ChevronLeft/Right) shows/hides events. Defaults to hidden.
  - Fixed workspace height: double h-[calc(100vh-57px)] removed (workspace now h-full inside the dashboard grid). Scroll-to-bottom button threshold lowered to 3 messages.
  - Topic dropdown in session edit now filters out archived topics.
  - Added docs/versions/ directory with per-release notes (v0.1.12–v0.1.14).
  - Bark notification sent on dev completion. 94 tests pass.
- 2026-06-25 - Session URL routing, scroll-to-bottom, overflow fix (v0.1.14)
  - Dashboard now uses URL-driven session selection: clicking a session pushes /dashboard?session=<id>, making every session shareable while the sidebar stays visible. Removed the standalone /sessions/[id] page (redirects); removed "Open page" button.
  - Fixed y-overflow scroll: the main container uses h-[calc(100vh-57px)] overflow-hidden with flex-1 overflow-y-auto on the message column. Long single messages no longer break the viewport.
  - Added scroll-to-bottom button (ArrowDown) that appears when the user scrolls up past ~8 messages; auto-scrolls to latest on session load.
  - 93 tests pass; build clean.
- 2026-06-25 - Agent read-messages endpoint + full-history instruction (v0.1.13)
  - Fixed root cause of agents failing to record context: protocol pointed review at admin endpoint (UI-token only), so agents couldn't read past messages. Instruction didn't tell agents to record ALL messages either.
  - Added GET /api/v1/agent/sessions/:id/review (access-token scoped) so an agent reads its own session history and picks up from the correct ordinal
  - Protocol descriptor now has read_messages route + existing_message_count + hint; instruction says "Record ALL messages — every user and assistant response, the full history"
  - 93 tests pass; verified: agent review returns scoped history, recording picks up from correct ordinal
- 2026-06-24 - Chat-bubble alignment + scroll (v0.1.12)
  - Rewrote MessageList with chat-bubble layout: user messages float right (sky-600 rounded-2xl), agent/assistant/system/tool/correction float left (white/grey rounded-2xl); compaction/system blocks span full width. Message bubbles capped at 75-85% width for readability. Role badge, ordinal, and pencil-edit inline in the bubble header.
  - Messages column now scrolls independently (flex-1 overflow-y-auto) with the ImportPanel pinned below; the outer flex container uses h-[calc(100vh-57px)] overflow-hidden to constrain it. Session detail page made a flex-col min-h-screen with the grid flex-1 + overflow-hidden for independent scroll.
  - Version 0.1.12; 92 tests pass.
- 2026-06-24 - Compaction rendering, mixed ingest, and v0.1 hardening (v0.1.11)
  - Patch-bumped to 0.1.11
  - Compactions are now first-class readable content: `GET /api/v1/sessions/:id/compactions` + a `CompactionList` rendered system-prompt-style (labeled Summary/Timeline/Decisions/Requirements/Open questions/Artifacts/Warnings) in the workspace and session page; when a session has compactions but no messages the messages pane says "No raw messages recorded. This session has compact summaries."
  - Ingest supports messages + compaction together: new `mixed` kind + `<PCP_INGEST>` tag; agent ingest and human import both record messages and a compaction. Import response is now `{ ok, imported: { messages, compactions }, skipped, notice }`
  - Hardening — startup validation: shared `validateRuntimeConfig` (missing + malformed: DATABASE_URL scheme, secret length, non-absolute PCP_APP_URL like `${VERCEL_URL}`); surfaced secret-free in setup/status and the home setup card
  - Hardening — API docs sync: a drift test asserts every route under src/app/api/v1 is documented in protocol.md (params normalized)
  - Tests: config validator (7), ingest mixed/compact (4 new), API-doc drift (per-route). 92 tests pass
  - Verified live: compact-only import stores a compaction (0 messages, correct notice) and renders; mixed PCP_INGEST records 2 messages + 1 compaction; setup/status returns config_issues
- 2026-06-24 - Admin message edit/delete with multi-select (v0.1.10)
  - Patch-bumped to 0.1.10
  - Added admin (UI-token) message correction: `PATCH /api/v1/sessions/:id/messages/:messageId` (edit) and `POST /api/v1/sessions/:id/messages/delete` (bulk delete, ownership-checked); audited `message.edited` / `message.deleted`. AI tokens remain strictly append-only; documented the human-admin exception in data-model and docs/AGENTS.md
  - New shared `MessageList` component (replaces the two inline renderers): inline edit, multi-select with select-all + shift-click range select, bulk delete, and auto-fold long messages to 5 lines (`line-clamp-5`) while selecting
  - Verified live: edit fixes a wrong import; bulk delete removes selected (ordinals keep gaps); cross-session ids rejected (deleted=0); edit without UI token → 401; agent append continues from max(ordinal)+1 after deletes. 53 tests pass
- 2026-06-24 - Session recording modes + token rename (v0.1.9)
  - Patch-bumped to 0.1.9
  - Added `sessions.mode` (`wild` default / `exact`, migration 007). The mode is surfaced to the agent in the protocol descriptor (`recording_mode` + `recording_guidance`) and the generated instruction: wild = may redact unsafe secrets, exact = verbatim incl. credentials for task migration. Workspace has a Wild/Exact toggle
  - Token rename: `PATCH /api/v1/sessions/:id/tokens { token_id, name }` (also `{ token_id, revoke: true }`); names auto-suffixed distinct on create and rename; rename button in the token modal
  - Verified live: protocol/instruction reflect the mode; rename updates the name distinctly; new tokens get distinct names; revoke still rejects. 53 tests pass
- 2026-06-24 - Human fallback paste-import with auto-merge (v0.1.8)
  - Patch-bumped to 0.1.8
  - Added `POST /api/v1/sessions/:id/import` (UI token): parses a pasted agent fallback block (forgiving formats incl. agent wrapper JSON) and records it, skipping messages already present (dedup by role + content) so re-pasting merges cleanly; `<PCP_COMPACT>` stored as a compaction
  - New pure `import-merge.ts` (dedupeNewMessages) + tests; `parseIngestPayload` gained a `maxMessages` option for larger human imports
  - Added an ImportPanel (terminal-style paste box) below the messages widget on the session detail page and the dashboard workspace
  - Verified live: agent-wrapper JSON imports; re-paste imports nothing new; superset imports only the delta; compact block stored; empty/garbage returns 422; ordinals stay monotonic. 51 tests pass
- 2026-06-24 - Public sessions, token revocation, recording-URL origin fix, front-page polish (v0.1.7)
  - Patch-bumped release metadata to 0.1.7
  - Added `sessions.public` (migration 006); `GET /api/v1/public/sessions/:id` and `/s/:id` render a read-only view without the admin token; private sessions return 404 to avoid leaking existence
  - Token revocation: `PATCH /api/v1/sessions/:id/tokens { token_id }` sets revoked + audit event; dashboard token-management modal lists tokens with one-click revoke; workspace gained a public/private toggle + copyable public link
  - Recording URL: hardened `resolveAppBaseUrl` to ignore a non-absolute PCP_APP_URL (e.g. the literal `${VERCEL_URL}`) and fall back to request origin; the browser now builds the recording URL + instruction from `window.location.origin` so it always matches where the UI is open
  - Front page: staggered fade-in-up load animations (with prefers-reduced-motion guard); footer shows the deployed `vX.Y.Z`
  - Added resolveAppBaseUrl tests; 46 tests pass
  - Verified live: public read returns messages only when public (404 when private), token revoke rejects the agent immediately
- 2026-06-24 - Fixed admin token not rotating on deploy (v0.1.6)
  - Root cause: migration 003 backfilled pre-existing credentials as `source = 'user'`, which preserved them forever, so a new deploy printed "user-set admin credential preserved" and generated no token
  - Added one-time, self-guarded migration 005 (`0004_default_token_rotates.sql`) that resets mis-marked `user` rows to `deploy`; mirrored in deploy-init and ensureDatabaseSchema. After it runs, the deploy generates and prints a fresh token
  - Default for any credential not set in Settings is now `deploy` (rotates each deploy); only a Settings-set token (tagged `user` after migration 005) or `PCP_ADMIN_TOKEN` (`env`) stops rotation
  - Clarified the deploy-init "preserved" log so the user is notified that a Settings-set token is in effect and how to resume rotation
  - Verified live: a row mis-marked `user` rotates and prints a new token after the corrective migration; a Settings-set token (tagged after 005) is preserved across deploys
- 2026-06-24 - ChatGPT-style nav, context menu, and uncategorized sessions (v0.1.5)
  - Patch-bumped release metadata to 0.1.5
  - Made `sessions.topic_id` and `messages.topic_id` nullable + idempotent migration `0003_optional_topic.sql` (mirrored in setup-schema and deploy-init)
  - Added `GET/POST /api/v1/sessions` (list all + create with optional topic); `PATCH /sessions/:id` accepts `topic_id: null` to move to Uncategorized
  - Null-safe session-title uniqueness within the topic group or the uncategorized group (new `session-store.ts`; recording-store rename made null-safe)
  - Replaced the two-column topic/session sidebars with one ChatGPT-style nav: collapsible topic groups + Uncategorized group, sessions nested as items; removed `topic-sidebar.tsx` and `session-sidebar.tsx`
  - Right-click + long-press context menu to remove (archive) topics/sessions, with confirm; removing a topic moves its sessions to Uncategorized so none are lost
  - Verified end-to-end against live Postgres: nullable columns, uncategorized create + auto-suffix, grouping, agent append to a no-topic session (message.topic_id NULL), move to/from a topic, archive
- 2026-06-23 - Per-deploy admin token rotation + recovery guidance (v0.1.4)
  - Patch-bumped release metadata to 0.1.4
  - Added `ui_auth.source` (deploy/env/user) + idempotent migration `0002_admin_token_source.sql`; pre-existing credentials migrate to `user` so an upgrade never rotates a token already in use
  - deploy-init now rotates the admin token on every deploy unless PCP_ADMIN_TOKEN (env) or a Settings-set (user) token owns the credential; the fresh token is printed once
  - Settings rotation tags `user`; setup/init and env reconcile tag their source
  - Login wrong-password error now explains deploy-log lookup, PCP_ADMIN_TOKEN reset, and their precedence, with a link to the deployment guide's admin-token-recovery section
  - Dashboard shows a Tailwind warning banner below the nav when a deploy-generated token is in use; auth/check returns `ui_token_source`
  - Verified end-to-end against live Postgres: first deploy generates token; redeploy rotates it (old token rejected); env-set and user-set tokens preserved; wrong token returns recovery link
- 2026-06-23 - Added agent recording-URL model (v0.1.3)
  - Patch-bumped release metadata to 0.1.3 (VERSION, package.json, package-lock, version.ts, Dockerfile, docker-compose, pyproject)
  - Version policy: stays in the v0.1 line. A 0.2.0 bump is gated on completing v0.1 Remaining Hardening (startup validation, setup integration tests, security audit, API docs sync); it is not triggered by shipping a feature while that work is open. Corrected an earlier 0.2.0 bump back to 0.1.3 for this reason.
  - Added pure helper libs: naming, recording-url, agent-protocol, ingest, agent-errors, token-expiration
  - Added `compactions` table + idempotent migration `0001_agent_recording.sql` and setup-schema bootstrap
  - Added public discovery routes (`/r/:id`, `/agent/resolve`, `/agent/sessions/:id/protocol`) and agent write routes (messages, compact, ingest) with structured `{ ok, code, retryable, message, next_steps }` errors
  - Token expiration choices (1h/24h/7d/30d/never, default 7d; NULL = never); token list shows active/expired/revoked + last used
  - One-click topic/session creation with generated default names; duplicate titles auto-suffixed; AI-suggested titles normalized + de-duped within topic
  - Session detail UI shows recording URL, expiration controls, copyable URL+token agent instruction, and issued-token status
  - Added tests (naming, recording-url, protocol, ingest, token-expiration, agent-errors); 43 tests pass
  - DB-backed routes verified via typecheck + build; no live Neon DB in the test env, so route-level append/compact/expiry rejection are covered by their pure building blocks plus example curl in docs/agent-instructions.md
- 2026-06-23 - Added deploy-time database/admin bootstrap
  - Bumped release metadata to 0.1.2 for the current change round
  - Added build/start deploy initialization for schema, app instance, and admin credential
  - Added Docker `.env` generation and `npm run docker:up`
  - Updated login to offer fallback initialization only when deploy initialization did not run


- 2026-11-03 — Jenkins/Neon local deployment (v0.1.25)
  - Discovered the existing workspace tracks the older Nesbitt-bot fork while
    the running 0.1.24 app/job use Trance-0 main. Work isolated on
    deploy/jenkins-neon-import; original checkout/main preserved.
  - Added versioned Jenkinsfile loaded from remote GitHub main, bounded
    production builds/typecheck/Vitest, backup-before-recreate, full-stack
    deployment and version/commit/database verification. Jenkins validator,
    Python/shell/JS syntax and Compose model checks passed.
  - Production builder ran npm run build; TypeScript check and all nine Vitest
    files/167 tests passed. Final preflight production image built. Runtime
    env excluded from contexts, logs/reports and .env.* ignored.
  - Neon unpooled PostgreSQL 17.11: read-only exported snapshot, public-schema
    dump via PG18 client, staging restore to local PG16 after omitting only
    unsupported transaction_timeout default. All 11 tables/495 rows matched
    before/after local app startup, including stored UI/session token hashes.
  - Imported 7 topics, 16 sessions, 258 messages and 33 session tokens. Existing
    user-managed admin credential preserved without rotation. Kept original
    DB as pcp_local_before_20261103 and private dumps/env/job backups under
    ~/.local/state/pcp-jenkins/<UTC timestamp>. Neon unchanged, not shut down.
  - Preserved existing instance secret, local DB password and named volume.
    Private local.env/prod.env references created; Jenkins env is local only.
    PCP job disabled during migration and converted from inline to SCM; it
    will be enabled before authorized push. Notechondria job/data unchanged.
  - Remote webhook rollout and post-deploy fingerprints are verified after
    push; UI plaintext admin token is not available from a stored hash, so
    continue using the existing user-managed Neon credential.
  - Final remote verification: GitHub push 793c5cf automatically started PCP
    Jenkins build #2, which completed SUCCESS. Remote npm build, typecheck,
    167 Vitest tests, PostgreSQL backup, full-stack rollout, and runtime
    software/commit/database checks passed. Both versioned containers healthy.
  - Post-rollout comparison retains all 495 rows and exact hashes in all ten
    content/auth tables. app_instance differs only in version 0.1.24→0.1.25,
    verified by normalizing that field in a read-only comparison. Original
    data volume and pcp_local_before_20261103 rollback DB remain. Root page
    HTTP200, unauthenticated topics HTTP401, health commit matches pushed SHA.
  - Source Neon dump was read-only. Browser login with the unknown plaintext
    Settings-managed admin token was not tested; its stored hash is preserved.
    Sphinx documentation build not run locally (toolchain absent). Old local
    checkout/main untouched; docs/code pushed to canonical Trance-0 main for
    webhook verification. Local tests/logs/private env excluded from Git.

- 2026-11-05 — Identity phase 1: Casdoor OIDC, ownership, claims (v0.2.0)
  - Fresh clone of Nesbitt-bot main on the remote dev host; branch
    feat/identity-phase1. Running deployment, Jenkins and deploy env untouched.
  - Builder image (`docker build --target builder`) ran `npm run build`
    successfully; `npm run typecheck` passed; `npm run test:run` passed
    12 files / 224 tests with a disposable tmpfs Postgres
    (`PCP_TEST_DATABASE_URL`), and 11 files / 208 passed + 16 skipped without
    it (the CI configuration).
  - Upgrade check: a database bootstrapped by v0.1.25 deploy-init with a
    session row was upgraded by the new deploy-init twice (idempotent); the
    session kept its data and became `unattributed`/unowned; `ui_auth` kept.
  - Runtime smoke test against the production build (internal Docker network,
    no published port): health 200, anonymous `/api/v1/sessions` and
    `/api/v1/auth/me` 401, admin token rejected with `BREAK_GLASS_DISABLED`,
    `/auth/login` without OIDC env redirects to `OIDC_DISABLED`.
  - Real Casdoor login not exercised (IdP stubbed in tests); first live check
    happens after the owner deploys with the `PCP_OIDC_*` env set.

- 2026-11-05 — Identity phase 2: service credentials, turn grants, sync (v0.2.1)
  - Separate commits on feat/identity-phase1 after phase 1 was complete.
  - Builder image ran `npm run build`; typecheck passed; `npm run test:run`
    passed 13 files / 244 tests with a disposable Postgres (218 + 26 skipped without it)
    (`tests/service-sync-db.test.ts` uses its own `<db>_service` database);
    without `PCP_TEST_DATABASE_URL` both DB files are skipped.
  - No broker, plugins or broker→OpenClaw call (later phases).

- 2026-11-05 — AstrBot history backfill and relay speaker attribution (plugin v0.1.2)
  - Root cause: `adapters/astrbot/main.py` retained sender
    identity in the stamp but sent bare text to PCP. The broker recorded that
    bare text, so subsequent group recall lost the speaker identity.
  - Group text now carries its platform-derived principal and an escaped,
    explicitly untrusted display name. Signed IDs still determine access;
    private text, agent policy, group isolation and wake rules are unchanged.
    Nearby provider errors now include consequence, module/process and cause.
  - Backfilled the requested linked QQ DM from two AstrBot conversations and
    LivingMemory: 58 source records, seven overlaps, 51 imported messages.
    Added an append-only chronology note for source records without individual
    timestamps. Existing six PCP records and owner identity were preserved.
    Raw sources, rollback snapshots and replay scripts remain private under
    the host-backed PCP context-sync directory, outside Git. Attachments stay
    in the source snapshot with an explicit reference in recalled text.
  - Passed all 22 standard-library plugin tests; the new group-history test
    fails against the original source. Actual installed OpenClaw PCP tools
    recalled imported messages. Live signed fixture turns retained separate
    speakers and group recall returned 403 for the private DM. No message
    was sent to QQ or another external channel during verification.
  - Import replay inserted zero duplicates. Verified content equality, source
    IDs, unique ordinals, unchanged original rows and private session scope.
    Installed through the existing backup/restart helper; plugin/provider/IM
    startup and source checksums passed. Existing persistent mounts retained.
  - Reviewed README, docs/readme and broker documentation. No new env vars,
    runtime, ports, schema or API routes. Node build/typecheck/full app tests
    skipped: only the standalone Python relay changed. Plugin version bumped;
    PCP app version is unchanged. No repo-root Bark config was present.
  - Diff, changed-file line limits, secret/size/gitignore and unrelated-change
    audits passed. Work on fix/astrbot-group-context; main unchanged. Commit
    locally without pushing; remote Jenkins plugin sync can replace this
    local installation until the source change is merged upstream.

- 2026-11-05 — Telegram historical sync and admin recall (PCP v0.3.2; plugin v0.2.2)
  - Verified the installed PCP plugin and identity links. Root causes: live
    `agent_end` sync never backfilled pre-install transcripts; `createTurnGrant`
    applied non-admin ownership filters even to linked administrators.
  - Added operator-manifest backfill through the actual installed plugin hook,
    redaction, queue and service client. Immutable source hashes, stable native
    turn IDs, bounded progress logging and a separate queue make replay safe.
    Selected 470 Telegram turns from 16 snapshots; 2,268 records added to the
    existing session. A full replay kept the remote total at 2,270. Tool results,
    thinking and attachments follow the existing text-only plugin policy.
  - Admin DMs now receive every active session, including unowned imports and
    group archives; non-admin and group grants retain their existing scopes.
    Admin status is read from the linked PCP user. Writes stay home-session-only.
  - Passed TypeScript checks, 335 tests against isolated PostgreSQL (two existing
    source-excluded planner tests skipped in the CI image), all 32 plugin tests,
    and production Docker build before the release metadata bump. Verified
    installed plugin search returns the Telegram display name and numeric ID.
    Private database/source snapshots and logs stay under DockerVolumes/pcp.
  - Updated README, docs/readme, broker/service-sync documentation and plugin
    backfill instructions. App and plugin patch versions aligned. Runtime
    deployment and final checks are recorded in the following log entry.

  - Final rollout: PCP v0.3.2 production build passed and the app was recreated
    from its inspected runtime environment, ports and network. Database and
    broker containers stayed in place. Deployment is labeled local-admin-context;
    no GitHub push or Jenkins webhook build is claimed. Previous image/config
    and a pre-sync PostgreSQL dump are retained for rollback.
  - Live admin grants include all 426 active sessions. The installed PCP search
    tool resolves the Telegram display name and numeric ID from WeChat admin
    context. Signed group probes still receive 403 for private recall. Public
    health reports v0.3.2 and the implementation commit. Plugin v0.2.2 loaded;
    Telegram and WeChat channels report running after the standard sync helper.
  - Final plugin tests: 32 passed. Exact plugin-output comparison verified all
    2,268 imported records and original timestamps; 466 unique native turn keys
    represent the 470 selected source turns. Full replay added zero records.
    No chat message was sent during validation. Runtime images and source
    commits remain local; upstream deployment must include this fix to retain it.
  - Reviewed docs, config/env consistency, unchanged host ports, source sizes,
    ignore rules and staged credentials. Main remains unchanged. No root Bark
    config exists. Package-lock is the existing generated dependency lockfile;
    only its two project version fields changed.

## 2026-11-06 — AstrBot execution and media integration

- Consolidated previously unmerged 0.3.2 fixes into the canonical PCP checkout
  on `integration/ai-infra-execution-media`; archived redundant clones to Trash
  only after checking ancestry, clean status, active processes and mounts.
- Added per-tool execution authorization from signed AstrBot identity, live
  broker grants, exact agent binding and the dashboard-managed policy.
- Added sanitized image/GIF storage, authenticated previews and grant-based
  image recall; native inline image uploads use the durable bounded queue.
- Current-source typecheck and 349 Vitest tests against disposable PostgreSQL
  passed; 34 OpenClaw plugin and 24 AstrBot plugin tests passed.
- Production Docker build passed; no production database used for tests.
- Private backup/evidence stays under DockerVolumes/ai-infra/releases. Reviewed
  runtime settings, docs, source sizes, whitespace and staged paths.
- GitHub credentials unavailable in this session; no remote push or webhook
  deployment is claimed. Local rollout verification will be recorded separately.

## 2026-11-08 — voice and isolated group execution

- Added normalized voice attachments with authenticated audio playback. Existing
  AstrBot preprocessing supplies searchable transcript text; audio is never sent
  as an image. A local faster-whisper container replaces exhausted cloud STT.
- Added a grant-checked container executor and pcp_execute tool. Staging proved
  uid 1000, read-only root, no socket/private-state mounts, separate chat
  workspaces, and denial before execution when PCP rejects a grant.
- Migration 016 records legacy message identity aliases without editing any
  existing message; first ID-based replay preserves repeated identical turns.
- 351 database-backed Vitest tests passed on disposable PostgreSQL, along with
  TypeScript and production image build. The previous remote/deployed main is
  retained; release checks and final deployment evidence follow below.
- User dropped separate Unix-user/forge-administration setup; container isolation
  is the accepted execution boundary. No selected groups were enabled.

## 2026-11-09 — Outbound AstrBot multimedia

- Confirmed both deployed losses: OpenClaw HTTP collapsed payloads to text,
  then the PCP provider created text-only LLMResponse objects. The new opt-in
  gateway export, recorded broker bytes and AstrBot MessageChain preserve media.
- 356 Vitest tests passed against disposable PostgreSQL, including media-only
  recording, exact byte hashes and signed/idempotent receipt authorization.
  TypeScript, 27 Python plugin tests and production build passed.
- The actual installed AstrBot OneBot serializer produced text+image segments
  with base64 file bytes from the new chain. This check sent nothing to QQ.
- Only the responding agent workspace is readable for local exports. Native
  SSRF guards cover remote URLs; PCP validates media types and limits.
- Database/runtime backups were retained under DockerVolumes. Actual adapter
  send success is tracked separately from preparation and recipient display.

## 2026-11-11 — Outbound media rollout verified

- The locally deployed app/broker are PCP 0.4.2 at bf9e34b; the gateway runs
  the source-built inline-media patch. Runtime database/auth identity and health
  checks passed, and the installed AstrBot relay matches the committed source.
- A signed owner request returned the existing avatar as recorded JPEG bytes.
  PCP stored the assistant attachment and its SHA-256 before handing it onward.
- With explicit owner authorization, exactly one labeled private QQ test image
  was sent using the upgraded chain and the live OneBot adapter. The platform
  returned a message ID; get_msg readback contained both text and image segments.
  PCP holds the signed broker.media.adapter_accepted receipt. This proves bridge
  acceptance/readback, not a claim about the recipient's screen. Audio/video
  component support is implemented; this live delivery check covered JPEG only.
- Removed the temporary one-shot verification plugin and restarted AstrBot.
  The no-resend marker, response and readback evidence were archived outside
  the workspace under DockerVolumes/ai-infra/releases; temporary files went
  to desktop Trash. No further message was sent.
- Canonical Nesbitt-bot main contains merged PR 7 (fe6a4b4). The Trance-0 fork
  still points at 8d4fddf; owner synchronization remains necessary for its
  Jenkins job to rebuild this release. No webhook deployment is claimed here.

## 2026-11-11 — Bilibili delegation RCA and durable progress

- Actual Bilibili parent run accepted ACP work, then sessions_yield was rejected
  by the PCP tool policy. The child failed with exhausted OpenAI credit about
  80 seconds later; events went only to the ephemeral HTTP parent, not QQ.
- The later attachment investigation hit external-directory approval while
  using container paths in the host coding server; it remained blocked until
  the six-hour stream timeout. No automatic approval was granted.
- Added durable per-run stream observation and signed PCP progress polling;
  original platform/sender routing stays tied to the authenticated parent.
  Completion/blockers survive the HTTP reply and plugin restart.
- Added sessions_yield to the allowed owner policy vocabulary; group policies
  remain unchanged. Registration requires a live delegate grant; later updates
  require the same registered parent/child/run and credential.

- Validation: all 359 Vitest tests passed with disposable PostgreSQL, including
  registered-task scope after parent completion and signed route polling.
  All 36 OpenClaw plugin tests and 27 AstrBot tests passed; TypeScript and
  production image build passed. The CPA OpenCode route completed both a text
  readiness check and a real bash/Python tool call.


### Live rollout verification

- PCP app/broker 0.4.3 deployed with the existing database and credentials;
  OpenClaw PCP 0.3.2 and AstrBot relay 0.3.1 installed and healthy.
- Canonical PR 9 merged. The Trance-0 fork remains owner-synchronized; its
  Jenkins source was not changed.
- Owner `sessions_yield` is enabled; group allowlists remain empty.
- A separate expiring ingress with no real platform adapter exercised the
  actual broker, owner execution policy, ACP spawn hook, OpenCode Python tool,
  persistent work monitor, work API, and signed poll API.
- The parent called `sessions_yield` successfully and its grant closed before
  the child finished. PCP recorded `LOCAL_DELEGATION_VERIFIED 12345` once and
  returned it through the isolated poll. A longer run also returned a `running`
  update after the parent closed. AstrBot's real ingress is actively polling.
- Dashboard 0.4.2 Jenkins builds 31 and 32 succeeded from GitHub webhooks.
  Live task enable/disable/Undo passed using a temporary future task that was
  removed afterward; all seven original configurations were preserved.
- After explicit owner approval, one QQ private-chat test delivered started,
  running, and completed updates. All three appeared in QQ history and passed
  `get_msg` readback by message ID. The final result was
  `QQ_STATUS_DELIVERY_VERIFIED 12345`; progress and completion arrived after
  the parent grant closed. The temporary read-only observer was removed and
  private evidence retained. No Bilibili project files were changed; the
  original conversion is not claimed complete by this infrastructure check.

## 2026-11-20 — Token permission validation and Spark UI integration (v0.4.4)

- Root cause: scopedPermissionsSchema in src/lib/validations.ts omitted
  manage_projects, so Zod stripped the selected UI value before persistence.
- Added the boolean field without expanding legacy or non-global permissions.
- Regression reproduced: three assertions failed before the fix; all 11
  permission/schema checks passed afterward. The real database test creates
  a token through the UI API, verifies its hash and permissions, writes a
  project using it, revokes it, and confirms access is rejected.
- Reviewed and included Spark commits 8d2dd34, 25c27cc, c463a16, and 7a840d1
  for private session search and account navigation. They were local-only;
  production still reported Jenkins revision 8b3f1f8 before this push.
- Validation in an isolated worktree: typecheck, npm run build, and all
  415 Vitest tests passed with a disposable tmpfs PostgreSQL database.
- No production build files, containers, runtime configuration, or database
  were modified for debugging. The requested push uses the normal GitHub
  webhook; Jenkins owns testing and deployment. No test-only trailer.

## 2026-11-20 — Session files and paste recording (v0.4.5)

- Moved fallback recording and agent prompt tools to the clipboard dialog.
- Added session JSON download/upload controls in settings and authenticated
  document routes with atomic merging. Type checking and six disposable-DB
  integration checks passed. Browser verification covered modal focus and a
  file download followed by duplicate-free reimport through the file picker.

- 2026-11-20 (v0.4.6): the fallback paste form used unconditional dark colors. Added light and dark variants to its surface, text, input, feedback and submit button.

## 2026-11-23 — Scoped search results (v0.4.7)

- Navigation and dashboard filter submission open a dedicated page. Project
  tags and visible task names remain available if session indexing is down.
- Verified the authenticated search API and browser navigation, highlighting,
  filtering, refresh/back, and result links with disposable PostgreSQL 16 and
  OpenSearch 3.6. No production index, credentials or deployment was changed.

## 2026-11-23 — Search suggestions and category counts (v0.4.8)

- Verified the production build with disposable PostgreSQL and OpenSearch:
  `ses` completed to `sessions`, and member suggestions excluded private words.
  Chromium exercised Tab, Shift+Tab, Enter, Escape, raw search and scope changes.
  In a 32-match fixture the task badge read 28 while the page showed 20 tasks.
- Typecheck, production build, and all 437 Vitest tests (including database
  suites) passed. No migration or search index rebuild is needed.

## 2026-11-30 — Projects board activity and collapsed subtasks (v0.4.9)

- The default list paginated flat rows, and its activity query omitted plugin
  heartbeats. Verified a heartbeat on a nested session moves its parent ahead
  of newer-looking tasks while the child remains collapsed on first load.
- Chromium against disposable PostgreSQL verified expansion, collapse, and
  both warning and activity indicators. Without reloading, a confirmed sync
  changed the indicator to green alone and an expired lease changed it to red.
- Typecheck, production build, and all 440 Vitest tests passed. No migration.

## 2026-11-30 — Sprintboard task detail drawer (v0.4.10)

- Task clicks on `/projects` now open an in-place right-side drawer. The drawer
  keeps the board route, starts with child rows collapsed, and exposes a
  `View task detail` link in its upper-left header for full-page navigation.
- Escape, backdrop, and close-button behavior were checked with Chromium using
  mocked task responses. Direct `/tasks/:id` navigation remains available.
- Typecheck and production build passed. No schema or API changes.

## 2026-12-03 — Pull-only Codex instances (server 0.4.12 / plugin 0.4.0)

- Added owner-scoped enrollment, revisioned remote settings, observed versions,
  persistent diagnostic codes and revocation. PCP stores desired state; local
  Codex applies defaults, polls and syncs. No remote host operation endpoint.
- Migration 027 tested against disposable PostgreSQL, including repeated runtime
  and deploy initialization. Existing credentials and session identity preserved.
- Checked concurrent append deduplication, content/identity conflicts, final
  source verification, snapshot integrity, owner isolation, CSRF and revocation.
- Passed 381 unit tests, 74 database tests, all adapter suites, typecheck and
  production build. Additional targeted regression run passed after final fixes.
- Chromium checked authenticated enrollment, one-time credential display, revision
  edits, and desktop/mobile Settings. Installed the packaged plugin using this
  machine's Codex CLI in an isolated profile; HTTP checks verified config revision,
  repeated turns, deduplication and snapshot handoff. Synced this conversation's
  actual native transcript to the isolated server with 43 recorded turns; no native
  transcript or provider configuration was changed by that check.
- Versioned archive includes source SHA, capability manifest and checksums; tag
  workflow publishes through GitHub Releases. Jenkins remains the server deployment
  path. Production enrollment requires the user's OIDC connection; older unowned
  sessions require the existing claim flow. No production enrollment is fabricated.

## 2026-12-03 — Browser device approval (server 0.4.13 / Codex 0.4.1)

- Replaced default credential copying with installer-initiated browser approval.
  Local credentials stay on the device; PCP receives a hash and activates it only
  after OIDC + CSRF approval. Approval and polling codes are distinct and expire
  in ten minutes. Duplicate approval is serialized; polls tolerate lost responses.
- Migration 028 is separate from the released 027 migration; runtime and deployment
  initializers are idempotent. Prior instance credentials remain valid.
- Passed all 76 PostgreSQL tests and 385 unit tests, production build, typecheck,
  adapter suites and Sphinx docs build. Node binding test covers device-only secret,
  offline poll retry, private file mode, provider preservation and repeat login.
- Chromium tested the packaged local installer, signed-out link redirect, request
  restoration after sign-in, prefilled current model, approval, automatic private
  credential creation and reported applied revision. Test auth existed only in the
  disposable local database. Production user approval is not simulated.

## 2026-12-04 — Safe Codex marketplace upgrade (server 0.4.14 / Codex 0.4.2)

- The installer now detects an existing `personal-context-protocol` marketplace,
  backs up its registration, replaces it with the released package, and restores
  the previous source if the upgrade fails. Existing Codex config, credentials,
  hooks and PCP instance state remain in place.
- Passed 461 unit and PostgreSQL tests, typecheck, version consistency, all 11
  Codex adapter tests, and the production build with a disposable PostgreSQL
  instance. Sphinx documentation validation was not run because `sphinx-build`
  is not installed in this environment.

## 2026-12-04 — Unknown instance model policy (server 0.4.15 / Codex 0.4.3)

- Removed model/reasoning inputs from browser binding and instance setup/editing.
  Omitted and legacy supplied values normalize to null. Remote settings govern
  transcript sync and poll interval only; local profiles and sessions own models.
- Removed the Codex config rewrite path entirely, including for older servers.
  Model reporting is unknown. Missing/symlinked local configs do not block sync.
- Migration 029 clears old desired model policy while preserving credentials,
  instance identity, revisions, sync settings and all session records. Repeated
  SQL migration and deployment initialization passed against disposable Postgres.
- Passed all 462 Vitest tests with disposable Postgres, 12 Codex adapter tests,
  typecheck, production build, archive generation and manifest verification.
  Initial integration run shared a DB with the concurrent build and raced admin
  credential initialization; isolated rerun passed. Updated schema-version test
  expectation from migration 028 to 029.
- Chromium verified device approval, manual connection, settings edits and unknown
  display without model/reasoning inputs. Packaged plugin HTTP check pulled interval
  revision 2, reported an unknown model and left local profile config byte-identical.
- Historical release notes retained. Current README/protocol/data model documented;
  no secret files, unrelated changes or new ports in deployment. Sphinx skipped:
  sphinx-build is not installed. Existing plugins require local upgrade to 0.4.3.

## 2026-12-04 — Approval returns to connected instances (server 0.4.16)

- Successful browser approval now replaces the approval page with Settings and
  scrolls to the added instance. A per-tab, consumed marker highlights that row
  for eight seconds; reload, Back/Forward and periodic refresh do not replay it.
- Instance lists sort by last check-in descending, never-seen rows last, with
  creation time and ID as stable tie breakers. Owner isolation is preserved.
- Passed typecheck, production build and all 463 Vitest tests on disposable
  PostgreSQL. Chromium exercised real approval, delayed list loading, the correct
  highlighted row, ordering, timer expiry, polling, reload, history and mobile
  overflow. No migration or plugin release is required for this server UI change.
- README and protocol/user docs updated; no deployment ports or credentials
  changed. Historical release notes and the separate Access control task retained.

## 2026-12-06 — Connection purposes and standalone sync (0.4.18 / Codex 0.4.4)

- Unified Connections UI; manual bearer creation requires explicit purpose,
  one-session scope, name, and expiry. General integrations remain separate.
- Added shared owner/resource gates, explicit destination authorization,
  expiring credentials, recoverable rotation, single-use pairing, and OAuth
  device authorization for the standalone helper. Native state remains local.
- Removed an unsafe legacy device-key fallback: an expired connection grant
  must never regain access merely because its device key matches. Migration
  031 adopts only unambiguous existing pairs; remaining sessions need approval.
- Local production build and typecheck passed; 478 PostgreSQL-backed tests and
  16 Codex adapter tests passed. Browser flow verified pairing, code entry,
  repeated upload, selected resume, manual scopes, disconnect, mobile/desktop.
- Standalone lint could not run because this checkout has no ESLint config and
  `next lint` prompts for setup. No lint configuration was added in this round.
- Notification work from the concurrent session was preserved. Deployment and
  plugin publication require exact remote SHA and health verification below.

## 2026-12-07 — Task context sharing design

- Added a proposed task-context contract, current source assessment, delivery
  sequence and acceptance checks; linked it from the docs index, guide and TODO.
- Verified the published documentation home and six relevant existing pages
  return HTTP 200. Built an isolated export of committed source plus this docs
  change using Sphinx with `-W --keep-going`; build passed.
- Documentation only: application tests, typecheck, application build, schema
  checks and release-version bump are not applicable. No runtime feature,
  credential, port or database change is included.
- Preserved pre-existing task-version and session-launch work. Checked scoped
  diff whitespace, file sizes and staged paths; no secrets or source edits in
  this documentation change. Use the test-only commit trailer for Jenkins;
  GitHub Pages publishes through its existing docs workflow.

## 2026-12-08 — Session lifecycle and scoped task context (0.4.19 / Codex 0.4.5)

- Added canonical registration/naming, exclusive writer leases, SQL append
  fencing, context policies/grants, ancestor briefs and sibling history. Bound
  Codex hooks refresh context and verify final sync before retiring the run.
- Preserved existing human names and task assignments. Stop keeps the lease;
  crashes expire it. Context grants never expand recording/resume authority.
- Isolated staged export passed 492 PostgreSQL-backed Vitest tests, 21 Codex
  adapter tests, TypeScript checks and production build. Fresh and repeated
  migrations passed, including runtime bootstrap. Focused tests reran after
  fixing deploy-init's missing historical topics.external_key column, found
  by the browser smoke on a freshly initialized database.
- Real HTTP smoke checked registration, competing writers, policy, parent goals,
  sibling reads, read-token write denial, verified final sync and post-end denial.
  Curl checked health and unauthenticated rejection. Chromium checked saving
  owner policy, persistence on reload and mobile overflow.
- Strict Sphinx build and plugin archive verification passed. Added the lifecycle
  page and updated design/status, protocol, schema, security, guides and roadmap.
- Unrelated task-version, launch and notification work is excluded from the
  staged export. No production data, credentials or deployment ports changed
  during local verification. Remote publication is verified separately.

## 2026-12-11: Plugin update alerts (PCP 0.4.20 / Codex 0.4.5)

- Verified the Outdated badge, release URL, per-device Bark checkbox and
  badge removal after an upgraded check-in in a local production build.
  PostgreSQL tests covered concurrent check-ins, account isolation, multiple
  recipients and suppression after upgrade. The Bark transport was stubbed.
- Jenkins #40 failed at startup because the runtime image omitted migrations
  035 through 037. Restored those files from the deployed revision, then
  added migration packaging and verification to the image build.
- GitHub push `fc3f9ee` triggered Jenkins #41 (SUCCESS). The build passed
  typecheck, 400 unit tests, 96 database tests, plugin tests, storage checks,
  backup, deployment and channel sync. Verified the runtime image contains
  all three migrations, PostgreSQL recorded them, and the public health
  endpoint reported 0.4.20 at the same revision.

## 2026-12-11: Context launches (0.4.21 / Codex 0.4.8)

- Verified migration 038 on disposable PostgreSQL, 504 application tests,
  typecheck, production build, strict Sphinx, 25 adapter tests (serial after
  a stalled parallel worker), curl brief retrieval and Chromium publication.
- Tested nested placement, archive boundaries, immutable reads after deletion,
  stale revisions and mixed branches. No new host ports or required variables.

## 2026-12-11: Missed launch recovery and elapsed activity (0.4.22 / Codex 0.4.9)

- Verified 505 application tests on disposable PostgreSQL, typecheck, production
  build, 29 serial adapter tests and 28 Codex tests in network-isolated Alpine.
- Chromium observed 58s, 59s and 1m without refetching tasks. Recovery tests
  cover scope, naming, writer liveness, closed runs, concurrent starts and retry.
  The optional local recovery rule needs no new host ports or server settings.

## 2026-12-11: Windows polling (0.4.23 / Codex 0.4.10)

- Reproduced a stale upload after a missed Stop without a native writer handle.
  Tested delayed titles, same-run retry, idle expiry, foreign connections and
  fencing. Added Windows lifecycle tests to the plugin release workflow.
- Passed 31 adapter tests, 505 application tests with disposable PostgreSQL,
  typecheck, production build and strict Sphinx. No schema or host changes.

### 0.4.24 / Codex 0.4.11: Account resume

- Added migration 039, owner device reads and child launch. Verified repeated
  bootstrap, competing runs, grant scope, archive and credential revocation.
- Passed 506 application tests on disposable PostgreSQL, 32 adapter tests,
  typecheck, production build, strict Sphinx and diff checks. Checked owner
  preview via curl and dashboard clipboard through adapter context in Chromium.
- No new environment settings, ports or credentials. Kept unrelated edits in
  the primary checkout. Live Windows restart remains a device-side check.

### 0.4.25: Automatic task context

- Removed the sharing panel. Synced account devices inherit related task context
  by default. Existing restrictions and session write boundaries remain in effect.
- Passed 510 tests with disposable PostgreSQL, typecheck and production build.
  Verified a parent goal and sibling history with no policy via curl. Checked
  desktop and mobile task detail in Chromium, including network requests.

### December 12, 2026: Task-centric collaboration design

- Recorded the target design and migration sequence separately from current
  runtime guides. Marked superseded access-link planning notes as historical.
- Strict Sphinx HTML build and whitespace checks passed. Documentation only:
  no runtime tests, release bump, deployment, credential or data changes.

### December 13, 2026 — Board session resume (0.4.28)

- Separated desktop links for existing Codex threads from owner-only prompt
  copying. Tested an unattributed historical import and mismatched devices.
- Typecheck, production build, curl against a disposable database, 534 Linux
  tests with PostgreSQL and 37 Codex adapter tests passed. Windows also
  passed the launcher tests. Its filesystem cannot reproduce the operator
  CLI suite's POSIX mode assertion.

### December 13, 2026 — Browser fallback (0.4.29)

- Live verification showed that the browser can lack a device match even
  when the local launcher responds. Prefer the desktop link over the web
  viewer for an import with no copy option unless another host is detected.
- All 36 targeted tests, typecheck, production build, and the disposable
  task detail HTTP check passed.

### December 14, 2026 - PCP site and Bark icon (0.4.30)

- Verified the clipped outline in desktop light and mobile dark navigation,
  favicon metadata, and anonymous SVG and PNG responses in the local build.
- All 570 tests with disposable PostgreSQL, typecheck and production build
  passed. Checked passive app and CLI payloads with mock Bark delivery.

### December 15, 2026 - Approval pilot (0.4.31)

- Added the authenticated inbox, versioned questions, owner-only responses,
  reviewed defaults and the Codex waiter. Core hosts the in-process pilot.
- Initial checks passed for 17 database scenarios, nine UI cases and
  14 adapter tests. The database fixture used disposable PostgreSQL.
- The Jenkins workflow checks an isolated restore and Chromium with the
  actual command and fixture credentials. A live device trial still needs a
  release decision and a second device.

### December 15, 2026 — Approvals first (0.4.33)

- Preserved the ContextShare home icon and the core links on the right.
  Approvals is the first signed-in destination after the logo. Other
  components open from the grid beside search.
- Jenkins checks the label, link order, keyboard focus and hit targets at
  six widths. The phone reviewer opens the inbox from the navbar to answer
  the packaged waiter's question. The Codex 0.4.12 candidate includes the
  opt-in `pcp-approval` skill. Its release remains separate.

### December 15, 2026 — Latest message and Codex access recovery (0.4.34)

- Approvals links each visible question to the latest recorded message in
  its session. The server checks ownership, the current account and session
  binding on each request. The inbox, plugin and notifications receive no
  transcript text from the new view.
- Codex 0.4.12 no longer treats persisted resume metadata as a fresh loss
  of access on every prompt. Failed refreshes clear cached grants. A valid
  bound refresh is required to resume reading.
- Jenkins 83 verified 612 app and database tests, 158 protocol and adapter
  tests, a fresh install and an upgrade from 0.4.11. Chromium verified
  the link before a decision, after acknowledgement and after removal of
  access. The full interface run passed all 442 checks. A live board
  decision returned to the original run once. A retry returned only a
  reconciliation receipt.
- The published `pcp-codex-v0.4.12` archive matches the Jenkins checksum
  at `81d2d32`. The app advertises that tag in ContextShare.

### December 15, 2026 — Session timelines and component settings (0.4.35)

- Components is a single dropdown to the left of search on desktop and
  mobile. Approvals is first, followed by Stats, Search, Artifacts and
  Conditional Rules. The sample preview never changes repository rules.
- Account and deployment controls default to enabled. Turning off Approvals
  returns unanswered requests to local review. Optional Codex measurements
  require consent for the device and a verified active writer.
- Session stats links individual turns, messages and operations to the
  recorded conversation. Missing counts stay unknown. Durations and model
  usage are checked in a synthetic browser workflow with no live session data.
- Jenkins 86 verified 656 app and database tests, 175 protocol and
  adapter tests and 474 browser checks. The package matched the public
  pcp-codex-v0.4.13 release at a240f8c. The installed version can be
  upgraded from 0.4.12 without replacing the existing device enrollment.
- Component builds passed all 58 tests. Each of the five public repositories
  has its own webhook and package job. Messaging stays in contextshare.

### December 15, 2026 — Activity lanes and Windows presence (0.4.36)

- Choose Components → Stats for personal reports. Profile now has account
  controls and session counts. The stateless contextstats 0.3.0 library
  projects the records authorized and stored by PCP core. Component
  Jenkins build 3 passed 23 tests. The five component jobs passed 64 in total.
- The session clock groups actions and shows measured waits, including
  explicit subagent waits. Drag to select, scroll to zoom and open an
  event to inspect the recorded tool or jump to its linked message.
  Missing duration, usage and unexplained gaps remain Unmeasured.
- Approve all recommended previews eligible choices across the current
  filter. A separate confirmation applies only the reviewed revisions.
  Check the PCP root rules for continuing work during an owner decision.
- Jenkins 95 passed 677 application and database tests, 198 adapter
  and protocol tests and 476 display checks. Isolated browser exercises
  also verified the owner-only Stats report and the active highlighting
  and clearing of a simulated Windows turn. The migration verifier checks
  the 048 marker, timing column and validated constraint during deployment.
- The Windows release runner passed 26 lifecycle, activity and watcher
  upgrade checks before publication. The pcp-codex-v0.4.14 archive at
  8289f52 matched the Jenkins checksum. A new prompt is required after
  restarting Codex. The full desktop app was not operated on a real thread.
- Deploy only through the guarded pipeline after it verifies the database
  and both application bind directory archives. Leave enrollment, task
  bindings and existing measurement preferences unchanged.

### December 16, 2026 — Conditional Rules and component workspaces (0.4.37)

- **Conditional Rules** opens the private project library. Review pinned
  shared and project Markdown, test file conditions and inspect a task's
  authorized root-to-leaf prompt. Drafts preserve the previous publication.
  A project launch restriction cannot override a nearer conflicting link.
  Import reviewed Git objects only through the fingerprinted operator plan.
  Native instructions remain in Git. Agent additions have a separate
  deployment switch and require current grants. The packaged Codex 0.4.15
  client supports concrete repository-relative paths.
- **Stats** starts with unfinished branches above their roots, completed
  branches below and dashed context links. Compare sessions by page and
  project. Inspect action, token and trend charts, timing coverage and
  efficiency. The optional price calculator uses in-memory rates. Core
  stores the measurements. ContextStats 0.4.0 remains stateless.
- Session review separates a model's suggested outcome from the owner's
  decision. Changes to evidence require renewed review. No automatic
  closure occurs.
- **Search** adds scoped OpenSearch results and index status when enabled.
  The header can still find visible page text with the component disabled.
  **Artifacts** keeps immutable attachments separate from short private
  task files. Device file access is unavailable. Task files use a dedicated
  host directory and verified backup and restore.
- The five component jobs passed 71 checks in total. Jenkins 111 passed
  804 application and database checks, 34 Python checks and 171 Node
  checks. Its isolated workflows covered migrations, permission changes,
  session sync and browser workflows on the Linux worker. It rechecks the
  GitHub revision before backup and deployment. The new migrations are
  049 through 051. Keep the previous verified bundle until the post-import
  backup has passed its isolated restore.

### December 16, 2026 — Provider notifications and task prompts (0.4.38)

- Use the bell beside the account for the private inbox. In **Settings →
  Notifications**, choose events for that inbox, each Bark device and
  verified SMTP separately. Migration 052 preserves existing Bark settings.
  Subscriptions cover future events. No provider test contacts a real
  destination in the isolated browser suite.
- **PCP upgraded** compares the server version at application startup.
  A fresh install records a baseline. A preflight, unchanged restart or
  rollback queues no alert. Jenkins restored the 0.4.37 notification
  schema and verified a single opt-in notice across two 0.4.38 starts.
  Check the worker's authenticated poll and the startup marker separately
  from web readiness.
- Each component has a Settings panel. Look there for storage mapping
  and OpenSearch diagnostics. The source link is in the global footer.
  Check root-only task labels, point previews and expansion in Stats.
- A task links to its Rules prompt. Check rule sources by mouse, keyboard
  and touch. File conditions and Path diff use repository-relative paths.
  Refresh an outdated prompt before editing. Reconcile concurrent task
  description changes without discarding the local draft.
- Jenkins 123 at `b340b70` passed 593 application and 270 database checks,
  the adapter and packaging suites and the desktop and phone workflows.
  The Windows activity check follows the connection in the heading
  independently of session health. The hosted Windows and Linux jobs
  published Codex 0.4.17 from `bdc499e` with the same archive digest as
  Jenkins 118. The plugin retries a changed context scope once and
  withholds stale briefs. Existing sharing choices stay in effect.
- Before release, verify the current GitHub revision and the restore of
  PostgreSQL, media and task files. Keep the instance secret separate.
  After release, verify the public build, worker readiness and mounts.

See [Codex verification records](verification-codex.md) for later plugin checks.

### December 20, 2026 — Standalone and published builds (0.4.52)

- The five Jenkins package jobs published Approval `fa07c5d`, Artifacts
  `1c4837c`, Rules `6fc7143`, Search `3e2ebe4` and Stats `2cf7607`.
  The application and each component pin the CDK at `20d5d1a`.
- Verified 210 host paths, the library checksums and the clean build outputs.
  The standalone route manifest had 158 routes. All 29 additional routes
  appeared only in the full build. Verify runtime workers and client code
  too. The resolved manifest alone missed the previous bundling issue.
- Node 22 on Linux with disposable PostgreSQL passed 720 standalone and
  1,030 published checks without skips. Run the Jenkins browser and restore
  checks before rollout, then compare the public health revision to main.
