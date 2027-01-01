# Artifacts

Open **Artifacts** from the header or **All** on a phone, or go to `/artifacts`. Keep project files in
Git and sync them to your remote. Use **Task files** for short private text
that belongs to one task. Existing message attachments stay in their
original store. Only a file you select with **Import document** enters the
draft. Review it before saving.

## Private task files

1. Sign in with your personal account. The list and title search show only
   tasks you own with at least one visible message attachment. A subtask can
   appear even when its parent has no attachments. To create or edit private
   files without an attachment, open your task or its board drawer and choose
   **View task files**. This opens the folder in another tab. The direct link
   `/artifacts?task_id=tsk_example` works for the same owner.
2. Choose **New file**, then type your text or use **Import document** to load
   a UTF-8 document from your repository. Use a name ending
   in `.txt`, `.md`, `.html` or `.json`. Names begin with a letter or number and can
   include letters, digits, spaces, periods, underscores and hyphens.
3. Choose **Save file**. Unsaved text stays in the tab. Save before leaving
   the page. The editor saves the original UTF-8 source.
4. Reopen a saved file to edit it, or use its download button. If another tab
   has saved a newer version, **Save as new file** keeps your draft under a
   different name. **Reload saved version** discards the draft after you confirm.

Each task allows 32 private files, 64 KiB of UTF-8 text per file, 8 MiB of
cumulative writes and 1,024 changed saves including creation. Saving unchanged
text does not count. Keep credentials out of task files.

### Preview a design

