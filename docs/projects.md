# ContextShare projects across machines

A **project** groups related sessions, Git remotes and working directories.
One project can have several repositories or mirrors and several checkouts
per instance. Projects can share a repository or have overlapping directories.
Editing a definition preserves the project ID and existing session links.

## Find and assign work

The sprint board at `/projects` has three views. **List** and **Category**
include tasks without projects. **Project** shows each task under its
linked projects. A child with a different project from its parent appears
in its own group. Use the gear at the right of a project heading to open
its definition. The gear appears only in **Project** view.

In **List**, open **Archived** to browse completed tasks without losing
your place among active tasks. Each list has its own page controls.
On a phone, open a task card for more details. Under **Sessions**, use
the arrows to change pages or **Copy task ID** to hand off that task.

When the board first loads with tasks that have no visible project, a
warning links to **Settings → Projects**. It fades after three seconds.
You can keep working or return later through the account menu.

In **Settings → Projects** (`/settings#projects`), choose one of these views.

- **Unassigned tasks** lists open and completed tasks without a visible
  project link. A task with several projects counts as assigned even if
  it has no primary project. Search for tasks, select them, choose a
  primary project and confirm. A concurrent assignment takes precedence.
  The review refreshes after a save and reports skipped tasks.
- **Unassigned sessions** lets you check suggestions or choose a project
  for individual sessions. Assigning a task leaves its sessions unchanged.
- **Project definitions** includes accessible projects with no tasks.

The board can infer project links from active direct sessions until
someone explicitly edits the task's project links. A task with a
deliberately cleared project list stays available for manual review.

## Edit a project

1. In **Settings → Projects**, open **Project definitions**. Search by name, ID or
   remote. Select **Edit** next to the project.
2. Update the display name and description. Enter each remote as an HTTPS
   URL, SSH address or `host/owner/repo`. The first entry supplies the
   suggested clone command.
3. Add a row for each allowed working directory. Pick an instance or type
   its exact device ID. Set the machine type and absolute checkout path.
   The label and default branch are optional. Use the same type for each
   row on the same instance.
4. Choose **Save project**. Changing a list makes that list authoritative
   for plugin registration, even if you remove every entry. A plugin can
   refresh the last-seen time of a listed checkout. To restore a removed
   checkout or remote, add it back in the editor.
5. When Conditional Rules is enabled, choose **Rules** beside the project
   or **Task rules** in the editor. **New task defaults** shows the published
   prompt and conditions. Select a linked task to check its decisions.
   Rules follow the stable project key through display name changes.

The owner and administrators can edit the definition and view directory
paths. A shared session alone gives read access to the project summary and
the caller's own visible sessions. Instance suggestions come from the
signed-in account's active upload instances. Entering an ID or path helps
match sessions and grants no filesystem access. The prompt link is available
to the signed-in owner or an administrator managing an unowned import.

The browser retrieves a revision from `GET /api/v1/projects/:id`. It sends
that revision, `display_name`, `description`, `git_remotes` and `workspaces`
in one authenticated `PUT /api/v1/projects/:id`. Each checkout contains
`device_id`, `device_label`, `device_kind`, `directory` and `default_branch`.
The server checks ownership and the revision under a lock. A stale write
returns HTTP 409 and keeps the draft on screen. Copy any changes to retain
before discarding the draft and reloading. Ordinary last-seen updates leave
the revision unchanged.

## Device maintenance

A device maintenance project covers all local drives for its registered
account and device. Its definition shows the device ID. You can change
the name and description. The device scope is fixed and has no Git remotes
or checkout directories. This scope grants no filesystem access.

A task can have one maintenance project. It must belong to the same account.
Every active session directly attached to the task must belong to that
account and device. Sessions on different devices can still share an
ordinary project. The editor checks project IDs so identical device names
on two accounts stay separate.

## Stored data

