# Stats

## Personal analytics

Choose **Components → Stats** for a private report at `/stats`. Profile
keeps account controls and basic session counts. The report covers every owned,
unarchived personal session active within the last 7, 30 or 90 days.
Each session contributes its complete measurements. Group and linked
sessions are excluded even for administrators.

**Compare sessions** pages through 10, 25 or 50 rows at a time. Sort
across the whole selection. The totals and charts cover all pages.
Choose a slice or legend entry in **Time by action** or **Token use**
to see the measured share and coverage. Two different action types can
overlap. Their shares use the sum of lane times, while the report total
uses the union of measured intervals per session.

The project line chart groups token samples by their recorded end time,
or start time when no end is available. It covers UTC calendar dates
including today. A gap means the project had no recorded value for that
measure on that date. Explicit zeroes stay visible. Missing dates and
older samples can make the chart subtotal differ from session totals.

Use **Waits only** to isolate measured delays. Compare by time, waits,
tokens, retries or failures. **Details** shows token subsets for a session.
**View timeline** opens the session with the bottom panel expanded.
Missing measurements stay **Unmeasured**. Cached input and reasoning
output are already included in reported totals.
The failure count covers recorded tool and model operations. A session
without these records has no failure count. Tool calls and API retries
need their own events. Missing retry reports leave the count unmeasured.

PCP core owns recording, authorization and persistent storage. The
`contextstats` library is stateless. It calculates a projection of the
authorized records and stores no copy. The UI keeps the current selection
in memory. Changing a component setting leaves existing records intact.
New device reports require [device opt-in](../releases/codex-0.4.14.md)
and the existing account and site settings.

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

## What a wait means

A subagent wait measures the parent's explicit wait call. A worker running
in parallel does not by itself imply waiting. Old agent records can combine
several kinds of activity. A command invocation can return while the process
continues. Command I/O may include either input or polling.

An explicit turn-to-first-token value includes any preparation before the
request. Model request wait, streaming, provider retry delays, queued and
idle states require their own timing signals. A token report alone has no
duration. Gaps and tasks with no recorded activity remain **Unmeasured**.

When both components are enabled, the signed-in owner can see closed
Approval wait intervals associated with the session. Each revision ends
when the owner replies or the request closes. Agent clarification and
acknowledgment time are excluded. Only the intervals are used. The chart
does not infer a message link or disclose question and answer content.

## Task forest

**Planned extension to Stats.** Profile shows basic session counts.
The proposed forest would help readers see what led to a task, what is
active and what comes next.

```text
       Planned branches        path conditions       review UI
                                     \               /
       Current work                   rule preview ... approval inbox
                                           |                |
       Completed roots               project identity    agent binding
                                           \                /
                                         session recording
```

This is a reading example, not the stored hierarchy. Shared roots can support
more than one plan. Identify a task once by ID and show its other relationships
as edges, not duplicate tasks or additional completed work.

## Reading and planning

- Show a forest per project or filtered workspace with one tree per top-level
  objective. Completed work forms roots, active work sits near the trunk,
  and explicitly planned tasks grow above. Distinguish blocked tasks and link
  pending decisions to [Approval](approval.md) when available. Missing status
  means unclassified, not planned. Session presence alone does not mean active.
- Keep actual parent links solid. Label direction and type for context edges:
  inherited brief, cited decision, source session or explicit dependency.
  Draw cross-tree references as dotted links on focus and expose their source
  and revision. Similarity alone is not a dependency or a grant of access.
- Focus a task to highlight upstream sources and downstream consumers. Keep
  unrelated branches collapsed; allow pan, zoom, search, filters and navigation
  to task details. Preserve the selection and viewport across refreshes.
- Plan a future branch by opening the existing create-child action with the
  intended parent selected. Confirm through core and update after success.
  A layout change never reparents, completes or reopens a task. Reopened work
  moves back to the active band without erasing its history.

## Rendering proposal

Start with a two-dimensional SVG prototype and a separate layout function.
Keep labels selectable and make keyboard navigation and a synchronized text
tree part of the first prototype. Compare Paper.js on Canvas for dense views
and consider Three.js only if a measured 3D or scale need warrants it. The
renderer is not a product decision yet. Provide reduced motion, high contrast,
touch controls and labels or shapes in addition to color.

**Acceptance:** verify empty projects, multiple trees, deep branches, shared
roots, cycles in references, reopened work and a large synthetic forest on
mobile and desktop. Hierarchy drives traversal; cross-links cannot recurse
forever. Filter nodes, edges, counts and previews server-side before layout.
Revoked or private tasks must not leak through labels, counts or dangling edges.
With Stats disabled, the normal board and task creation still work.