Choose the eye icon beside a saved HTML or JSON file, or **Preview draft**
in the editor. Use **Source** to inspect the exact saved text. The
[interactive JSON format](approval.md#compare-sample-interfaces) provides
tabs, search, status filtering and expandable rows. Ordinary JSON opens
as text. A draft stays local until you choose **Save file**.

An HTML file can contain a page or a fragment. Use headings, tables,
lists, sections, inline CSS, `details`, `summary`, checkboxes, radio buttons,
range sliders and selects. For example, try this in a new `example.html`.

```html
<section style="padding:16px;background:#eef6ff">
  <h2>Example review</h2>
  <details><summary>Show the check</summary>Phone layout checked at 375 px.</details>
  <label><input type="checkbox"> Include skipped rules</label>
</section>
```

The preview gets only this document. It has no access to credentials, the
parent page, project data, other files or the network. The viewer drops
scripts, navigation, forms, embedded media and unknown elements. Keep CSS
self-contained. Imports, resource URLs, escapes and comments can cause
a style block to be dropped. Use up to 4,096 nodes and 64 nesting levels.
Downloads of HTML source end in `.html.txt` to avoid running code locally.

An [approval](approval.md#compare-sample-interfaces) opens a read-only
snapshot using `task_id`, `file_id`, `version`, `sha256` and `approval_id`.
The browser reads that one revision directly. A moved session or invalid
digest makes the snapshot unavailable. For an editable task file, use
**Open task folder** to edit the latest version. A saved change leaves
older previews intact.

### Approval previews

Choose **Approval previews** in Artifacts to browse questions with uploaded
HTML pages. Use the same control on a project or in a task folder to limit
the list. You can also choose **Approval folder** on a question, including
one in history. The folder is named `approval/<approval UUID>/` under the
project recorded on the waiting session. If the session has no project,
open the task and use **Projects → Edit** to select your primary project
before the first HTML upload. A single explicit project works too.
The project must be active and yours. An administrator reviewing a
question on their own task can also use a linked, unowned legacy project.
Without an eligible link the folder appears under the task.

For an existing task-only folder, open **Link to project** and check the
project name and ID. Choose **Cancel** or press Escape to leave the folder
in place. **Confirm link** associates every revision with this project.
The files, decision and session stay unchanged. **Open project** opens the
project and the breadcrumb lists its other approval folders.

When you return to a hidden tab, the folder refreshes for the account
that opened it. If a confirmation closes, review the project again.
Refreshing a folder never submits a pending link or retries a failed one.

Changing the primary project leaves earlier folders in place. Removing the
original task link hides a task-linked folder. You cannot move a linked
folder by selecting a different project.

Open a file such as `revision-2-bounded.html` to review the page or inspect
its source. The filename uses the numeric revision and option ID. The row
also shows the branch label, such as 1.1. **Open approval** returns to the
question. The [Codex plugin](../approval-adapter.md#attach-an-html-preview)
can attach another page to a new revision. Reusing an old pin leaves one
copy in the folder.

The service stores these read-only pages separately from editable task
files. They use the same isolated viewer. They never create a Git commit,
public URL or file on the project checkout. Access requires the owner’s
browser session, the original task and session binding, the original
project access and both Approval and Artifacts enabled. Moving
the session or archiving the project hides the folder. Permanently deleting
the session removes the saved pages with the question.

### Document history

Use the history button at the lower right of a file row, live preview or
editor to open **Document history**. Scroll up for newer versions and down
for older ones, or use the navigation buttons. Check the selected version’s
text, time and SHA-256 digest. **Cancel** closes history without changing
the file. In the editor, **Edit version** loads a local draft.

Choose **Apply** and then **Confirm apply** to copy the displayed version
into a new save. Earlier versions and pinned previews stay intact. Each save
counts against the task limits. Save or discard current edits first. If the
file changed in another tab, reload it and review the new version before
applying an older one.

For an existing file, the first available revision is the version recorded
at migration 056. Earlier bytes without a reliable reference cannot be
attributed to a version. The [development guide](version-history.md)
describes keeping repository and Artifact copies together.

**Task attachments** lists read-only media, including AstrBot messages,
when you own both the task and its active private session and the attachment
still belongs to a message in that session. Open the session for context or
download the verified attachment. A linked identity, shared board or admin
role alone gives no access to another account’s task files. Switching off
Artifacts prevents access through the task editor and its API.

**Settings → Artifacts → Task storage** shows whether the server can verify its dedicated writable
mount. The server stores the bytes under SHA-256 hashes of the owner, task
and content in `PCP_TASK_ASSET_DIR` (normally `/app/task-assets`). Only
signed-in administrators see the configured host mapping
`PCP_TASK_ASSET_HOST_DIR` and filesystem capacity. A missing mount blocks
editing while existing message attachments remain available.

### Browser API

All requests require the current owner’s browser session, required group
membership and enabled Artifacts settings. Writes also require the current
`X-PCP-CSRF` header and JSON. Agent and emergency tokens are rejected.
Responses are private and uncached.

`GET /api/v1/artifacts/approvals?approval_folder=all` lists up to 20 private
folders per page. Add `page=N` and either `project_id` or `task_id` to narrow
the list. Use `?approval_folder=<approval UUID>` alone for one folder and
its saved pins. Folder responses contain metadata only. Read a page with
the pinned task endpoint below, including `version=1`, `sha256` and
`approval_id`. Editing, downloading and restoring these pages through the
task file API are unavailable.

An eligible task-only folder includes `folder.pin_project` with an ID and
display name. After confirmation send `POST` to the same single-folder URL
with `{"project_id":"<shown ID>","confirm":true}`. Repeat requests for the
same link return the folder. A changed destination returns 409. An
inaccessible folder returns 404.

| Path under `/api/v1/artifacts/tasks` | Operation |
| --- | --- |
| `GET ?q=title&page=1` | List up to 20 owned tasks with visible attachments per page, usage and storage status. |
| `GET /{task_id}?attachment_page=1` | List private file metadata and up to 20 verified message attachments. |
| `POST /{task_id}` | Create a file from `{name, content}`. |
| `GET /{task_id}/{id}` | Read `{file, content}` or add `?download=1` to download it. |
| `GET /{task_id}/{id}?history=1` | List up to 20 revision records. Pass `before` from the previous page’s `next` value. |
| `GET /{task_id}/{id}?version=N` | Read one verified revision within this owner, task and file. |
| `GET /{task_id}/{id}?version=N&sha256=HEX` | Require the exact digest. Add `&approval_id=UUID` to require an authorized option reference in the current or historical question. |
| `PATCH /{task_id}/{id}` | Save `{version, content}` or restore `{version, restore_version}` against the exact current version. |
| `GET /{task_id}/attachments/{attachment_id}` | Download a read-only attachment after verifying its current binding, size and digest. |

A duplicate name or stale version returns 409. Oversized text returns 413.
The task limit returns 507 and unavailable storage returns 503. The API has
no local or server path selector, arbitrary binary upload or delete operation.

## Session attachments

Choose **Attachments**, then **All attachments** or a session folder.
Type part of a filename or session title and use **Search files**. Choose
a file to see its message number, type, size, stored path and preview where
supported. **Download** saves a copy. **Open session** takes you to the
recording. This separate view follows your existing session permissions.

The explorer shows 20 references at a time. Session folders page separately.
You can sort by newest, name or largest first. Use **Refresh files** after
receiving new media or renaming a folder. The breadcrumb follows the
selected session across folder pages. If it becomes inaccessible, the
title and preview disappear. See [session files](../session-files.md) for the
separate recording import and export workflow.

## Read the storage map

Go to **Settings → Component Settings → Artifacts** to check both mounts.
Use **Refresh storage** to repeat the checks. The explorer shows file counts
and the checksum of a selected attachment. It omits all directory mappings.
Each attachment belongs to a message in a visible session. Counts exclude
archived sessions and cover all visible attachments before filtering.

| Field | Meaning |
| --- | --- |
| Attachment references | Each link from a message counts once, including its logical file size. |
| Stored objects | Distinct SHA-256 hashes among those links. Several references can use one stored object. |
| Container directory | The application’s configured storage path. With the stack this is `/app/blobs`. |
| Container mount | An exact entry for the directory in the runtime’s Linux mount list. When unavailable the check says **Unverified**. |
| Configured host directory | For signed-in administrators, the configured bind source from `PCP_BLOB_HOST_DIR`. |
| Shared filesystem | Capacity and available bytes on the mounted filesystem for administrators. This includes other uses of the disk. |

The first two hexadecimal characters of the SHA-256 hash form the
directory. The complete hash is the stored filename. A name in the
explorer is a display name. The [listing API](../protocol-components.md#file-explorer)
has no host path input and the existing content endpoint checks session
access for every download. The attachment store is immutable. Changes to a
downloaded copy leave the shared object and its references intact.

A missing mount, an unavailable file or a mismatch between expected and
configured storage calls for an operator check before writes or deployment.
Check the live bind source against the stack’s directory settings and
the [backup and restore procedure](../deployment-docker-compose.md).
The map never lists unrelated files or database contents.
