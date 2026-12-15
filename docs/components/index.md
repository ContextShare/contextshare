# ContextShare component catalog

[Roadmap and priorities](../plans/minimal-core-roadmap.md) | [Service structure and CI](service-structure.md)

As of source 0.4.31, the implementation lives in
[ContextShare/contextshare](https://github.com/ContextShare/contextshare).
The tables distinguish existing code from planned work. Repository names below
are extraction targets, not a claim that a service has shipped or moved.
Use lowercase `context` followed by the short component name, without a
separator, for repositories under [ContextShare](https://github.com/ContextShare).

## Core: contextshare

Core owns these capabilities. Some code runs on the user's device or in a
worker, but it is maintained in the core repository.

| Module | Function today | Reference |
| --- | --- | --- |
| Identity and access | Human sign-in, ownership, devices, credentials, scope and revocation | [Authentication](../auth-oidc.md), [connections](../protocol-connections.md) |
| Tasks and board | Objectives, parent/child links, priority, status, activity and delegation records | [Task model](../plans/task-centric-collaboration.md), `src/lib/task-store.ts` |
| Projects | Resolve remotes, aliases and workspaces across machines | [Project identity](../projects.md) |
| Sessions | Bind a native thread, track presence, fence competing writers and support explicit continuation | [Lifecycle](../session-lifecycle.md) |
| Recording and sync | Ordered messages, corrections, compactions, deduplication, receipts and export | [Sync](../session-sync.md), [export](../export-format.md) |
| Shared context | Published task briefs, ancestry, revisions, bounded sibling reads and source references | [Task context](../task-context.md) |
| Agent adapters and plugins | Native hooks, transcript parsing, context delivery, local launch and offline retry | [Adapter ownership](../plans/agent-plugin-migration.md), [feature matrix](../plugin-feature-matrix.md) |
| Messaging | Existing AstrBot/OpenClaw relay. Planned in core: preconfigured chat adapters, group ownership, role binding and authorized cross-account context sharing. | [Messaging and access](service-structure.md#messaging-versus-notifications), [current broker](../broker.md) |
| Notifications | Bark works today. Planned: a dedicated web bell for event notifications, preferences in Settings and email via user-configured SMTP as the default external channel. | [Web inbox](service-structure.md#web-notification-bell), [SMTP settings](service-structure.md#user-configured-smtp), [current Bark API](../protocol-connections.md#bark-notifications) |
| Administration and audit | Setup, access review, claims, diagnostics and audit events | [Security](../security.md), [logging](../logging.md) |

## Optional components

These five components are the only new repositories planned under `ContextShare`.
Build Messaging in `contextshare` alongside agent adapters and notifications.

When signed in with Casdoor, choose **Approvals** beside the logo to answer
waiting agents. It stays visible on phones. Open **Components** using the grid
icon to the left of search for the other tools. **Stats** opens personal
totals on your profile, and **Search** opens the full search workspace.
**Artifacts** opens Sessions so you can select a session and view its
attachments. **Conditional Rules** is marked as planned. Personal totals and
decisions require a Casdoor account.

**Sessions**, **Projects**, **Connections** and **Source** stay on the right,
inside **Menu** on phones. Register component destinations in
`src/components/component-navigation.tsx`. Each destination enforces its own
access checks.

| Component | Repository | Today and intended function |
| --- | --- | --- |
| [Approval](approval.md) | `contextapproval` | In-process pilot in core. Collect questions and return decisions to the original waiting agent. Separate from device enrollment. |
| [Stats](stats.md) | `contextstats` | Personal task and session totals exist in `src/app/api/v1/profile/route.ts`. Add a forest for completed, current and planned work and context relationships. |
| [Conditional Rules](../plans/minimal-core-roadmap.md#migrating-repository-instructions) | `contextrules` | New. Resolve versioned shared and project instructions, explain matches and retain decision history. Task briefs already exist. |
| [Search](../scoped-search.md) | `contextsearch` | `search/` and `src/lib/session-search.ts`: index, rank and suggest authorized results. A core-only keyword fallback is still required. |
| [Artifacts](../session-files.md) | `contextartifacts` | `src/lib/attachments.ts` and media handlers: store and normalize files, images and audio. Core retains references, hashes and access checks. |

## Other existing code

Speech recognition belongs to external infrastructure. The existing `speech/`
sidecar is not a ContextShare component to provision. Verify consumers and
preserve existing audio and transcripts before retiring or relocating it.

Host execution (`broker/executor.py`, `deploy/executor.compose.yaml`) stays
host-managed. It is not an Approval worker. One-off imports, merge tools and
legacy credentials follow the [retirement checks](../operations/legacy-recording-readiness.md).
Neither is a new required service. A future credential vault is outside this split.

To add a component, specify its owner, input permissions, output, unavailable
behavior, source paths, compatibility tests and rollback. Add its entry here
and a roadmap milestone only after agreeing on priority.
