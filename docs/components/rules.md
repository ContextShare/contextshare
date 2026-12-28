# Conditional Rules

Open **Components → Conditional Rules → Project library**, or choose
**Rules** beside a project in **Settings → Projects → Project definitions**.
On a phone, tap the project name to switch projects.

## Find a missing instruction

Open **Project coverage** and use **Needs review** to find inaccessible
sources, unchecked projects and files that differ from the saved scan.
**No files found** means a review completed without a matching instruction.
**Device only** identifies maintenance projects. The status reflects the
last reviewed snapshot. Refreshing this page reads the saved result.

Select a project to see **Instruction files**, including nested paths,
file conditions and the pinned source. Open a file to inspect its text.
Git citations include the repository, commit, blob, line range and content
digest. A submodule keeps its own commit and the parent commit. A workspace
snapshot can have a checkout base and a digest without a published commit.

For earlier local, checkout and Copilot imports, the library verifies
the first revision’s import ID, repository path, owner and content digest
before displaying a citation. Each draft shows its own source digest.
A later edit keeps the original citation. Earlier revisions remain intact.

Under **Drafts & preview**, expand a Git reference and use **Copy to draft**
to review the exact text and scope. The server copies the source citation.
A repeat cannot overwrite a previous copy. The original Git file stays
read-only. Publish only the instructions you want agents to evaluate.

## Set a PCP global rule

Open **PCP global → New global rule**. Describe when it applies, write the
instruction and give a reason. Review the draft before publishing. A global
condition belongs to your account and is offered before project conditions,
including on eligible tasks with no linked project. File checks and task
sharing still apply. **Task prompts** groups matching publications under
**PCP global**, **Project** and **Task**. Retiring a rule preserves history.

## Verify a session

Open **Session history** on the dashboard or find a task or session in
**Session activity**. Filter by project and scope. **Current rules** checks
the current brief and revision. Expand a row to read the reported facts,
timestamps and source. Use **No condition check** or **No application report**
to find gaps. **Timeline** keeps earlier revisions visible while you retain
access to that task, session and rule scope.

| Evidence | What it establishes |
| --- | --- |
| Offered or no matching path | The server considered the condition or excluded its file scope. |
| Selected, skipped or inherited | The task has a decision. Another session can inherit that decision. |
| Checked here | This session's writer supplied an observation for the condition. |
| In prompt or read | The plugin acknowledged the selected instruction. |
| Reported applied or unused | The writer described the outcome for a received instruction. |

A report is the agent's account of its work. Compare it with the session's
tools, tests or changed files when independent verification matters. A vote,
a preview or a missing report cannot establish execution. Older sessions
keep their recorded decisions and receipts without inferred outcomes.

## Check rule use

**All project rules** lists published project and task instructions. Each
row shows one sentence, the condition, any file patterns and the latest
recorded action. Select **New task defaults** to see what a new task can
inherit. Pick a linked task for its own decisions and exceptions.

| Sort | Measure |
| --- | --- |
| Most read | Confirmations that the plugin included the rule in a prompt or returned it through a read command |
| Most selected | Positive task decisions shared by eligible sessions |
| Most recent | Latest decision, check, confirmed read or application report |
| Most helpful votes | Explicit positive ratings for this rule |
| Most repeated text | Bytes of the same rule body after its first confirmed read in that task and session |

Open the date for the task, session, condition at the time, revision and
rating. A skip records a decision. Automatic checks and owner previews
add no reads. Previous versions of the plugin could record decisions
without confirming prompt contents. A missing vote leaves the usefulness
unknown. A rating on the whole response leaves individual rules unrated.

Open **Properties** for the full text and revision history. Use **Drafts &
preview** for project prompts, source details, unpublished rules and path
matching. A draft leaves the previous publication in effect.

## Check a new task

**New task defaults** shows the published project prompt, its condition
and the other rules a new task can inherit. **Delivery on** means the
account can offer published conditions to eligible agents. **Preview
only** leaves automatic delivery off. Each new task starts with its own
decisions. File conditions are checked against **Path preview**.

