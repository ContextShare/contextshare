# Legacy recording retirement readiness

**No cutover authorized.** This exercises the [collaboration plan](../plans/task-centric-collaboration.md)
against synthetic projections of the [current lifecycle](../session-lifecycle.md).
It cannot inventory a running deployment, issue credentials, revoke access, or
apply a migration. No external input, database URL, file path or server needed.

## Local rehearsal

From the checkout with dependencies installed (including `better-sqlite3`):

```sh
node scripts/recording-readiness/cli.mjs inventory --synthetic
node scripts/recording-readiness/cli.mjs rehearse --synthetic
node_modules/.bin/vitest run tests/recording-readiness.test.ts --no-cache
```

Each run builds a fresh query-only SQLite source in memory. Time is fixed at
2026-12-12 12:00 UTC. A zero exit means the command succeeded, **not** that
recording is safe to switch. Unexpected inputs exit 2. Stop on any mismatch.

- Expect 9 sessions, 3 tasks, 11 messages, 2 candidates and 7 holds. A candidate
  has consistent projected evidence only; it is not an authorized writer.
- `original` and archived `copy` share an account, agent and native ID across
  devices. Neither wins. Matching IDs in another account or agent are separate.
  Only consider keys matching the exact stored device and adapter plus UUID
  (Codex/Claude) or `ses_` ID (OpenCode). Review opaque keys and missing fields;
  never fill them from grants, labels, task titles, receipts or host names.
- `original` and `alternate` have multiple current upload devices. Check both
  direct scopes and `connection_sessions` (031). Current means within credential
  and grant lifetime and not revoked, **not** that all access checks pass.
  Resume grants are not upload evidence. Expired and revoked rows stay visible.
- `old` predates the documented 0.4.11 Codex baseline. `unknown` lacks a version.
  Version and reported pending counts are hints, not adapter parity or receipts.
  Review manager credentials separately; their scope alone cannot prove use.
  Standalone `resume_` tokens are transcript handoffs. Temporary links are
  `access_codes` (hard expiry and one-hour idle limit), not `session_links`.
- `resumed` retains its archived session and completed `old-child` task under
  `root`. Compare recorded parent, current tasks and owners (039). Review moved
  or missing sources. Never flatten, retitle or reconstruct old resumes.

## What rollback proves

The rehearsal serializes the query-only source and opens an independent memory
copy. It stages one `recording_review` decision per session in a transaction,
rolls back unconditionally and checks that the table is gone. Compare `before`,
`staged` and `rolledBack`: both SHA-256 digests and all row counts must match
the source. Tests also compare serialized source bytes across repeated runs.

The history digest covers every projected column of tasks, sessions, links,
continuations, receipts and messages. Messages sort by session, ordinal and ID,
not arrival time. This includes the ordinal gap, correction reference, content,
stable event IDs and timestamps. Access metadata has its own digest. No
transcript bodies, credential values or credential hashes appear in the report.
This proves reversal of the **decision table only**, not PostgreSQL restore,
rollback of a future migration or reactivation of retired credentials.

## Gates for a separately approved change

Treat any unknown as a stop condition. Keep a reviewed list of historical-only
exceptions, not exceptions permitting new writes.

1. **Inventory and recovery.** Obtain explicit permission for backup access.
   On an isolated PostgreSQL restore, reconcile projections with the final
   binding schema, including provider aliases, old key formats, manual imports,
   scoped manager permissions, offline clients and actual usage. Separate chat
   and broker identities. Require owner review for every unbound, conflicting,
   copied or moved record. Preserve each ID; never infer ownership or merge.
2. **Connected devices only.** Demonstrate on every create, append, sync,
   import and replay path a current authorized account connection, owner and
   task checks, immutable execution device/agent/native ID, and a single fenced
   writer. Reject expired, disconnected, wrong-owner and competing writers.
   Reopen the same thread on its original device. Reject copied IDs; another
   device or agent needs a fresh thread and session on the same task by default,
   a source link, no inherited messages and idempotent retries. No transfer on
   device loss. Identity recovery requires separate verification and approval.
3. **Replay and reads.** Verify Codex, Claude Code and OpenCode reconnect after
   offline work and rotation. Require stable event IDs, original timestamps,
   no duplicate appends, and verified receipts, not presence. Keep authorized
   in-account history/context reads and enrollment working. A read grant,
   launch marker or shared task must never permit a write to the source.
4. **Coordinated retirement.** Map issuance and consumption across UI, API,
   adapters, import tools and docs. Test rejection of temporary links, standalone
   tokens (including read-only handoffs), manual uploads, manager bypasses and
   alternate-device uploads. Do not retire authenticated context or broker
   access by association. Require replacement clients before removing paths.
5. **Restore and approval.** Dry-run the actual migration on a disposable copy
   of a verified backup. Compare complete history and access manifests before,
   during and after reversal, including task ancestry, spawn/continuation edges,
   corrections, audit records, compactions, attachments and sync keys omitted
   from this fixture. Preserve approved differences separately. Test the prior
   application against the restored copy and reconcile any intervening writes.
   Stop on any unexplained change, failed restore, or missing receipt. Record
   backup identity, revisions, hashes, recovery time, rollback owner and review
   decisions privately. Require explicit owner approval for data changes,
   credential retirement and release. Never automatically restore revoked access.
