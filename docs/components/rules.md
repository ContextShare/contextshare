# Conditional Rules

Open **Components → Conditional Rules**. **Project library** lists your
Git projects and their imported instructions. **Task prompts** shows
the task tree and the effective prompt for the selected branch.

## Review a repository

Filter by project name or by the current or registered Git repository.
Select a project to inspect each source, commit, content digest, revision
and match reason. A project-wide preview evaluates unconditional rules.
Enter concrete repository-relative files to include matching instructions.
For example, `docs/setup.md` matches `docs/**`. An unknown file set with
conditional rules blocks a complete preview. Empty and unknown are
different. All required text must fit the resolution budget.

The library orders shared defaults, project rules, matching directory
rules, then task additions from the policy root to the selected leaf.
The combined preview appends the task briefs. Identical text appears
once even if more than one source matches. Matching a path grants no
access to a repository.

## Add or revise instructions

In the project view, save a draft for the project. In a linked task,
save a draft for that task and its descendants. Include a rationale and
optionally exact paths or directory patterns ending in `/**`. Saving a
draft keeps any published revision in effect. Review and publish to
activate, retire to withdraw, or use history to copy an older version
into a new draft. Reload after a concurrent change. The history panel
shows up to 64 recent revisions. Git mirrors are read-only.

The nearest project bindings take precedence. Adding a private Rules
link at a child can replace inherited project choices. Unlinking that
entry restores the applicable ancestor links. A repository restriction
in the effective sharing policy still applies. Private links leave board
metadata and connection permissions unchanged.

## Read a task prompt

Expand a branch and select **This task’s prompt** to inspect the parent’s
own instructions. Select a child to see the instructions it inherits. The
tree includes completed tasks and every owned task, even when a branch
contains more than 40 items. Filtering by title or task ID keeps the parent
path visible.

The adjacent **Agent prompt** panel lists the sources in order, starting
at the authorized root and ending with the selected task. **Copy prompt**
copies the full task text displayed below the list. On a phone, choosing a
task moves focus to the prompt. **Back to tasks** or Escape returns to the
selection. Use **Refresh** after editing a task or changing its sharing
policy. Returning to the browser tab also rechecks the view.

## What the agent can inherit

The panel assembles the task portion of [PCP context](../task-context.md)
in readable form before adapter-specific length limits. It uses the same
owner and ancestry model as task briefs. It does not replay a session.

- Each task contributes its title and latest owner-published goal,
  constraints and acceptance criteria. A publication supersedes the task
  description in this preview.
- Where there is no publication, the task contributes its current
  description if present. Generated summaries are labeled as reference
  material. A title without a description remains a title.
- Each source shows its publication revision or task context revision
  when one exists. Source messages, history and session metadata stay
  outside the prompt.
- Default sharing follows the current owner’s task branch. The nearest
  explicit sharing policy sets a new root. Only an eligible connection
  can receive the restricted context. The preview describes the configured
  scope. A configured connection can be inactive or revoked. A policy with
  sharing disabled or a different owner yields no prompt. Cycles, paths longer than 32 tasks and invalid
  publications also withhold the prompt.
- A repository launch binding identifies where new work can start. It
  restricts matching to the pinned Git identity. Titles and local paths
  cannot identify a project.

The actual adapter can shorten the text, add device-specific commands or
include separately authorized continuation context. Private system
instructions, local files, reader credentials and session-specific grants
are outside this task preview. Only a running agent’s authenticated grant
determines its live access.

## Task preview API

Both GET forms require a personal web session and the enabled
`contextrules` component. Administrator privileges and access to a linked
session do not confer task ownership. The responses are private and
uncached. These calls neither issue context grants nor change task,
project or connection settings.

| Request | Response |
| --- | --- |
| `/api/v1/rules/tasks` | Owned task IDs, visible parent IDs, titles and completion flags. An unavailable parent has a null ID. |
| `/api/v1/rules/tasks?task_id=…` | Selected task ID, effective scope, ordered source labels and complete task text. A restricted policy exposes only its revision and whether it has a repository binding. |
| A disabled branch or invalid hierarchy | A successful response with an empty source list, a null prompt and the corresponding scope. |
| Missing or inaccessible task | The same 404 response. |
| Unauthenticated or non-personal access | 401 or 403. |
| Server or account component disabled | 409. |

Open **Path and budget example** to run `POST /api/v1/rules/preview` with
the fixed checkout paths and byte budget. It explains matching, omissions
and required instructions without mixing the sample with your account’s
task text. See the [component catalog](index.md) and
[repository instruction roadmap](../plans/minimal-core-roadmap.md#migrating-repository-instructions).

## Import reviewed repository instructions

The operator runs `node scripts/import-rules.mjs --plan` inside the
runtime with private JSON on standard input. Inspect the counts and
fingerprint, then send the same bytes with `--apply FINGERPRINT`.
A second plan should show no new revisions. The command never opens a
checkout or runs anything from Markdown. Keep private bundles out of
source control, shell arguments and Jenkins logs.

The bundle names an `ownerTask` and an array of `repositories`. Each
project supplies a normalized `git:host/owner/repository` key in
`repository`, its full `commit`, optional `linkOwnerTask` and `rules`.
Each rule supplies `path`, `kind` (git or shared), `repository`,
`commit`, Git `blob` object ID, `digest` (SHA-256 of original UTF-8
bytes), `text` and `paths`. Shared submodules carry their own pinned
repository and commit. A changed source requires its prior `expected`
revision and digest. Source removal, uncommitted edits and branch
switches are never inferred from a missing file.

Review exact sources, exclude secrets, executable hooks, unrelated
templates and lookalike documentation before import. The recognizer is
a secondary check. An existing alias conflict, changed identity, stale
plan or changed owner blocks the transaction. For a renamed GitHub repository, verify the old and new API names
return the same numeric repository ID and current name. Only then supply
`registration` with the existing canonical `key` and string `githubId`.
The operator provides this evidence. The importer does not access GitHub.
It rejects a missing old registration or an occupied new identity.
No alias, project metadata or launch policy is rewritten. First imports
register missing canonical Git projects for that owner. Existing project metadata
and Git files stay intact. Recheck a docs path, a migration path, both
together, and an unrelated project before enabling delivery.

Agent delivery starts disabled. A single-account rollout uses the
[account selector](../protocol-components.md) in the private deployment
environment. The library shows the effective setting for the signed-in
account. Set `PCP_RULES_DELIVERY=false` and redeploy to stop future
delivery without changing any drafts, publications or task links.

When enabled, only published additions from the authorized scope enter
an agent manifest. Git mirrors remain available for comparison. A client
can use `--path docs/setup.md` on its context command to resolve a
condition. Use repository-relative names only. Shell and proxy logs can
record command arguments or request parameters. No source file is opened.
