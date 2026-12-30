# November 2026 verification records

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