Use the same selector to inspect an open or completed task linked to this
project. You can see its decisions, inherited additions, matching files
and session exceptions. Selecting a task leaves the assignment unchanged.
Use **Task prompts** to browse the full tree or link a different project.

**Manual preview** includes Git references and matching instructions
before decisions. Copying this text can include skipped rules. Drafts,
retired rules and paths that did not match stay out of the copy.

## Decide which rules apply

Every project prompt and task rule needs an **Applies when** condition.
For example, use “When the task changes database migrations.” The agent
compares this condition with the task and records **Apply** or **Skip**.
Publishing makes the condition available for review. The agent receives
the instruction body only after an apply decision and any file checks.
The owner can inspect all candidate instructions in the preview.

Eligible sessions on the same task share each choice. A new revision,
an edited owner brief or a changed task scope requires a fresh assessment.
Generated recaps leave the decision in place. Each child task gets its own
choices for the rules it inherits.

For an exception, open the task prompt and expand a decided rule.
Under **Temporary session exception**, choose the session, duration
and reason, then approve. The exception expires within 24 hours. Choose
**Revoke exception** to restore the task decision earlier. A session move
withdraws the exception. File restrictions always apply.

## Review a repository

Filter by project name or by the current or registered Git repository.
Select a project and open **Drafts & preview** to inspect each source, commit, content digest, revision
and match reason. **Path preview** checks the path names you enter. It
never opens or uploads those files. Hover, focus or tap the help button
beside the selector to compare the three modes.

- **No changed files** includes rules without file conditions.
- **Specific files** accepts up to 256 exact paths relative to the
  repository root, one per line. Enter `docs/setup.md` to match a
  `docs/**` condition. Enter the file path even when testing a wildcard
  rule.
- **Files unknown** leaves conditional rules unresolved. If a rule needs
  a file match, the combined preview and copy action stay unavailable.

Choose **Preview selection** after a change to recompute matching rules
without saving or publishing anything. All required text must fit the
resolution budget.

After previewing **Specific files**, choose **Path diff** to see only
instructions those paths add compared with **No changed files**. Text
that has no path restriction stays out of the diff, even if a
matching path rule repeats it. The comparison uses the same resolution
and never fetches a Git diff. Hover or focus either view button for a
description. **Full prompt** (or **All rules** in the project library)
restores the full view. Copy actions include all matching Rules in either view.

The task preview orders PCP global rules, shared defaults, project rules, matching directory
rules, then task additions from the policy root to the selected leaf.
The combined preview appends the task briefs. Identical text appears
once even if more than one source matches. Matching a path grants no
access to a repository.

## Add or revise instructions

In the project view, save a draft for the project. In a linked task,
save a draft for that task and its descendants. Include a condition, rationale and
optionally exact paths or directory patterns ending in `/**`. Saving a
draft keeps any published revision in effect. Review and publish to
offer the condition to agents, retire to withdraw, or use history to copy an older version
into a new draft. Reload after a concurrent change. **History** shows ten
revisions per page with a separate label for the active publication.
Edit the current version or restore an older one as a draft. Review the
title, Markdown, applicability and path conditions and supply a new rationale. Git mirrors
and inherited rows remain read-only.

The history request to `GET /api/v1/rules/library` includes `project_id`,
`rule_id` and the current `task_id` for task rules. The response includes
`latest`, `revisions` and an exclusive `next` cursor for `before`. The
optional `limit` accepts 1 to 64 revisions and defaults to 64. Older
revisions remain accessible through paging.

Draft rows show the first 12 characters of the content’s SHA-256 digest.
Use this to distinguish alternate versions with the same title. Expand a
row for the full digest and text. **Edit draft** shows the revision you
started from and its rationale. For an imported draft, the first
revision’s rationale records the source path and base commit. Enter a
new rationale for your edits.

**Save before switching tabs.** For privacy, hiding the Rules tab closes
the editor and clears unsaved changes. Saved revisions remain available.

