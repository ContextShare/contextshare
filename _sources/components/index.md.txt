# ContextShare component catalog

[Roadmap and priorities](../plans/minimal-core-roadmap.md) | [Service structure and CI](service-structure.md)

The application and Messaging live in
[ContextShare/contextshare](https://github.com/ContextShare/contextshare).
All five optional components have separate repositories and Jenkins jobs.
Each package owns its feature pages, API handlers, tests and any workers in
`src/host`. The [shared CDK](https://github.com/ContextShare/contextsharecdk)
provides styles, tables, paging, widgets and lazy loading through the pinned
`lib` submodule. Initialize it with `git submodule update --init --checkout -- lib`.

A clean checkout builds the standalone application. Its optional routes return
404. The [published build](../deployment-jenkins.md) integrates all five
packages. Operators and users can disable individual installed features.
Both builds retain the database schema so restored records remain intact.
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
| Agent adapters and plugins | Native hooks, transcript parsing, context delivery and offline retry | [Adapter ownership](../plans/agent-plugin-migration.md), [feature matrix](../plugin-feature-matrix.md) |
| Messaging | Existing AstrBot/OpenClaw relay. Planned in core: preconfigured chat adapters, group ownership, role binding and authorized cross-account context sharing. | [Messaging and access](service-structure.md#messaging-versus-notifications), [current broker](../broker.md) |
| Notifications | Use the bell and **Settings → Notifications** for recent events. Choose events separately for the web inbox, SMTP and each Bark device. | [Delivery and settings](../protocol-connections.md#notifications) |
| Administration and audit | Setup, access review, claims, diagnostics and audit events | [Security](../security.md), [logging](../logging.md) |

## Optional components

The desktop header shows as many page shortcuts as fit. On a phone, use
the bottom bar for **Sessions**, **Projects**, **Approvals** and **Rules**
when enabled. Open the grid button (**All** on a phone) for recent pages,
the remaining tools and **Settings**. Selecting the ContextShare icon
while signed in opens the taskboard.

In **Approvals**, signed-in owners can answer questions,
review prior decisions and follow **Latest message** to the linked session.
**Stats** opens the task forest and personal analytics. For a timeline open a session and choose
**Session stats** at the bottom. **Search** opens the query form and results.
**Artifacts** opens the file explorer. **Conditional Rules**
shows project instructions, path matches and the inherited prompt for each task.

The page switcher shows which components are off. Turning off a tool removes
its shortcut and its recent entry. Use **Settings → Component Settings →
Overview** to change your account defaults. A component disabled by the
server cannot be turned on from Settings. Turning off Search hides the full
search workspace and suggestions while keeping page find and the local
session title filter. Turning off Artifacts hides attachment previews. Both preserve
recording and existing data. Stats uploads also require device consent.

Open the account menu and choose **Settings → Connections** to manage devices.
**Source code** is in the single-line site footer.
The Settings sidebar lists application preferences, registered components
and developer tools. Choose **Search** for OpenSearch status or **Artifacts**
for the storage map. On a phone, expand the settings menu to change panels.
Each panel has its own direct link. Register component destinations in
`src/components/component-navigation.tsx`. Each destination enforces its own
access checks.

| Component | Repository | Today and intended function |
| --- | --- | --- |
| [Approval](approval.md) | `contextapproval` | Collect questions and return decisions to the original waiting agent. Separate from device enrollment. |
| [Stats](stats.md) | `contextstats` | Stateless comparisons of session times, waits and token use, a grouped timeline and a task forest model. PCP core owns the records. |
| [Conditional Rules](rules.md) | `contextrules` | Review project and task rules, preview path matches and publish additions. |
| [Search](../scoped-search.md) | `contextsearch` | Check index coverage and search authorized sessions, tasks and projects. |
| [Artifacts](artifacts.md) | `contextartifacts` | Edit private task notes, browse attachments and inspect storage mappings. Core retains references, hashes and access checks. |

See [session health](../session-health.md) for the evidence behind activity,
completion, interruption and recording freshness.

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
