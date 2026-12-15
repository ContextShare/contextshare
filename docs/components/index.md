# ContextShare component catalog

[Roadmap and priorities](../plans/minimal-core-roadmap.md) | [Service structure and CI](service-structure.md)

As of source 0.4.30, the implementation lives in
[ContextShare/contextshare](https://github.com/ContextShare/contextshare).
The tables distinguish existing code from planned work. Repository names below
are extraction targets, not a claim that a service has shipped or moved.

## Core: contextshare

These are modules in the same application, not services to deploy separately.

| Module | Function today | Reference |
| --- | --- | --- |
| Identity and access | Human sign-in, ownership, devices, credentials, scope and revocation | [Authentication](../auth-oidc.md), [connections](../protocol-connections.md) |
| Tasks and board | Objectives, parent/child links, priority, status, activity and delegation records | [Task model](../plans/task-centric-collaboration.md), `src/lib/task-store.ts` |
| Projects | Resolve remotes, aliases and workspaces across machines | [Project identity](../projects.md) |
| Sessions | Bind a native thread, track presence, fence competing writers and support explicit continuation | [Lifecycle](../session-lifecycle.md) |
| Recording and sync | Ordered messages, corrections, compactions, deduplication, receipts and export | [Sync](../session-sync.md), [export](../export-format.md) |
| Shared context | Published task briefs, ancestry, revisions, bounded sibling reads and source references | [Task context](../task-context.md) |
| Administration and audit | Setup, access review, claims, diagnostics and audit events | [Security](../security.md), [logging](../logging.md) |

## Optional components

Each row names one repository under [ContextShare](https://github.com/ContextShare).
Select the component name for the relevant documentation.

| Component | Repository | Today and intended function |
| --- | --- | --- |
| [Approval](approval.md) | `approval` | New. Collect blocking questions, compare options and return a human decision or clarification to the waiting agent. Separate from device enrollment. |
| [Stats](stats.md) | `stats` | Personal task and session totals exist in `src/app/api/v1/profile/route.ts`. Add a forest for completed, current and planned work and context relationships. |
| [Conditional Rules](../plans/minimal-core-roadmap.md#migrating-repository-instructions) | `conditional-rules` | New. Resolve versioned shared and project instructions, explain matches and retain decision history. Task briefs already exist. |
| [Search](../scoped-search.md) | `search` | `search/` and `src/lib/session-search.ts`: index, rank and suggest authorized results. A core-only keyword fallback is still required. |
| [Notifications](../protocol-connections.md) | `notifications` | `scripts/notification-worker.js` and `src/lib/notification-dispatch.ts`: Bark devices, subscriptions, delivery attempts and history. |
| [Messaging](../broker.md) | `messaging` | `broker/` and channel bridges: route AstrBot and OpenClaw messages, preserve channel identity and deliver replies. |
| [Artifacts](../session-files.md) | `artifacts` | `src/lib/attachments.ts` and media handlers: store and normalize files, images and audio. Core retains references, hashes and access checks. |
| [Speech](../plans/media-attachments.md) | `speech` | `speech/server.py`: turn authorized audio into text independently of storage and message recording. |
| [Agent Adapters](../plugin-feature-matrix.md) | `agent-adapters` | `adapters/`: native coding-agent hooks, parsing, context delivery, local launch and offline retry. Channel routing belongs to Messaging. |

## Other existing code

Host execution (`broker/executor.py`, `deploy/executor.compose.yaml`) stays
host-managed. It is not an Approval worker. One-off imports, merge tools and
legacy credentials follow the [retirement checks](../operations/legacy-recording-readiness.md).
Neither is a new required service. A future credential vault is outside this split.

To add a component, specify its owner, input permissions, output, unavailable
behavior, source paths, compatibility tests and rollback. Add its entry here
and a roadmap milestone only after agreeing on priority.