The nearest project bindings take precedence. Adding a private Rules
link at a child can replace inherited project choices. Unlinking that
entry restores the applicable ancestor links. A repository restriction
in the effective sharing policy still applies. Private links leave board
metadata and connection permissions unchanged.

A direct task project assignment or private Rules link establishes the
project scope. A session label or a launch policy alone cannot do this.
Choose **Link project** to add a private link. Multiple linked projects
can contribute rules. A device maintenance project always requires a
direct assignment to this task on the registered device. Private links and
ancestor assignments cannot extend that scope. Delivery also requires an
enabled account, a current writer and an authorized context grant.

## Read a task prompt

Expand a branch and select **This task’s prompt** to inspect the parent’s
own instructions. Select a child to see the instructions it inherits. The
tree includes completed tasks and every owned task, even when a branch
contains more than 40 items. Filtering by title or task ID keeps the parent
path visible.

Expand **Task sources** to see the sources in order, starting
at the authorized root and ending with the selected task. For a task with
multiple linked projects, choose one to inspect its matching instructions.

**Manual preview** separates shared and repository Git instructions,
project additions, matching path rules, task additions and each task brief
into labeled, color-coded sections. Hover, focus or tap a section label to
see where it came from. Depending on the source, details include the
registered repository, current name, source file and commit, active
revision, matched path or task ancestry. When several sources contribute
identical rules, one label opens all their details. **Copy prompt** keeps
the original text and blank lines exactly, omitting the visual labels and
tooltips. **Copy Rules only** keeps the matching instructions in the same
order and leaves out the task descriptions and briefs. It works in the full
view and in Path diff. A blocked preview may still show authorized task
text separately, with both copy actions unavailable.

The full preview is for manual review. Automatic history starts with L1
for the current task. Choose **How agents load context** to check what L2
and L3 can list or when to use a known task ID. History reads do not add
another task's Rules. See [task history](../task-context.md).

On a phone, choosing a task moves focus to the prompt. Tap a label again
or press Escape to dismiss source details. **Tasks** or Escape
returns to the tree. Use **Refresh** after editing a task or changing its
sharing policy. Returning to the browser tab also rechecks the view.

When you preview paths, refresh the library or edit a rule from a task,
PCP rechecks the task text and sharing policy. If an inherited title,
parent, brief or effective policy changed, PCP hides the outdated prompt
and its copy button. Choose **Reload task and prompt** to see the current
branch. Review the new instructions before submitting a change again.
PCP never repeats a write automatically.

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

All GET forms require a personal web session and the enabled
`contextrules` component. Administrator privileges and access to a linked
session do not confer task ownership. The responses are private and
uncached. These calls neither issue context grants nor change task,
project or connection settings.

| Request | Response |
| --- | --- |
| `/api/v1/rules/tasks` | Owned task IDs, visible parent IDs, titles and completion flags. An unavailable parent has a null ID. |
| `/api/v1/rules/tasks?project_id=…` | The project ID and owned tasks with a direct or inherited link in scope. Each row includes only the ID, title and completion flag. An unavailable project yields an empty list. |
| `/api/v1/rules/tasks?task_id=…` | Selected task ID, effective scope, ordered source labels and complete task text. A restricted policy exposes only its revision and whether it has a repository binding. |
| A disabled branch or invalid hierarchy | A successful response with an empty source list, a null prompt and the corresponding scope. |
| Missing or inaccessible task | The same 404 response. |
| Unauthenticated or non-personal access | 401 or 403. |
| Server or account component disabled | 409. |

Each task source can include `length`, the UTF-16 code unit count of that
brief including its heading and excluding the blank lines between blocks.
The view uses these lengths to preserve headings inside literal Markdown.
If they are unavailable, it shows the complete task text as one section.

A readable task prompt includes an opaque `X-PCP-Task-Snapshot` response
header. Clients combining task text with project rules should send that
value on each related `/api/v1/rules/library` request and require the
same value on success. PCP rechecks the authorized prompt in the same
transaction as the library read or change. A stale value returns 409
`TASK_PROMPT_CHANGED` without applying the change. A task that becomes
inaccessible still returns 404. The header grants no permissions. Leave
it out of project-only requests, URLs, logs and persistent storage.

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

