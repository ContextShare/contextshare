# Stats

## Session timeline

Open **Sessions**, select a session and choose **Session stats** at the
bottom. The panel shows the start and end time of each reported event,
elapsed time, measured active time and token counts. Drag the divider or use
its arrow keys. Filter by turn, event type or tool name. Select an operation
to reveal its message and details. The chart button on a message finds its
row in the timeline. Press Escape to close the panel.

A diamond is a timestamp. A bar is a measured interval. Elapsed time includes
idle gaps. Active time counts overlapping completed turns once. Missing data
appears as a dash. Cached input and reasoning output are already included in
their respective totals. A usage report without an explicit message link
appears as its own model request. The panel never divides that usage among
messages or infers token costs from text length.

**Components → Stats** opens profile totals and links to recent personal
sessions. Choose **View timeline** to open the selected session with the
panel expanded. **View all sessions** opens the full session picker.
Enable or disable Stats in
**Settings → Components**. To share new timing and usage reports, see the
[Codex device instructions](../releases/codex-0.4.13.md). Existing messages
without measurements can still be located using their timestamps.

## Task forest

**Planned extension to personal statistics.** The profile already reports
task and session totals. The forest should answer three questions for a
selected task: what led here, what is active, and what comes next?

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
