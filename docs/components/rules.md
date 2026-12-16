# Conditional Rules

Open **Conditional Rules** from the component menu. The page has a task
tree for your account and a separate path and budget example.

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
  does not import repository files. Project tags and similar titles
  cannot add instructions.

The actual adapter can shorten the text, add device-specific commands or
include separately authorized continuation context. Private system
instructions, local files, reader credentials and session-specific grants
are outside this task preview. Only a running agent’s authenticated grant
determines its live access.

## Read-only interface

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

The example below the tree still uses `POST /api/v1/rules/preview` with
the fixed checkout paths and byte budget. It explains matching, omissions
and required instructions without mixing the sample with your account’s
task text. See the [component catalog](index.md) and
[repository instruction roadmap](../plans/minimal-core-roadmap.md#migrating-repository-instructions).