| Table | What it holds |
|---|---|
| `projects` | display name, canonical key, description, git remotes, owner, per-field sync clocks |
| `project_aliases` | explicit extra keys that resolve to a project (e.g. `name:old-folder-name`) |
| `project_workspaces` | where the project lives on each machine: device id, label, kind (`openclaw-container`, `linux`, `linux-remote`, `windows`, `macos`), absolute directory, default branch, last seen |
| `sessions.project_id`, `context_title`, `context_summary` | the project a session belongs to and what this task is about |
| `sync_conflicts`, `merge_tasks` | the losing side of concurrent edits, and pending AI merge requests |

See [data-model.md](data-model.md) for columns and
[protocol.md](protocol.md#projects-web-ui) for the APIs.

## Stable identity and matching

For compatibility with the OpenCode `session-manager` plugin, each project
keeps the canonical identifier assigned when it was created.

1. **Git remote.** Normalized to `host/owner/repo` like the plugin's
   `remoteKey`. ContextShare drops the scheme, credentials, `.git` and
   trailing slash, then lowercases the host. The initial key is
   `git:<host/owner/repo>` in lowercase.
2. **Directory name.** Without a remote the key is `name:<basename>`
   in lowercase, matching the plugin's `idForName`.
3. **Aliases.** Anything else that should resolve to a project is an explicit
   row in `project_aliases`. PCP never folds two projects together by guessing.

### When a project appears twice

A device may discover a folder before it learns the remote. A second
registration with the same owner, name and exact checkout then returns a
conflict if the folder has no saved remote or remote alias. This also
works in reverse when the remote arrives first. The service serializes
simultaneous claims for the same persistent checkout.

Open **Settings → Projects → Project definitions**. Check the owner,
device and directory. If the folder belongs to the same project, edit
that definition and add the verified remote. Retry registration using
the existing project. This keeps the task links and Rules on one ID.

Independent projects can share a name. The table and assignment controls
add identifying details before filtering and pagination. The editor keeps
the original name. An archived project keeps its history and cannot receive
new assignments.

### Consolidate a verified duplicate

An administrator can consolidate a folder registration with its existing
project after verifying the ownership, name and exact persistent workspace.
Keep a verified backup. In the deployed application, supply a private JSON
object with the owner ID in `owner` and up to 20 disjoint `source` and
`target` pairs in `pairs`. The source is the folder registration.

1. Run `node scripts/merge-project-aliases.mjs --plan` with the JSON on
   standard input. Compare session, task and matching draft counts with the
   reviewed inventory.
2. Reuse the identical input with `--apply <fingerprint>` only if every
   pair matches. A changed plan, ambiguous workspace, unmatched draft,
   active grant or conflicting assignment stops the transaction.
3. Check the project, alias, memberships and `project.alias_merged` event.
   The archive keeps the original history. Resolve any conflicts and
   review a fresh plan before retrying.

### Resolve a registration

The resolver at `GET /api/v1/manager/projects/resolve` combines remote and
directory evidence. It filters by the supplied device ID, then picks the
longest matching directory among compatible projects. For example,
`/work/app/ui` wins over `/work/app` for a session in `/work/app/ui/src`
when both projects share a remote. A matching path must end at a directory
boundary. `/work/app` does not include `/work/app2`. Windows comparisons
ignore case and slash direction.

Tied matches and contradictory evidence return `found: false`. With no
matching evidence the resolver can fall back to an existing name key or
alias, subject to the reviewed lists. A saved remote list replaces
remote matching through the initial Git key and historical aliases.
Sharing a remote alone cannot override a reviewed directory list when
the instance and path are known. With no directory evidence a unique
active remote can still identify the project.

### Why the session-manager folders split

The plugin names shared folders `projects/<name>-<sha256(project id)[:10]>`
(the local placeholder worktrees use 16 hex characters). The hash is derived
from the OpenCode project id, not from the path, so the same id gives the same
folder on every device. Splits happen when the **id** differs:

- a transcript that recorded a remote (Codex) gets `sha1("git-remote:" +
  remote)`, while one from the same directory that did not (dsh, some Claude
  Code) gets `name:<basename>`. The plugin's resolver adopts a remote across
  sessions only within one indexing pass, so across devices and passes both
  ids persist: the same repository appears twice (for example `circtime` and
  `circtime` with different hashes).
- native OpenCode sessions keep OpenCode's own id (the root commit), which
  differs from the remote-derived id of imported sessions of the same repo;
  such a project can also collect sessions from other directories.
- the directory name can differ from the repository name
  (`marketing-roi-analysis` checked out from `MTA-strategy-optimizer`).

For reorganizing existing data the planner
(`adapters/session-import/organize-projects.mjs`) uses multiple sources of evidence,
a remote recorded for the **same directory** by another session, the remote
whose plugin id equals the session's OpenCode project id, git on the host, or
the only remote ever seen for that directory name. Each name it folds in this
way is registered as an explicit alias, and `--aliases FILE` adds or overrides
mappings by hand.

The planner and app share `adapters/session-import/project-identity.mjs`.
Both recognize internal Git hosts such as `Git/Team/Repo.git` and ignore
malformed remotes or unsupported URL schemes when matching projects. Repeated
separators inside a workspace path collapse to one, preserving the leading
`//` on network shares.

## Workspaces and "how to start dev here"

Workspaces come from the plugins (`POST /api/v1/manager/projects/:id/workspaces`), the
project editor, or the reorganization. Directories are normalized (`d:\x\` and
`D:/x` are one workspace). The session-manager's placeholder worktrees under
`~/.local/share/opencode/session-manager/projects/` and Codex's throwaway
`~/.codex/worktrees/` are never workspaces.

The project page shows each workspace with a snippet: `git clone` into the
directory when it is missing, then `cd` (PowerShell `Set-Location` on
Windows), then `opencode`, whose Session Manager lists every machine's
sessions for the project. For a project with automatic directory discovery, a remote and no OpenClaw
workspace yet it suggests `/home/node/.openclaw/workspace/git/<repo>` for the
OpenClaw container.

## Multi-machine sync

Plugins send every change with their own `updated_at` and `device_id`; the
policy (last writer wins, clamped future clocks, conflicts kept for review,
append-only message merge, AI merge requests) is specified in
[protocol.md](protocol.md#sync-conflict-policy).

## Reorganizing imported sessions (operator runbook)

Run on the host that has the session-manager data, after the new version is
deployed (the apply step needs migration 013). Nothing is deleted and no
message content changes; a rerun is a no-op.

Run both import tools from the repository checkout. They share the redaction
policy in `adapters/codex/lib/redact.mjs` and require no package installation.

```sh
cd adapters/session-import
# 1. Read-only export of PCP's session identities (no message content).
docker exec -i -w /app <app-container> node - sessions export < ../../scripts/pcp-operator.js > /private/path/pcp-sessions.json
# 2. Dry run: proposed projects, session mapping, workspaces per machine.
node organize-projects.mjs --shared <session-manager shared folder> --opencode-db <opencode.db> \
  --openclaw-git <host path of the OpenClaw workspace git folder> \
  --pcp-sessions /private/path/pcp-sessions.json --plan-out /private/path/plan.json
# 3. Back up the database (deploy/jenkins/backup_database.sh <backup dir>).
# 4. Mint a scoped token with manage_projects (shown once, written to a 600 file).
docker exec -i -w /app <app-container> node - scoped-token create --name organize-projects \
  --permission read_all --permission manage_projects --expires 24h --token-out - \
  < ../../scripts/pcp-operator.js > /private/path/organize.token
# 5. Apply through the manager API, then run the same command again: every count must be 0.
node organize-projects.mjs <same sources> --base-url http://127.0.0.1:<app port> \
  --token-file /private/path/organize.token --apply
# 6. Revoke the token: pcp-operator.js scoped-token revoke --id <stk_...>
```

The apply step ensures each project by canonical key with its remotes and
aliases, registers its workspaces and links each PCP session to its project
with a task title (the source title without the importer's
`opencode:<device>:<project> [kind]` label), using the session's own last
update time and origin device as the write clock.
