# Conditional Rules

Open **Rules → Project library**, or choose
**Rules** beside a project in **Settings → Projects → Project definitions**.
On a phone, tap the project name to switch projects.

## Write a conditional rule

Open **Project library**, choose a project and select **New rule**.
For example, create a rule for changes to a shopping cart.

| Field | Example |
| --- | --- |
| Summary | Check how the cart rounds totals |
| Condition | When a task changes how the cart totals an order. |
| Action (Markdown) | Run the cart tests and include any failing examples in the report. |
| Scope of change | Cart totals and tests. Leave payment processing unchanged. |
| Path conditions | `src/cart/**` |
| Rationale | Changes to rounding can affect the order total. |

The first four fields are required. Scope describes the intended work.
Optional file patterns restrict delivery. Save a draft, review it and publish it. Agents
assess the condition for the current task, follow the action if it applies
and report what happened. The service never executes a Markdown action.

The editor, previews, search and delivery use authored rules. Migration
066 preserves historical instruction snapshots privately and creates
inactive drafts for eligible reviewed instructions. Check the condition
and action under **Drafts & preview** before publishing.

## Copy rules between projects

In **All project rules**, use the first column to select up to 50
published rules across pages. **Select rules on this page** selects the
current page. Drag a column divider to adjust its width on a wide screen.
The project total includes rules published on tasks you can access.
Choose **Copy to project**. Open **Full action** to read the selected
publication, even if someone has saved a newer draft. Projects with the
same display name include their ID. Choose a destination and **Copy drafts**.
For a task rule, confirm that publishing the copy would make it available
throughout the destination project. Review the change scope before publishing.

The confirmation shows how many drafts were created and how many
duplicates were skipped. The sidebar refreshes the destination's published
and draft totals, including changes made in another tab.
**Review drafts** opens the destination’s project drafts. Publish a draft
there to activate it. If all matches are already published and there are
no matching drafts, **Open project** takes you to the published table.
**Back to activity** returns from drafts to that table.

Copies keep the summary, condition, action, scope and file filters.
They start with a new history and no usage counts. Existing equivalent
instructions are skipped. If selected rules differ only in their summaries,
the copy keeps the first summary in the review list. If a selected
publication changes, refresh the selection and review it again.
The whole request succeeds or fails together.

## Set a PCP global rule

Open **PCP global → New global rule**. Describe when it applies, write the
instruction and give a reason. Review the draft before publishing. A global
condition belongs to your account and is offered before project conditions,
including on eligible tasks with no linked project. File checks and task
sharing still apply. The **Task prompts** view groups matching publications
under **PCP global**, **Project** and **Task**. Retiring a rule preserves
history. Open **PCP global → Activity** for usage and Markdown downloads.

## Group new tasks

Under **PCP global → Task grouping**, choose a published global rule
without path restrictions. Map labels such as `General mathematics`
and `General life` to open top-level tasks in your account. Under
**Unlabeled tasks**, choose one default parent or **Leave ungrouped**.
Choose **Save task grouping** to confirm the mappings.

| New session | How the server chooses a parent |
| --- | --- |
| Enrolled agent outside a project | Match a prefix such as `[General mathematics] Check a proof` or `General mathematics: Check a proof`. |
| Private web session | Match the selected category to a parent in that category. If no category was selected, check the title prefix. |
| ChatGPT import | Match the visible project label. A conversation outside any project is unlabeled. A project with an unreadable label stays ungrouped. |

The server ignores case and outer whitespace. Only an unlabeled session
can use the default. An explicit unknown label stays ungrouped. A new
child task and its session inherit the parent's category. Existing tasks,
manual board choices, project assignments and continuations stay in place.
Turning off delivery or replacing the selected publication pauses grouping.
A pending edit leaves the active revision in effect.

