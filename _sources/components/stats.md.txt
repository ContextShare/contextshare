# Stats

## Context use

Open **Stats → Session analytics → Remote context** to find the sessions
with the largest responses. The table ranks sessions by the sum of their
uncompressed UTF-8 JSON response sizes during the selected days. Its bars
show each session's share across all pages. Task details in the forest use
the same ranking for that task.

**Compare sessions** opens with the largest recorded **Input tokens**
first. Sessions without input counts follow by remote response size,
total tokens and recent activity. Choose **Last active** for chronological
order. **Only measured** keeps recorded values, including zeros. Sorting by
**Remote context** turns this filter on. Choose a size to open retrieval history. In the ranking
above, opening a session name goes to the same history. In an open recording, choose
**Session stats → Context retrieval**. **Timeline** returns to the activity
chart. Expand a request to inspect individual measurements.

Use **Details** for timing, tools, retries and recording checks. Sorting
by a secondary measurement brings it into the comparison. Failures also
appear when a session on the page has one. Focus or tap an activity or
outcome to see what it means.

Drag a column divider to resize it or focus the divider and use the
arrow keys. Press Home to reset its width. On a phone, tap a measurement
to read its breakdown. Use **Previous day** and **Next day** beside the
daily chart date to move one day at a time.

Stats checks the message and session behind each measurement. When a
message has no direct key, its imported key can establish the match.
An imported key for another message or session cannot supply that evidence.

| Evidence | Meaning |
| --- | --- |
| Response size | Bytes returned by the server, including metadata and text |
| Task definition, history, rules | UTF-8 text in the response, counted separately when the server measured these fields |
| Client read | A bound client acknowledged the response through a read command |
| Prompt rendered | The plugin acknowledged adding text to the prompt |
| No text added | The plugin received the response and omitted its task definition, history and rules |
| Sent | The server recorded delivery without a client confirmation |
| Included | The plugin reported including at least part of the corresponding text in the prompt or command output |
| Useful or Not useful | An explicit rating for this response as a whole |

The received count covers responses eligible for acknowledgement. Unchanged
checks and older traffic records have no receipt. Only explicit ratings
enter the useful fraction. A client acknowledgement cannot establish that
a model relied on a passage. An unrated read stays unrated. Response ratings
do not rate the individual rules.

Use the suggestion below the list to plan a handoff. A large history can
justify saving a checkpoint with decisions and the next step. Repeated
external reads can point to a decision worth linking from the brief. PCP
shows measured savings from revision checks separately. These byte counts
cannot establish how many tokens a model used or saved.

To compare handoffs, the [proposed context benchmark](context-benchmark.md)
counts model calls and checks the result of each attempt. Its synthetic
cases are part of the [community proposal](../community.md).

**Context breakdown** contains savings, the shares from other tasks and
other sessions, and warning evidence. The two shares can overlap.

Core records measurements without message contents, queries or credentials.
Stats reads these events on demand. The default window is 30 days.
The session context report loads independently of the transcript. You can
read it while the timeline loads or if the transcript request fails.
**Refresh session stats** refreshes both.

Drift coverage counts sessions with direct history text among sessions
with recorded requests. A session with only traffic records or no records
shows **Unmeasured** for drift. A below-threshold result applies only to
the measured text. Missing records cannot establish what a session read.

**L1 savings** compares the actual response body with the full page and
Rules for the same request without revision validators. The report separates
home context responses, changes confined to Rules and unchanged checks.
A home response can contain just a task brief and session list.

An unchanged check normally returns a small JSON receipt. Clients can opt
into an empty HTTP 204 response when there is no continuation. Stats counts
that check as one measured request with **0 bytes** returned. If all checks
return zero bytes, there is no response body to divide into shares. The
Rules savings stay the same as for the JSON receipt. History savings
include the omitted receipt. Returned bytes plus both savings always
equal the full response size. Headers, compression and model token
costs fall outside this measurement.