For an existing project, set `complete: true` only after inspecting the
entire default branch and pinned submodules. Include an empty `rules` array
for a verified empty repository. A nested submodule source has its project
`path`, relative `sourcePath` and a directory restriction like
`external/tools/**`. A deliberately shared root guide may apply project-wide.
The importer checks the blob and digest against the original bytes.
An unchanged file can keep an earlier pin as the checked branch head advances.

Use the top-level `scans` array to report inaccessible registrations with
`projectId`, canonical `repository`, `status: "unavailable"` and `files: []`.
For a reviewed name-based workspace use `status: "workspace"`, its registered
`workspaces` IDs and a list of `workspaceId`, `path` and `digest` entries.
Stage the cited workspace drafts first. Check that the follow-up plan has
zero `scansChanged` as well as zero `revisionsToAdd`.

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

When enabled, published additions from the authorized scope supply
conditions for task decisions. Git mirrors remain available for comparison. A client
can use `--path docs/setup.md` on its context command to resolve a
condition. Use repository-relative names only. Shell and proxy logs can
record command arguments or request parameters. No source file is opened.

## Stage reviewed files as inactive drafts

Use this operator command for reviewed local or checkout instructions
that should remain private drafts. Verify a current database backup
first. Run inside the PCP runtime with delivery disabled
(`PCP_RULES_DELIVERY=false`). Supply a private UTF-8 JSON bundle on
standard input to `node scripts/import-rule-drafts.mjs --plan`. The
command returns a fingerprint, repository and draft counts, proposed
revision count, unchanged count and whether the plan was applied.
Keep source files, the bundle and database credentials out of logs,
command arguments and version control.

The bundle contains `ownerTask` and a `drafts` array. The task identifies
the owner. Each draft has the following fields.

| Field | Required value |
| --- | --- |
| `repository` | Exact registered canonical Git key. The owner must already have a Git or shared mirror in that project. |
| `origin`, `path` | `local` or `checkout` for a root or nested `AGENTS.md`. Use `copilot` for `.github/copilot-instructions.md` or `.github/instructions/copilot.instructions.md`. Use repository-relative paths up to 400 characters. |
| `commit` | Full lowercase 40-digit hexadecimal Git commit. For a local edit this identifies only the base checkout. |
| `text`, `digest` | Original UTF-8 text up to 64 KiB and its lowercase SHA-256 hex digest. Preserve line endings and any byte order mark. |
| `condition` | Required prose describing applicability in 1 to 1,000 characters. |
| `paths` | Up to 16 exact paths or directory conditions such as `docs/**`. An empty array adds no file restriction. |

For a registered checkout or a project without a Git remote, supply
`origin: "workspace"`, the exact project key and its matching `workspaceId`.
This form checks the registration instead of requiring an existing Git
mirror. Omit `commit` when the file has no Git base. A moved registration
invalidates the reviewed plan. No local directory is added to its citation.

Review the exact files and repository identity independently. The
command validates supplied bytes and metadata without reading Git or
opening the checkout. Each bundle can contain up to 512 drafts and
16 MiB of JSON. A batch that would exceed the 256-rule limit on any
branch is rejected.

Review the counts and send the same bundle to
`node scripts/import-rule-drafts.mjs --apply FINGERPRINT`. A changed rule
revision invalidates the plan. Review changes before planning again.
An error rolls back the whole batch. Verify that a fresh plan reports
`revisionsToAdd` of zero, then inspect each draft in **Project library**.

Each source path and content digest creates an independent project
draft. A repeat checks the original revision and keeps subsequent
edits, publications and retirements intact. A changed digest creates
a separate draft. The same bytes at the same path with different
provenance or conditions stop the import for review. The importer
leaves project registrations, task links, mirrors and effective prompts
unchanged. Publication remains a separate owner decision.