Before registration, an agent may see a short list of account labels in
its naming prompt. The agent chooses a prefix for a clear match. The
server never classifies conversation text. Grouped tasks follow normal
[history access checks](../task-context.md#grouping-new-tasks), including
authorized discovery of parent and sibling tasks.

## Verify a session

Open **Session history** on the dashboard or find a task or session in
**Session activity**. Filter by project and scope. **Current rules** checks
the current brief and revision. Expand a row to read the reported facts,
timestamps and scope. Use **No condition check** or **No application report**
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

**All project rules** lists published project and task rules in pages
of 10, 25 or 50. Choose **New task defaults** to inspect project-wide
rules. The task and session lists show current positive decisions by
default. **Show all tasks** and **Show all sessions** reveal eligible
entries without a decision. **Drafts & preview** includes linked tasks
so you can write the first rule for one.

Open the date or **No history** on a rule to see its **Access history**.
This lists decisions, reads and reports.
Use **Older** and **Newer** to move between pages. The first page
shows the most recent events.

Use **Export Markdown** for all pages in the current selection, or the
download button on one row for just that rule. Each entry includes the
summary, condition, scope of change, any file patterns, full Markdown
action and statistics.
**Triggered** counts positive task decisions across revisions. **Applied**
counts distinct task and session pairs that reported applying the rule.
The file lists each such pair once. A read alone contributes no application.

| Sort | Measure |
| --- | --- |
| Most read | Confirmations that the plugin included the rule in a prompt or returned it through a read command |
| Most triggered | Positive task decisions shared by eligible sessions |
| Most recent | Latest decision, check, confirmed read or application report |
| Most helpful votes | Explicit positive ratings for this rule |
| Most repeated text | Bytes of the same rule body after its first confirmed read in that task and session |

Open the date for the task, session, condition at the time, revision and
rating. A skip records a decision. Automatic checks and owner previews
add no reads. Previous versions of the plugin could record decisions
without confirming prompt contents. A missing vote leaves the usefulness
unknown. A rating on the whole response leaves individual rules unrated.

Open **Properties** for the full text. Use the history button to compare
versions. Use **Drafts & preview** for project prompts, unpublished rules
and path matching. A draft leaves the previous publication in effect.

## Check a new task

**New task defaults** shows the published project prompt, its condition
and the other rules a new task can inherit. **Delivery on** means the
account can offer published conditions to eligible agents. **Preview
only** leaves automatic delivery off. Each new task starts with its own
decisions. File conditions are checked against **Path preview**.

Use the same selector to inspect an open or completed task linked to this
project. You can see its decisions, inherited additions, matching files
and session exceptions. Selecting a task leaves the assignment unchanged.
Use **Task prompts** to browse the tree or link a different project.

**Manual preview** includes matching published actions even if the
decision is pending or skipped. Copying this text includes those actions.
Drafts, retired rules and actions outside the selected paths stay out of
the copy.

## Decide which rules apply

Every rule, including a project prompt, needs an **Applies when**
condition of up to 1,000 characters and a Markdown action of up to 64 KiB.
For example, use “When the task changes database migrations” and “Run the
upgrade tests and report whether existing records survive the upgrade.”

Publishing makes the condition available for review when delivery is on.
The agent compares it with the task and records **Apply** or **Skip** via
`POST /api/v1/plugin/rules`. A refreshed context grant supplies the action
only after a positive decision and any required path checks. The agent
then follows the action and reports the result. The owner can inspect all
candidate actions in the preview.

Eligible sessions on the same task share each choice. A new revision,
an edited owner brief or a changed task scope requires a fresh assessment.
Generated recaps leave the decision in place. Each child task gets its own
choices for the rules it inherits.

For an exception, open the task prompt and expand a decided rule.
Under **Temporary session exception**, choose the session, duration
and reason, then approve. The exception expires within 24 hours. Choose
**Revoke exception** to restore the task decision earlier. A session move
withdraws the exception. File restrictions always apply.

## Check file conditions

Filter the library by project name or ID. Open **Drafts & preview** to
inspect each rule, revision and match reason. **Path preview** checks
the path names you enter. It never opens or uploads those files. Hover,
focus or tap the help button beside the selector to compare the modes.

- **No changed files** includes rules without file conditions.
- **Specific files** accepts up to 256 exact paths relative to the
  project root, one per line. Enter `docs/setup.md` to match a
  `docs/**` condition. Enter the file path even when testing a wildcard
  rule.
- **Files unknown** leaves conditional rules unresolved. If a rule needs
  a file match, the combined preview and copy action stay unavailable.

Choose **Preview selection** after a change to recompute matching rules
without saving or publishing anything. All required text must fit the
resolution budget.

After previewing **Specific files**, choose **Path changes** to see the
instructions those files add compared with **No changed files**. Text
that already applies to every file stays out of this view. **Full prompt**
or **All rules** restores the full view. Copy actions include all matching
rules in either view.

The task preview orders PCP global rules, project rules, matching path
rules and task rules from the policy root to the selected task. The
combined preview appends the task briefs. Identical text appears once even
if several conditions match. A path match grants no access to files.

## Add or revise instructions

Choose **Drafts & preview → Add project prompt** for instructions shared
across a project. Use **Preview project rules with draft** to check the
prompt alongside the other matching rules. Each account can have one
prompt per project. For a separate instruction choose **New project rule**.
Select a linked task and choose **New task rule** to cover that task and
its eligible descendants. A rule can have up to 16 exact paths or directory
patterns ending in `/**`.

Saving a draft keeps the published revision in effect. Review and publish
the draft to offer its condition to agents. Retire it to withdraw the rule.
Reload after a concurrent change. **Save before switching tabs.** For
privacy, hiding the Rules tab closes the editor and clears unsaved changes.
Saved revisions remain available.

## Version history

Open **Revision history** to browse revisions, loaded ten at a time. The active
publication has its own label. Edit the latest revision or choose **Older
version → Apply → Confirm apply**. Restoring saves the earlier condition,
action, summary, change scope and path restrictions in a new draft. Review and publish it
to replace the active version. Inherited rules can be edited in their
original scope.

The history request to `GET /api/v1/rules/library` includes `project_id`,
`rule_id` and the current `task_id` for task rules. The response includes
`latest`, `revisions` and an exclusive `next` cursor for `before`. The
optional `limit` accepts 1 to 64 revisions and defaults to 64.

## Link a project

The nearest project bindings take precedence. Adding a private Rules
link at a child can replace inherited project choices. Unlinking that
entry restores the applicable ancestor links. A project restriction
in the effective sharing policy still applies. Private links leave board
metadata and connection permissions unchanged.

A direct task project assignment or private Rules link establishes the
project scope. A session label or a launch policy alone cannot do this.
Choose **Link project** to add a private link. Multiple linked projects
can contribute rules. Search and the task library apply the same access
checks. A device maintenance project requires a direct assignment on the
registered device. Its private or inherited links cannot grant access or
hide another eligible project. Delivery also requires an enabled account,
a current writer and an authorized context grant.

## Read a task prompt

Expand a branch and select **This task’s prompt** to inspect the parent’s
own instructions. Select a child to see the instructions it inherits. The
tree shows open and completed tasks with current positive decisions. It
skips hidden ancestors. Choose **Show all tasks** to see the full hierarchy
and link a task for the first time. Filter by title or task ID to narrow it.

Expand **Task sources** to see the sources in order, starting
at the authorized root and ending with the selected task. For a task with
multiple linked projects, choose one to inspect its matching instructions.

**Manual preview** separates global rules, project rules, matching path
rules, task rules and each task brief into labeled sections. Hover, focus
or tap a label to inspect the scope, active revision, matching path or task
ancestry. One label covers all conditions that contribute identical text.
**Copy prompt** preserves the original text and blank lines and omits the
labels. **Copy Rules only** leaves out the task descriptions and briefs.
Both work in **Full prompt** and **Path changes**. A blocked preview may
still show authorized task text with both copy actions unavailable.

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
- A project launch binding identifies where new work can start. It
  limits project matching to the registered identity. Neither a task title
  nor a local path establishes an assignment.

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
| `/api/v1/rules/tasks` | Owned tasks with a current positive decision, including ID, nearest visible parent ID, title and completion flag. |
| `/api/v1/rules/tasks?all=1` | All owned tasks. An unavailable parent has a null ID. |
| `/api/v1/rules/tasks?include_task_id=…` | The default list plus one eligible task for direct navigation or authoring. |
| `/api/v1/rules/tasks?project_id=…` | Tasks with a current positive decision in that project and an effective project link. Add `all=1` or `include_task_id=…` to widen the list within the same scope. An unavailable project yields an empty list. |
| `/api/v1/rules/tasks?task_id=…` | Selected task ID, effective scope, ordered source labels and complete task text. A restricted policy exposes only its revision and whether it has a project binding. |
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
the sample project paths and byte budget. It explains matching, omissions
and required instructions without mixing the sample with your account’s
task text. See the [component catalog](index.md).

## Copy API

Send `PUT /api/v1/rules/library` from the signed-in account with
`action` set to `copy`. Supply the source `projectId` and `taskId`
(`null` for the whole project), `destinationProjectId` and a `rules`
array of 1–50 distinct published `id` and `revision` pairs. Set
`acknowledgeTaskScope` to false for project rules. Use true only after
reviewing the change from task to project scope. Choose a different,
writable project as the destination.

The receipt includes `copied`, `skipped` and `destinationCounts`.
The latter contains `published` including accessible task publications
and `drafts` for project-wide drafts. Use those totals even if every
selection was a duplicate. A `publishedOnly` value of true means the
matching rules are already published and no matching draft is available.
A revision conflict returns 409 and leaves the destination unchanged.

## Read statistics and export Markdown

Use `GET /api/v1/rules/library` with the same personal session. Statistics
include only events within the current authorized scope. Moving a session
or removing a project link can change which reports are visible.

| Query | Result |
| --- | --- |
| `?activity=summary&project_id=…` | Published rules, usage counts, total rows and the next offset. Set `limit` to 10, 25 or 50 and `offset` to the starting row. |
| `?activity=history&project_id=…&rule_id=…` | Events for one rule with a `before` cursor for the next page. |
| `?activity=sessions` | Eligible sessions with current positive decisions. Add `all=1` to include the remaining eligible sessions. |
| `?activity=export&project_id=…` | One Markdown attachment with all published rules in scope, including rules on later pages. |
| `?activity=export&project_id=…&rule_id=…` | One published rule. Add `revision` to require that active version. A stale revision returns 409. |

For summaries and downloads, use `defaults=1` for project-wide rules or
`task_id=…` to select a linked task and its inherited rules. Omit both for
the whole project. The global project ID is `pcp:global`. Each exported rule
has a statistics table and, when there are application reports, a table
of task and session titles and IDs. Treat downloaded files as private.

## Configure grouping through the library

Migration 067 stores owner-specific labels, eligible parent IDs and the
selected global revision. `GET /api/v1/rules/library?grouping=1` returns
the mappings, their version, current candidate publications and available
parents. The parent must be open, top-level, owned by the account and free
of conflicting project or sharing assignments. A web session with a
category can only join a parent in that same category.

To replace the mappings, send JSON to `PUT /api/v1/rules/library` with
the personal session and its CSRF header. Supply the version from the last
read, using `null` for the first save. Replace the example identifiers with
the publication and parent returned by the library.

```json
{
  "action": "setGrouping",
  "projectId": "pcp:global",
  "taskId": null,
  "version": null,
  "rule": { "id": "11111111-1111-4111-8111-111111111111", "revision": 2 },
  "groups": [
    { "label": "General life", "parentId": "tsk_example", "isDefault": true }
  ]
}
```

Use up to 128 unique labels and at most one default. To disable grouping,
send `"rule": null` and `"groups": []` with the current version. The host
only uses these explicit mappings while the component and delivery are on.
It never interprets Markdown as configuration.

The response to `POST /api/v1/plugin/check-in` can include
`"task_grouping": {"version": 1, "labels": ["Course notes"]}` for
enabled account upload devices. The field contains only eligible label
names. Each suggestion starts with a letter or number and may contain
Unicode letters, marks, numbers, single spaces, periods, underscores and
hyphens. The limit is 64 UTF-16 code units per name and 2,048 for the
JSON list. The host omits suspected secrets. Other saved labels remain
available for direct matching.

Codex and the shared Claude Code and OpenCode hooks use these suggestions
only for new task naming. They require a fresh check-in from the current
connection with sync on and an unexpired credential. Missing or stale
settings leave the ordinary naming prompt in place. Registration always
rechecks the current mappings. A matching title never records an Apply
decision or proves the agent carried out an action.

Migration 068 keeps ChatGPT import tokens, conversation links and message
receipts private. An account owner creates or revokes an import token
through `/api/v1/chatgpt-import`. A token permits message batches at
`POST /api/v1/agent/chatgpt` only. The first import can supply a
`project_label` for grouping. If a project exists but its label is hidden,
invalid or redacted, send `"project_label_unavailable": true` instead.
This prevents default grouping while preserving sync. Omit both fields
for a conversation outside a project. The endpoint rejects batches with
both fields. Subsequent imports use the same private conversation link and cannot target an arbitrary task or session. Receipt
digests protect against changed retries and preserve local message edits
or deletions. Import access grants no Rules administration privileges.

## Migrate reviewed Markdown

Migration 066 preserves the old instruction records. It converts eligible
reviewed `AGENT.md` and `AGENTS.md` snapshots into unpublished project
drafts with an explicit condition, including file restrictions for nested
instructions. It checks the owner, project, current snapshot and content
digest. A matching existing copy keeps its edits and publication state.
For an eligible imported draft with a legacy placeholder condition the
migration adds a revision. Review converted drafts before publishing.
Historical snapshots themselves stay out of the editor, search, previews,
exports and agent delivery.

The library, search, activity and Markdown downloads use short titles for
automatically named imports. A project discovered under a full address
appears by its short name. Your own titles, action text and explicit
project names remain as written. Display changes preserve previous
decisions and the identity of each published revision.

Operators migrating additional files can use the [instruction import guide](../instruction-import.md).