A session can raise a warning after reading five other tasks or five other
sessions, receiving 256 KiB of external text, or receiving at least half of
32 KiB or more of text from elsewhere. Direct reads of task descriptions,
prior descriptions and user, assistant and correction messages count.
Each external text fragment counts once even if both its task and its
session differ. Title lists, search results, tool output, system messages,
empty previews and validation responses contribute only to traffic.
Older transcript measurements can include tool output and system messages.
PCP stores aggregate bytes, so those earlier counts cannot be separated.
Events without a text breakdown remain in the traffic totals. The warning
identifies a session to review. It neither blocks retrieval nor establishes
that a model lost track of the task.

**Flagged sessions** appears under a warning inside **Context breakdown** in the overview and task
details. It lists up to five sessions per page, ordered by their most
recent external read in the selected window. Each row shows the signals
that crossed a threshold, counts of other tasks and sessions that supplied
text, and the exact external byte count and share. A single task preview
can return text from several sessions. Use **Full timeline** to review
the receiving session. Links from warnings and **Compare sessions** keep
the selected 7, 30 or 90 days for the context summary. Opening the dashboard
directly defaults to 30 days. The timeline always shows the full recording.

Opening a warning from a task keeps the context summary limited to requests
made under that task, even if the session later moved. Use **Show context
for all tasks** to see the session totals for the same period. **Refresh
forest** updates the selected task’s context summary as well as the tree.

The warning window uses the time of each context request. A session can
appear here even if its last message falls outside the comparison table's
activity window. The forest lists the current count of sessions assigned
to a task. Its context report covers requests made under that task, even
by sessions that later moved, and excludes subtasks. A session report
includes all assignments unless opened from a task warning.
PCP checks current ownership on each page and hides locked, archived
and group sessions. The list identifies your receiving sessions and keeps
source names, source identifiers and message contents private.

For API readers, `GET /api/v1/stats/context-usage` returns aggregate
measurements by default. Add `warning_page=1` to request the first page
under `warning_page.items`. The optional `days`, `task_id` and
`session_id` filters also apply to that page. Use both IDs to limit a
session report to requests made under one task. PCP checks ownership of
both the task and the session. The total is `warning_sessions` and paging
starts at one.

Use `session_page=1` for sessions ordered by response bytes or
`session_id=…&retrieval_page=1` for individual reads, newest first.
Both pages hold up to five rows. Totals are `home_sessions` and `requests`,
respectively. Each option adds a `retrieval` summary for the same scope.
The `measured` count covers records with the three text counters,
`tracked` counts responses with acknowledgement handles, `received` counts
confirmed receipts, and `rendered` counts automatic prompts that included task
definition, history or rule text. A hook reporting **No text added** increments
`received` only. Manual reads also stay out of `rendered`.
The API exposes no handles, writer bindings, source keys or text.

## Task forest

