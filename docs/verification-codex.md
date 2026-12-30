# Codex verification records

## December 30, 2026 · Core 0.4.68

Approval 0.2.6 and Artifacts 0.3.4 support a one-time project link for
existing task-only folders. The PostgreSQL cases cover concurrent requests,
revoked access, ownership changes, archived projects, session moves,
older history entries and an unowned project linked to an administrator’s
own task. Replaying migration 071 kept the original pins.

The combined Linux suite passed 1,309 tests in 115 files, including 544
database tests and 22 task-file cases. Both production builds and TypeScript
passed. Chromium passed 737 shared checks. On a phone the reviewer
cancelled a link, confirmed the same destination and opened the old page.
Both original file references and the earlier decision survived.

Curl verified 401 without sign-in, 403 without CSRF, 400 for extra fields
or missing confirmation, 409 for a changed destination and 200 for a
same-project retry. The project list returned the original folder.
The published Codex 0.4.31 download matched both release checksums,
all 74 source entries and the installed plugin files.


## December 30, 2026 · Core 0.4.67

Approval 0.2.5 keeps a new preview folder with the explicit task project
when the session has none. Tests covered a first upload on a revision,
lost replies, removing or changing project links, ownership changes and
access to an earlier question. Existing task-only folders stayed in place.

Conditional Rules 0.4.8 shortens generated import labels. Tests compared
history, activity, exports and decisions before and after migration 066,
including an older draft with a new label in its second revision.

The integrated build passed 1,303 checks across 115 files on Node 22,
including 539 PostgreSQL tests and all 21 task-file storage cases. Both
production builds and TypeScript passed. Browser checks exercised
approvals, private downloads, conditional rules, mobile settings, task
history and a fictional ChatGPT import. HTTP checks covered missing
authentication, condition validation, repeated imports and revocation.

## December 30, 2026 · Codex 0.4.31

Jenkins build 222 deployed core 0.4.66 from `226cc4cf` after 1,296
application and database tests, 79 standalone checks and 737 shared
browser checks. The hosted Windows and Linux release jobs passed.
The published installer archive and checksum file matched the Jenkins
candidate. All 74 manifest entries matched the tagged source.
The live health endpoint reported the deployment commit. Runtime checks
covered migrations through 070 and a separate backup restore.

The packaged waiter uploaded two small HTML examples in the isolated
browser workflow. The phone opened the original prompt, asked for a change
and viewed the new prompt. Both revisions kept their original pages. The
folder link opened the same question and another account could not read
it. A new branch required a fresh decision. Ending a writer allowed a
historical branch, while a temporary loss of contact kept it pending.

Linux Node 22 passed the upload, revision, report and redaction checks.
The projectless naming tests used a loopback service and fictional
labels. They covered existing titles, explicit prefixes, stale settings,
changed titles, registration retries and expiry of the 90-second offer.
The browser import checks verified a separate revocable credential, a
single receipt per turn, and pause and navigation behavior in a synthetic
page. A real browser installation still needs owner sign-in and opt-in.

## December 29, 2026 · Artifact previews

Core 0.4.65, Approval 0.2.3 and Artifacts 0.3.2 passed a Linux production
build, 744 unit and 497 PostgreSQL tests. A disposable owner saved synthetic
JSON and HTML documents, then a writer pinned the revisions. Curl confirmed
that a newer head preserved the selected bytes and that anonymous, foreign
and mismatched requests failed. Chromium exercised thumbnails, filters,
mobile overlays and isolated HTML at 320, 375 and 1,380 px. After one
intermittent access check failed, four consecutive runs passed. The
decision stayed empty and the frame sent no requests.

## Codex 0.4.30 and Conditional Rules

Jenkins build 214 at `9b528b21a` passed 1,233 application and database
checks, 79 standalone checks and the browser workflows. The release
workflow passed on Windows and Linux. The published archive matched
the Jenkins SHA-256 digest and all 74 manifest entries. The installer’s
verification mode passed without changing an enrolled device.

