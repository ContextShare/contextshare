# Release verification

Continue the [round log](LLM_CHECK.md#current-round-log) here. Record
the push revision, Jenkins results and observed deployment after rollout.

## 0.4.80 · December 30, 2026

Push `32767fc` started Jenkins 252. All 81 standalone, 825 application
and 573 database checks passed. Jenkins verified the adapters, desktop
and phone workflows, and the backup restore.

After the five package publications, Jenkins 253 and 254 passed the 54
integration checks and the deployment checks. Job 254 verified Approval
`c1d15ad`, Artifacts `d5dc5bf`, Rules `720a231`, Search `8074945` and
Stats `a37d7df`. All six consumers use CDK `61affcf`. The healthy app
and broker matched the push. PostgreSQL was healthy.

## 0.4.81 · December 30, 2026

Push `248f22e` started Jenkins 255. All 81 standalone, 835 application
and 576 database checks passed. The worker verified complete long turns
in the signed-in importer and userscript, order on retry, portable JSON,
human corrections, phone and desktop workflows and backup restore. The
healthy app and broker matched the push. PostgreSQL was healthy.

## 0.4.82 · December 30, 2026

Push `3ad3b80` started Jenkins 256. The 81 standalone, 835 application
and 576 database checks passed. The worker verified shared account
checks, project identity and import redaction, browser workflows and
backup restore. Approval 19, Rules 22 and Stats 20 published their
reviewed commits. Jenkins 257 and 258 each passed 54 integration checks.
Job 258 verified Approval `c80552a`, Rules `47c9573`, Stats `55302f9`,
Artifacts `d5dc5bf` and Search `8074945`. The healthy app and broker
matched the push. PostgreSQL was healthy.

## 0.4.83 · December 30, 2026

Push `2fb0e38` started Jenkins 259. All 81 standalone, 846 application
and 578 database checks passed. The worker verified the browser workflows,
import ordering, version history and backup restore. Approval 20,
Artifacts 15, Rules 23, Search 9 and Stats 21 published their packages.
Jenkins 260 and 261 each passed 54 integration checks. Job 261 verified
Approval `6edaa3b`, Artifacts `614378f`, Rules `a808870`, Search `bcc4830`
and Stats `a018e20`. The healthy app and broker matched the push.
PostgreSQL was healthy.

## 0.4.84 · December 30, 2026

Push `5bad869` started Jenkins 262. The 81 standalone, 855 application
and 578 database checks passed, along with the browser workflows and
backup restore. Approval 21, Artifacts 16, Rules 24, Search 10 and
Stats 22 published their packages. Jenkins 263 and 264 each passed 56
integration checks. Job 264 verified Approval `4070509`, Artifacts
`1c17276`, Rules `9fc7f17`, Search `bbed43c` and Stats `0a6c3c5`.
All six consumers use CDK `89e5515`. The healthy app and broker matched
the push. PostgreSQL was healthy.

## 0.4.85 · December 30, 2026

Push `9d0def7` started Jenkins 265. All 81 standalone, 865 application
and 578 database checks passed. Jenkins verified the shared routes,
account forms, ChatGPT source controls, keyboard sorting, nested history
dialogs and phone workflows. The app and broker reported the pushed
revision and all three services were healthy.

## 0.4.86 · December 30, 2026

Push `d986a31` started Jenkins 266. The 81 standalone, 872 application
and 578 database checks passed, including the new private page checks.
The browser workflows and restore passed. The app and broker matched
the push and PostgreSQL was healthy.

Approval 22, Rules 25, Stats 23, Search 11 and Artifacts 17 published
their packages. Jenkins 267–269 stopped before deployment because the
host still expected Approval's previous minimum. The new Stats sizing
helper also needed a reviewed path in the component manifest.

## 0.4.87 · December 30, 2026

Push `c490702` started Jenkins 270. The worker accepted Approval
`461ea28`, Rules `8692668`, Stats `e36330d`, Search `7181c2f` and
Artifacts `f2744f2`. All 81 standalone, 872 application and 578 database
checks passed. Jenkins verified the browser workflows and restore.
The healthy app and broker matched the push. PostgreSQL was healthy.

## 0.4.88 · December 30, 2026

Push `ca52689` started Jenkins 271. The worker passed 81 standalone,
872 application and 578 database checks, the browser workflows and
backup restore. Userscript 1.1.10 passed the image-only prompt cases.
The Settings check verified recovery after the importer failed to load.
The app and broker matched the push and all three services were healthy.

## 0.4.89 · December 30, 2026

Push `cf7b77e` started Jenkins 272. All 81 standalone, 872 application
and 578 database checks passed. Offline Chromium ran the installer with
fictional chats and verified automatic page sync, a sidebar scan,
oldest-first navigation and duplicate receipts in one tab. The browser
workflows and backup restore passed. The app and broker matched the
push and PostgreSQL was healthy. This check used simulated Tampermonkey
storage and transport. It cannot confirm an installation on a user device.

## 0.4.90 · December 30, 2026

Push `4691486` started Jenkins 273. All 81 standalone, 872 application,
578 database and 102 ChatGPT adapter checks passed. Offline Chromium
verified retry and cancellation after the server rejected an update.
The browser workflows and backup restore passed. The healthy app and
broker matched the push. PostgreSQL was healthy.

## 0.4.91 · December 30, 2026

Push `52eda8f` started Jenkins 274. The worker passed 81 standalone,
872 application, 578 database and 115 ChatGPT adapter checks. Offline
Chromium verified delayed tab storage, a late sidebar row, retry and
duplicate receipts. Browser workflows and backup restore passed. The
app and broker matched the push and PostgreSQL was healthy. The public
installer served version 1.1.13.

## 0.4.92 · December 30, 2026

Push `91f20d4` started Jenkins 275. All 81 standalone, 872 application,
578 database and 123 ChatGPT adapter checks passed. Offline Chromium
verified distinct receipt counts across retries and the final chat count
after a page update. The browser workflows and backup restore passed.
The healthy app and broker matched the push. PostgreSQL was healthy.
The public installer served version 1.1.14.

## 0.4.93 · December 30, 2026

Push `95a7dfe` started Jenkins 276. All 81 standalone, 873 application,
578 database and 129 ChatGPT adapter checks passed. Offline Chromium
verified that switching branches after an interrupted update pauses
history sync until a matching receipt arrives. The browser workflows
and backup restore passed. The healthy app and broker matched the push.
PostgreSQL was healthy. The public installer served version 1.1.15.

## 0.4.94 · December 30, 2026

Push `c5f41ee` started Jenkins 277. All 81 standalone, 873 application,
578 database and 133 ChatGPT adapter checks passed. Offline Chromium
verified automatic sync when the account control or transcript appears
after a layout change. The browser workflows and backup restore passed.
The healthy app and broker matched the push. PostgreSQL was healthy.
The public installer served version 1.1.16.

## 0.4.95 · December 30, 2026

Push `9c5fa02` started Jenkins 278. All 81 standalone, 873 application,
579 database, 144 ChatGPT adapter and 291 Codex adapter checks passed.
Offline Chromium verified recovery after the next chat failed to open.
The browser workflows, migration replay and backup restore passed.
The healthy app and broker matched the push. The notification worker
and PostgreSQL were healthy. The public installer served version 1.1.17.

## 0.4.96 · December 30, 2026

Push `c9c021f` started Jenkins 279. All 81 standalone, 885 application,
579 database, 150 ChatGPT adapter and 291 Codex adapter checks passed.
Chromium verified Projects sorting and resizing. The offline installer
check covered growing replies, stalled generation and retry. Browser
workflows, migration replay and backup restore passed. The healthy app
and broker matched the push. The notification worker and PostgreSQL
were healthy. The public installer served version 1.1.18.

## 0.4.97 · December 31, 2026

Push `e16318e` started Jenkins 280. All 81 standalone, 918 application
and 579 database checks passed. The worker verified browser workflows,
the backup and the deployment. The public installer served 1.1.19.

## 0.4.98 · January 1, 2027

Push `0b57dab` started Jenkins 284. All 81 standalone, 919 application
and 602 database checks passed. The worker verified browser workflows,
the backup and the deployment. Migration 075 supplied a scope for older
rules. In the synthetic refresh fixture, the initial L1 response body was
1,401 bytes. A subsequent unchanged read returned a verified empty body.
This measurement excludes headers and does not estimate model tokens.

## 0.4.99 · January 1, 2027

Push `dc82d12` started Jenkins 286. All 86 standalone, 928 application
and 622 database checks passed. The worker verified the backup, browser
workflows and deployed revision with Rules 0.4.21 and Stats 0.6.13.
The copy checks covered independent drafts, selection across pages,
duplicate detection and confirmation before broadening task scope.
The synthetic L1 response body measured 1,430 bytes on first read and
zero on the unchanged refresh.

## 0.4.100 · January 1, 2027

Push `f6e9a30` started Jenkins 287. All 86 standalone, 931 application
and 622 database checks passed. Jenkins verified 126 application and
database test files with no skipped checks. It archived the static site
and checked the adapters, browser workflows, backup and deployed revision.
The running app matched the push. The expanded L1 fixture returned 1,671
body bytes initially and zero on an unchanged refresh. This measures
response bodies only.

## 0.4.101 · January 1, 2027

Push `e9c18e6` started Jenkins 288. All 86 standalone, 931 application
and 622 database checks passed. The application and database suite covered
126 files with no skips. Jenkins verified the adapters, browser workflows,
restore, production backup and deployed revision. Component updates now
run the complete application and database suites.

Rules 27 published 0.4.22 at `dfed21e`. The downstream Jenkins 289 run
verified 932 application and 623 database checks in 126 files with no
skips. Chromium checked task publication counts, full Markdown review,
keyboard focus and a copy of the active publication despite a newer
draft. The restore, production backup and deployment checks passed.
The running manifest matched the publication.

Artifacts 19 published 0.3.15 at `73a9435`. Jenkins 290 ran 945 application
and 623 database checks in the same 126 files without skips. Account
isolation, folder navigation, previews, download checksums and the other
browser workflows passed. The worker verified restore, backup and the
running revision. The deployed manifest included the new Artifacts package.

## 0.4.102 · January 1, 2027

Push `8a3b07e` started Jenkins 291. It passed 86 standalone, 953
application and 623 database checks. All 126 application and database
files ran without skips. The worker verified the packaged adapter on
Linux, session receipts, narrow controls, the 1.1.22 userscript with
fictional conversations, restore and the production backup. The app
and broker both reported the tested revision. A native Windows run and
live browser import still need independent confirmation.

Rules 28 published 0.4.23 at `1fa1228`. Jenkins 292 passed all 958
application and 623 database checks across 126 files. Browser checks
covered selecting across pages, reviewing the published action, confirming
a task scope change and opening the destination drafts. The draft view
survived reload and history navigation. The worker verified restore,
the production backup and deployment. The running app and broker matched
`8a3b07e` and the deployed Rules package matched the component push.

## 0.4.103 · January 1, 2027

Push `8a07a06` started Jenkins 293. All 86 standalone, 961 application
and 623 database checks passed. The worker verified a delegated
session from its first hook through registration, condition checks,
action selection, reporting, withdrawal and recovery. It also checked
draft counts after copying, links to matching publications and mobile
task controls. Restore, backup and deployment passed.

Stats 25 published 0.6.14 at `fb275bf`. Jenkins 294 verified all
1,584 application and database checks in 126 files with no skips.
Chromium checked comparison controls at 320 and 1024 pixels and table
width at 1920 and 2560 pixels. The worker verified the backup and
deployment. The app and broker reported `8a07a06` and the installed
Stats and Rules packages matched their publications.

## 0.4.104 · January 1, 2027

Push `e0fd108` started Jenkins 295. All 89 standalone, 964 application
and 626 database checks passed. All 126 application and database files
ran without skips. The worker checked registration in both orders,
concurrent project claims, distinct project labels and the parent and
project of a delegated session. It exercised userscript 1.1.23 with
fictional conversations. Restore, production backup and deployment
passed. The healthy app and broker reported the pushed revision. The
manifest included Rules `1fa1228` and Stats `fb275bf`.

## 0.4.105 · January 1, 2027

Push `1d2eb6b` started Jenkins 296 with CDK `f3e7996`. The 65 CDK,
89 standalone, 964 application and 626 database checks passed. All
126 application and database files ran without skips. Chromium checked
the mobile history controls, project paging and the Stats comparison
on phones and wide screens. The worker exercised the shared database
fixtures, restored the backup and verified deployment. The app and
broker reported the pushed revision. PostgreSQL was healthy.

Rules 29 published 0.4.24 at `3ad716e`. Jenkins 297 checked all
964 application and 627 database cases in 126 files with no skips.
Chromium verified that copying a duplicate refreshed both destination
totals after a publication in another tab. The worker checked mobile
history, access controls, restore, backup and deployment. The running
Rules package matched the publication on host `1d2eb6b`.

Stats 26 published 0.6.15 at `c6fbce2`. Jenkins 298 passed all 1,591
application and database checks in 126 files with no skips. It verified
message identity, daily chart controls and comparison views at 320,
1024, 1920 and 2560 pixels. Restore, backup and deployment passed.
The healthy app and broker reported `1d2eb6b`. The installed package
matched the Stats push.

Rules 30 published 0.4.25 at `57d9054`. Jenkins 299 passed all 964
application and 628 database cases across 126 files without skips.
The copy checks exercised both review orders, uppercase identifiers and
reversed path filters. Each selection produced one draft with the first
reviewed summary and one skipped duplicate. Browser workflows, restore,
backup and deployment passed. All services were healthy on `1d2eb6b`
with Rules `57d9054` and Stats `c6fbce2`.

## 0.4.106 · January 1, 2027

Jenkins 300 verified push `f5f4ba2` with 65 CDK, 89 standalone,
964 application and 628 database checks. The browser, upgrade,
restore, backup and deployment workflows passed. The running app
and broker matched the release.