Open **Stats** from the header or **All** on a phone. The forest shows all your tasks, including
completed work, above the [session report](#personal-analytics). Its scope
is independent of the session date selector. **Session analytics** jumps
directly to the charts and comparison table.

Site admins also see unowned imports from the board unless another account
owns a linked session. Imported ancestors preserve the shape of the tree.
Personal measurements and context links remain scoped to the signed-in owner.

Select **without direct sessions** above the graph to review all amber tasks,
including completed ones. The separate **Bound outside personal Stats**
list already has recordings. Use each row’s action or open the task details.

| Finding | Next step for site admins |
| --- | --- |
| Bound outside personal Stats | **Review recordings**. Open the original, verify the title and message count, then **Claim as mine** for your own unattributed import or **Restore session** for your archived recording. Leave duplicate mirrors and shared sessions alone. |
| Sessions in descendants only | **View recorded work** jumps to a recorded descendant and clears the project filter if needed. The parent can stay empty. |
| No session found | **Find a session** by title or ID. Link an unattached recording or check sync on the original device. Planning tasks may need no recording. |
| Matching session elsewhere | **Compare tasks** shows the current task and exact source match. Choose **Keep as is** for an intentional move. Otherwise confirm the move back. |

Moving a session removes it from its previous task. Claiming an import
changes session ownership only. It cannot recover missing measurements
or claim the task itself. Confirm each action separately. The forest
refreshes after a change.

Inspect the task for
the direct count and any unowned, archived or group recordings. These counts
can overlap. Members without admin access see **No personal sessions** and
no information about excluded recordings. A zero count alone cannot diagnose
plugin failure. See [session health](../session-health.md) for sync evidence.

Read from the blue baseline of root tasks. Unfinished descendants appear
above their root and completed descendants appear below in grey. The
distance from the baseline reflects depth and recorded rounds. Reopening
a task moves it above the root on **Refresh forest**. Its parent stays
the same. A finished root remains in the center with a grey check.
Archived sessions are excluded from the session count. PCP uses
`tasks.completed` as the board’s archive flag.

| Line | Meaning |
| --- | --- |
| Solid | Actual parent and child on the task board. |
| Translucent grey dashes and arrow | Available inherited publication, task description or verified prior session continuation or approved L2 bridge, from source task to recipient. |
| Grey dots | Explicitly linked sessions under two tasks. These links are undirected. |

Each generation has a separate vertical band. In the first generation,
10 recorded rounds place a point 1.1 units from the root and 90 rounds
place it 1.9 units away. The second generation starts at 3 units and the
third at 5. The display caps the extra length at 100 rounds. Details keep
the full recorded count. Ties and missing records are staggered in a
stable order to keep wide trees usable on phones.

Only root tasks display their names by default. Other tasks appear as
points with a session signal or grey checks for completed tasks.
Hover or focus a point to preview the title, level, counts and latest
signal. Tap a point to read these details on a phone. Open **Session
signals and branch lengths** for the key.

| Marker | Session signal |
| --- | --- |
| Green play | A session on this task is reporting work. |
| Blue check in a circle | The last measured turn completed. The task can still need review. |
| Amber pause | The last measured turn was interrupted. |
| Red cross | The last measured turn failed. |
| Purple clock | An open session stopped reporting and has no conclusive turn result. |
| Slate dash | Unmeasured. The latest session has no reliable signal. |

PCP counts measured rounds from this task’s eligible sessions only.
Missing counts remain unmeasured. Locked, archived and group sessions
contribute no measurements. A fresh working report takes precedence,
then the latest eligible session supplies its signal.

Click, tap or press Enter to expand one point. Selecting a new
task closes the previous card. Select the expanded card again or close
the details panel to return to the compact tree.

Choose a task to see its parent, children, source and recipient tasks,
publication revisions and visible projects. Select a related task to move
to it or **View task prompt** to open [Conditional Rules](rules.md) on
that task. Permission boundaries, missing evidence and disabled sharing
can remove context edges. The graph cannot establish what a model actually
read. A similar title or a common repository creates no connection.

- Drag the background to pan. Pinch or use Ctrl with the scroll wheel
  to zoom. **Fit forest** shows the entire selection. For a large forest
  the initial view favors recent unfinished work. On a phone it centers
  that tree’s root and shows its nearest branches at a readable scale.
  When hundreds of tasks fit at once, the overview uses rectangular
  root markers and circular points. Hover for a preview, select one to
  zoom in or use **Find a task** to find it by name.
- A wide forest has a navigator below the graph. Drag along it to move
  between trees or use the previous and next root buttons. The rectangle
  shows the current view. Home and End take you to the outermost roots.
- Choose a project to keep its tasks and their ancestors. Search by title
  or ID and choose a match to locate it. Turn off **Shared context** to
  inspect the solid hierarchy alone.
- Focus a task and press arrow keys to move between tasks. Press Enter
  to inspect and Escape to close. Shift and the arrow keys pan. Plus and
  minus zoom. Zero fits the forest. **Open Projects** takes you to the core task list.
- Returning to Stats refreshes the forest. You can also use **Refresh forest**. This view cannot reparent, complete,
  reopen or publish a task. The normal board works with Stats disabled.

PCP filters references in core and projects the permitted endpoints
through the pinned [ContextStats package](https://github.com/ContextShare/contextstats/tree/a323be2143acbbb39b2c17da41ada7bc5f7e2aaf).
It stores no separate task graph. The layout counts each task once even
when several links share a source. Hidden parents cannot bridge a private
branch. See [component APIs](../protocol-components.md#personal-stats).

## Personal analytics

Choose **Stats** for a private report at `/stats`. Profile
keeps account controls and basic session counts. The report covers every owned,
unarchived personal session active within the last 7, 30 or 90 days.
Each session contributes its complete measurements. Group and linked
sessions are excluded even for administrators.

**Compare sessions** uses the available window width. Drag the column
dividers on a wide screen or focus a divider and use the arrow keys.
On a phone, tap a metric in a session card for its breakdown. Choose
10, 25 or 50 rows per page. Sorting, totals and charts cover all pages.
Choose a slice or legend entry in **Time by action** or **Token use**
to see the measured share and coverage. Two different action types can
overlap. Their shares use the sum of lane times, while the report total
uses the union of measured intervals per session.

The project line chart groups token samples by their recorded end time,
or start time when no end is available. It covers UTC calendar dates
including today. A gap means the project had no recorded value for that
measure on that date. Explicit zeroes stay visible. Missing dates and
older samples can make the chart subtotal differ from session totals.

Use **Waits only** to isolate measured delays. In **Compare sessions**,
sort by **Input tokens** to compare recorded model input across the full
session, including cached input. **Remote context** uses response bytes
within the selected dates. The API accepts `sort=input` and `sort=context`
on `GET /api/v1/stats`. The latter sorts by `context_bytes`. Time, waits,
total tokens, retries, tools and failures are also sortable.

Project names appear when known. Point to, focus or tap a reported
activity or outcome to read what it means. Select the information icon
beside a metric to check coverage. A dash indicates missing data. Empty columns disappear, and
the phone layout hides missing counters. Recorded zeroes remain visible.
**Details** shows available token subsets, retrieval history and a link
to check sync if a receipt cannot confirm the recording.
**View timeline** opens the session with the bottom panel expanded.
Cached input and reasoning
output are subsets. PCP never adds them to the total again. Adapters
can report a subset without its parent count. **Partial token coverage**
explains missing counts per event, even if the aggregate appears balanced.
Your current page, sort and page size survive a refresh or tab switch.
The failure count covers recorded tool and model operations. A session
without these records has no failure count. Tool calls and API retries
need their own events. Missing retry reports leave the count unmeasured.

PCP core owns recording, authorization and persistent storage. The
`contextstats` library is stateless. It calculates a projection of the
authorized records and stores no copy. The UI keeps the current selection
in memory. Changing a component setting leaves existing records intact.
New device reports require [device opt-in](../releases/codex-0.4.14.md)
and the existing account and site settings.

## Efficiency

**Efficiency** uses the measurements already visible in the personal
report, across all pages. Opening the panel, comparing projects and
calculating estimates never starts a model request or collects new data.

- **Cache share** divides cached input by input across events reporting
  both counts. **Fresh input** subtracts cached input on those same events.
  **Output** includes reasoning and can cover a different set of events.
  A zero denominator leaves the share unmeasured.
- **Turn duration** and **Time to first token** show the median and 95th
  percentile of completed, timed records. Percentiles use linear
  interpolation. A turn can have no first-token report. A reported duration
  without timestamps can describe a turn but cannot fill a timeline gap.
- **Wait share** divides recorded waits by measured activity across sessions
  reporting both. Overlapping waits count once per session. Waiting alone
  cannot establish how much time a change would save. **Unmeasured time**
  is the part of each known session span outside measured activity.
- **Failures** counts failed tool and model records alongside the number
  with a completed or failed outcome. When no outcomes are known, the
  panel leaves failures unmeasured. **Compactions** counts explicit
  completion markers, including markers with just an end time. A missing
  marker cannot prove that no compaction occurred.

**Compare similar work** splits the selected activity window into equal
earlier and recent halves. Each session belongs to one half based on its
last activity and contributes its whole history of measurements. Choose a
project with similar tasks in both halves. Check the sample sizes and task
mix before interpreting changes in totals. **Sparse** flags a nonempty
sample smaller than 20 for the displayed measure. The flag encourages a
closer look at the data without claiming statistical confidence.

**What-if calculator** applies rates you enter per million uncached input,
cached input and output tokens. Use the same currency for all three. Only
events reporting input, cached input and output together qualify. A
reported zero is valid. Missing cached input excludes the event. The
calculator multiplies each rate by its distinct token count, adds the
three amounts and divides by one million. The result is an estimate for
those events across all projects. Different models or billing terms can
change actual charges. Rates stay in this tab’s memory. **Clear rates**,
refreshing the report or leaving the tab clears them.

## Session timeline

Open **Session stats** at the bottom of a session. Drag its divider or
use the divider's arrow keys. Filter by action or turn. A turn selection
fits the clock to that turn. **Longest wait** finds the largest recorded
delay in view. One line groups each action type. A bar shows a duration,
a diamond a timestamp and a number a group of nearby events.

- Select a bar for its timing source, state, operation, message and reported
  usage. **Go to message** navigates only when a valid anchor exists.
  The chart button beside a message goes back to its event.
- Drag across rows to measure a range. Several events open a list.
  Choose one and use **Back to selection** to retain the view. A single
  event opens directly. The row times count only the portion inside the
  range. The detail panel also shows the full duration.
- Scroll over the chart to zoom around the red cursor. Shift-scroll to pan.
  **Zoom to selection** and **Fit session** also work on touchscreens.
  Focus the ruler and use arrows for 1 ms steps or Page Up and Page Down
  for a second. Hold Shift to extend the selection. Escape backs out.
- Row totals count overlapping intervals once. Simultaneous actions can
  appear in different rows. Timed activity counts their union and excludes
  the containing turn. Session or turn token totals remain fixed when zooming.
  Tokens are never divided proportionally across a range.

## Inspect individual steps

Open **Event list** to page through 50 events at a time. Filter by
**Commands**, **Code runners**, **Web search**, **Token reports** or
**After tool result**. Search for a tool name, command label or public URL.
Select an entry to see its timestamps, duration, result and linked message.
Public sources open from the list or event details. A query without a
recorded URL cannot identify a page. Code runners can launch several tools.
A long-running command can finish after its wrapper returns.

Each provider report contributes its own input, output, cached and reasoning
counts when available. The cached and reasoning counts are already part of
input and output. Use **Token reports for turn** to inspect the reports
without distributing tokens across commands. An open Codex turn may still
be waiting for the snapshot associated with its latest response.

## What a wait means

A subagent wait measures the parent's explicit wait call. A worker running
in parallel does not by itself imply waiting. Old agent records can combine
several kinds of activity. A command invocation can return while the process
continues. Command I/O may include either input or polling.

**After tool result** shows elapsed time from a paired result to the next
observed response signal. A user message, compaction or unrelated event
breaks the sequence. The interval can include network and scheduling delay.
**Response time** measures an observed response interval and can include
streaming and tools. Neither establishes provider latency on its own.

An explicit turn-to-first-token value includes any preparation before the
request. Model request wait, streaming, provider retry delays, queued and
idle states require their own timing signals. A token report alone has no
duration. Gaps and tasks with no recorded activity remain **Unmeasured**.

When both components are enabled, the signed-in owner can see closed
Approval wait intervals associated with the session. Each revision ends
when the owner replies or the request closes. Agent clarification and
acknowledgment time are excluded. Only the intervals are used. The chart
does not infer a message link or disclose question and answer content.

For model behavior, context freshness and review signals, see
[Reading session health](../session-health.md).