Check that a condition observation belongs to the current writer.
An inherited decision may lack that session’s observation. A receipt
can confirm an instruction reached the prompt or read command. Require
a separate report for the outcome. Verify that duplicate reports cannot
replace a previous one and changing the task brief clears current credit.

Open a sample approval on a phone and desktop. Each option must load
its exact JSON revision. Filtering and expanding a preview must leave
the decision unchanged.

## Codex 0.4.18 verification

- Hold the lifecycle lock through a prompt, then release it. Check that
  history reads stay blocked until a fresh grant succeeds. A read-only
  probe must leave a healthy snapshot intact. Try a replacement run
  and an overlapping read.
- Interrupt the second sync batch and the manifest retry. Check the
  guard message, previous receipt and recovery by the detached watcher.
  Keep the public server release reference on the last published plugin.
- Jenkins 125 passed 130 Codex checks, 863 application and database
  checks and the packaged browser workflows. Windows and Linux jobs
  published 0.4.18 from `a94fa39`. Its archive matched Jenkins. With
  the tag now published, the next server build can advertise 0.4.18.

## Mobile Stats 0.4.39 and Codex 0.4.19 checks

- Jenkins 129 at `ae31819` passed 869 checks, the 130 Codex tests and
  browser workflows. The twelve-sibling phone fixture spans 420 pixels
  before scaling. Repeat on short screens with opposing 100-round branches.
- For Codex, stream an isolated fixture over 64 MiB. Split UTF-8 at a
  block boundary. Check redaction, original message identities and Stats
  ordinals. Interrupt verification with an append and a rewrite. Require
  a stable rehash before presence, context or Stats can reuse the receipt.
- Hold a writer lock during SessionEnd and check safe final replay.
  Keep the server's plugin version on the published tag until the new
  archive passes Jenkins and hosted Windows and Linux verification.
- Jenkins 132 at `0772981` passed 146 Codex tests and 869 core and
  database checks. Hosted Windows and Linux jobs verified the packaged
  0.4.19 client. The published archive matched Jenkins. The next core
  build can advertise that tag.
- Move a resumed thread to a restricted branch in a disposable database.
  Verify that a new task policy grants only its own brief and session.
  Exclude parent, sibling and earlier source history. Confirm revocation.

## ContextShare 0.4.25

On Windows the installed 0.4.24 hooks showed as modified. A new chat
listed the skills but received no hook context. Verified the new developer
context on a first request in a temporary Codex profile. Checked the
local question redirect, update notice and owner opt-out on fixtures.
On Linux all 208 adapter checks passed. The Windows release selection
plus waiter tests passed 111 checks.

## ContextShare 0.4.26

- Replay the same opted-in recording against base, timing and detail
  capabilities. Check both replay directions in PostgreSQL and verify
  that an unchanged step retains its key and message anchor.
- Check that a delayed counter snapshot preserves one provider report
  and that a response spanning several tools never charges each tool.
  Exercise the 200-event and 256 KiB limits with long public URLs.
- Exercise the event inspector on desktop and mobile, including paging,
  source links, command search, overlapping intervals and missing evidence.
- On Windows, use a registered long turn across a sync gap longer than
  the lease. Verify activity independently of the last message. Confirm
  that expired evidence and unrelated threads cannot renew the writer.

## ContextShare 0.4.27

Two Windows tests use a disposable server and synthetic activity. Check
the task light and the session connection separately from sync health.

- Pause uploads for 107 seconds. Emit native events every 20 seconds,
  including compaction. Check that only fresh events renew the writer.
  All 23 samples showed Working.
- Hold the lifecycle lock throughout a seven-batch upload by delaying
  each batch for 15.3 seconds. Append a native command every 15 seconds
  and poll presence every five seconds. Version 0.4.26 lost activity on
  10 of 24 checks because the upload kept the new expiry only for Stats.
  Persisting the acknowledged expiry kept all 24 checks active. Stop
  cleared the task light and SessionEnd closed the connection.
- Replay PowerShell writes and wrappers with Stats enabled. Verify
  missing labels can be filled without changing previous command lists,
  source URLs, event keys or provider totals.
