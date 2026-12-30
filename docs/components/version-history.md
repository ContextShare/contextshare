# Version history and developer documents

Use history to inspect the state that was saved, make an edited copy or
restore an earlier version. Each accepted change adds a revision. Existing
records stay available.

Use the history icon at the lower right of a task, description, document
or rule. The viewer opens over a half-opacity backdrop that follows your
theme. Start with the newest version. Scroll down for older versions or
up for newer ones. Use the arrows or jump to a mark on the timeline.
Hover over a mark or focus it to see its date and time at the lower
left of the overlay, even while the preview loads. With the viewer or
timeline focused, use the Up and Down arrows or Page Up and Page Down
to change versions. More versions load at the end of each page.

Choose **Cancel** at the top right to leave without changes. To reuse an
older version, choose **Apply** at the lower left, then **Confirm apply**.
This copies the selected content to a new version. For a rule, it saves
a draft and records the source revision in its rationale. Review and
publish the draft separately to change the active instructions.

| Where | What a restore changes | What stays in place |
| --- | --- | --- |
| Artifacts → task file → Document history | The file's text, after confirmation | Name, ownership, earlier versions and message attachments |
| Conditional Rules → History | The selected title, condition, action and path restrictions in a new draft | Published instructions until separately published |
| Task → Task version history | Title, description, priority, expected turns, due date and completion as reviewed | Ownership, access, project, parent, links and sessions |
| Task → Task description history | Just the description | All other task fields |
| Task → Task brief history | The published goal, constraints, acceptance criteria and available sources | Earlier publications and the task description |

Approvals use a **Revision** selector above the question. Each revision
shows its option cards, examples, comments and clarification requests.
Branching from revision 2 starts 2.1. Continuing that branch gives 2.2.
Branching again from 2.1 starts 2.1.1. A branch requires a new decision.
See [Approvals](approval.md) for the revision and preview controls.

## Save a development document in both locations

1. Keep the reviewed source in the service repository. For a project using
   Trance-0/AGENTS.md, apply the [root migration rule](../rules/root.md#keep-development-documents-in-the-repository-and-artifacts)
   when generating or migrating development documentation. Remove secrets,
   private logs, credentials and unrelated conversation material.
2. Choose **View task files** on the task or its board drawer. The folder
   opens in another tab. You can also use `/artifacts?task_id=TASK_ID`.
   Private documents do not add empty folders to the attachment listing.
3. Choose a stable filename from the repository and relative path, for
   example `contextshare.docs.components.version-history.md`. Check for an
   existing copy before choosing **New file**. If the saved digest matches
   the source, skip the write.
4. In the editor, **Import document** loads a selected UTF-8 Markdown,
   text or JSON file into a local draft. Review it and choose **Save file**.
   For an existing copy, compare any scratchpad notes with the source
   first. Keep independent work or merge it with the owner’s agreement.
5. Reopen **Document history** and compare the current SHA-256 digest with
   the source bytes. Record the source repository, path, revision or digest
   and verification on the task board. Keep both copies. Recheck before
   relying on a previous note in a future session.

An enrolled recording token cannot open private files. Agents must use
authorized owner access. If unavailable, record the pending copy and
continue other work. A document is reference material. Only published
Rules control instruction delivery.

## Implementation and recovery

Core, Artifacts and Conditional Rules pin ContextShare CDK in `lib/`.
`HistoryPopup` in `lib/ui/history.tsx` combines a history button with a
modal viewer. For separate placement, use `HistoryButton` and
`HistoryDialog`. The viewer loads one page at a time, opens previews on
demand and cancels reads when it closes. Supply a stable resource key,
an authenticated reader and explicit action handlers.
`pageHistory` in `lib/ui/revisions.ts` is available for local immutable
lists. The three services use their own server cursors.

The service rechecks scope and the reviewed version when saving. If a
newer version appears, review the latest content before applying your
change. A lost response is a reason to reread the head before retrying.

Migration 056 records the current private file version and all later saves.
Older unlinked objects cannot be reliably matched to revisions. Retain
the matching database and file archive together during recovery.
