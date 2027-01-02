# Import ChatGPT conversations

Use the **Sync** button in ChatGPT for ongoing sync or a guided walk through
your sidebar. For a one-time upload of an export, use
[Import history in ContextShare](#import-an-export-or-conversation-json).

**Imported conversations are private to your account and site administrators.**
Redaction can miss secrets or replace ordinary text. Close sensitive chats
before connecting. Use one browser profile per account and
[disable sync](#pause-or-remove-access) before switching accounts. Reopening
a conversation with sync enabled can import earlier turns.

## Connect a browser

1. Sign in to your personal ContextShare account and open
   [Settings → Connections](https://pcp.trance-0.com/settings#installed-plugins).
   Under **ChatGPT · Web plugin**, choose **Install userscript**. Review
   the permissions and confirm installation or update in Tampermonkey.
   The supplied script runs on `https://chatgpt.com/` and sends imports
   only to `https://pcp.trance-0.com/`.
2. Open a normal, signed-in ChatGPT conversation or a new chat. Find
   **Sync** in the header or near the upper right. Choose
   **Bind this browser** and review the scope. Approval enables automatic sync,
   including eligible chats already open in other tabs.
3. Keep the requesting chat open. In the new ContextShare tab, check the
   destination account. Within 10 minutes, enter the code from **Sync**
   in the **Pairing code** field. Match all three groups of four characters.
   Choose **Approve import** only for a request you started. Never enter
   a password, cookie, API key or import token here.
4. Return to the original ChatGPT tab and check **Sync** to finish
   connecting. Tampermonkey saves import-only access for 30 days.
   To stop an unfinished request, choose **Cancel pairing** in the chat.
5. Try a fictional prompt, wait for the final reply and scroll to the
   end. Check the confirmation in **Sync** and the private session in
   ContextShare. To visit older chats automatically, start a
   [separate history run](#sync-your-history-in-one-tab).

The in-page panel in version 1.2.0 shows the script version, status and
available actions. The same button can display **Syncing**, **Confirmed**,
**Scanning**, **Paused** or a queue position. The Tampermonkey menu handles
**Enable** or **Disable** and **Bind** or **Unbind**.

## Read the receipts

Open **Sync** to see how many distinct messages ContextShare confirmed
during this visit. Hover over a sidebar mark for the local receipt time.

| Mark | What it means |
| --- | --- |
| Green dot | ContextShare confirmed the currently visible branch in the open chat. |
| Gray ring | The browser has an earlier receipt. The current branch still needs verification. |
| Amber dot | ChatGPT reports a later update than the saved receipt. Reopen the chat to check it. |
| No mark | No receipt is available here. Check **Sync** and the saved session. |

A bound browser saves the latest receipt time for each chat.
Older connections can show marks only during the current visit. Unbind
and bind again to keep marks across visits. A receipt covers the submitted turns.
Other branches, unloaded history and missing measurements still need
separate checks. **Last used** in **Connections** records an accepted
request, even when every submitted message was already saved.

## Sync your history in one tab

1. Save unsent drafts, open the ChatGPT sidebar and leave this tab visible.
   In **Sync**, choose **Sync all sidebar history** to scan the list or
   **Sync visible history** for links already loaded. Leave the sidebar
   open and let the script scroll it.
2. Review the count and order before confirming. When every link has an
   update time, the oldest update goes first. Otherwise the script works
   from the bottom up. Pinned or grouped chats can affect that order.
   The queue skips duplicates, shared chats, hidden links and links with
   query strings or fragments. It can reach only chats the sidebar reveals.
3. Keep the tab visible while the queue opens one conversation at a time.
   On supported pages the script checks overlapping sections from the top,
   expands collapsed prompts with **Show more** and opens **Show source**
   on supported code or math previews in final replies. It rechecks missing
   turns and waits for server receipts before advancing.
4. Open the progress button to check completed and remaining chats.
   The current chat stays in the remaining count until it finishes.
   Completed chats show new and previously recorded messages separately.
   Rejected attempts remain counted after a successful retry. A network
   interruption alone does not count as a rejection.

The full scan waits 20 seconds at the bottom for older links. If it stops
after 45 seconds without progress or 10 minutes overall, check the sidebar
and scan again. Tampermonkey temporarily stores the remaining paths and
progress in this tab. Each chat has a 30-minute deadline.

### Resume a paused chat

- If a section stays incomplete or a busy reply stops growing for 30 seconds,
  wait for generation to finish and reveal any missing text. For a pending
  branch or metadata update, return to the same branch with those details
  visible. Choose **Retry paused history sync** in the same tab before the
  displayed deadline. The update needs its own receipt.
- If the deadline passes, the tab reloads, the account or conversation
  changes, or the next page fails to open within 30 seconds, restart
  history sync. Check any changed project link first. A renamed project
  can still open under the original project ID.
- If Tampermonkey cannot verify the queue within 10 seconds, select
  **Recover history queue**. Confirm clearing this tab’s interrupted
  queue, then start a new history run. Save drafts and reload if recovery
  fails.
- Choose **Cancel history sync** to stop scanning or visiting chats.
  Ordinary sync stays enabled. If cancellation could not be saved during
  navigation, cancel again in the arriving chat. An upload already in
  progress may have arrived. Confirmed messages stay saved on retry.

## What the script can import

Ordinary sync reads rendered user messages and final assistant replies
in the open chat without scrolling or expanding anything. It waits for
a stable message ID and a matching conversation. It skips shared and
temporary chats, hidden alternatives, secondary panes, reasoning, files,
images and audio. It does not read account credentials, private APIs,
the clipboard or another tab’s transcript. Each eligible tab can sync
independently.

| Detail | What to expect |
| --- | --- |
| Conversation | A clean resume link, title, project name and ID, and creation and update times when available. |
| Branch | Parent IDs and the selected branch tip when known. The tip travels only with its message, so an interrupted upload cannot select a reply still waiting to be sent. |
| Message time | An original timestamp supplied for that message. A leading clock may identify only the first prompt in a turn. Receipt time never fills a missing source time. |
| Model | The model reported for that particular reply. The current model selector cannot identify previous replies. |
| Activity | Up to 64 recognized calls per message, including search, code execution, file search and image generation. The page may supply call IDs, outcomes and timing. Tool arguments and raw results are excluded. |
| Stats | Available input, output, cached, reasoning and total token counts, plus durations. With Stats disabled, new imports omit counts, durations and tool timing while retaining original message times, models, tool names and outcomes. |

Missing fields stay empty. For up to 64 recent messages, the script can
send one follow-up within a minute if the role and redacted text still
match. This can add missing fields, more complete usage counts or updates
to identified calls. If details appear later, choose **Sync this chat**
after they load. This rechecks all visible turns, including confirmed ones.

Browser sync and file imports recognize three pairs of tool names as
equivalent. They keep the first recorded name and can add missing details.

| Reported name | Equivalent name |
| --- | --- |
| `web.search` | `web_search` |
| `image_gen` | `image_generation` |
| `code_interpreter` | `python` |

Distinct call IDs stay separate. If an ID is missing, the importer can
match a tool at the same position by name. Reusing a call ID for an
unrelated tool causes a conflict.

## Import an export or conversation JSON

For a one-time import, sign in and open
[Settings → ChatGPT import](https://pcp.trance-0.com/settings#chatgpt-import)
→ **Import history**. Choose the extracted `conversations.json` file or
paste supported conversation JSON. Check for sensitive content first.

1. Choose **Review import** to prepare batches locally. Review the counts,
   skipped chats and redactions. If the importer cannot load, keep a copy
   of any pasted JSON, reload Settings and repeat the review.
2. Choose **Confirm import** to import the oldest conversations first.
   For long conversations, ContextShare may
   check up to 64 message IDs at a time to locate earlier imports. That
   check returns matching positions without creating sessions or messages.
3. Use **Cancel** to stop. Reimport the same data to resume. Confirmed
   batches stay saved.

The archive importer follows the selected branch. If the selected node
is hidden or tool-only, it leaves the branch tip unset. Tool activity
stays with the answer to its prompt. A result can supply a missing call
ID. A new prompt clears unfinished calls from the previous request.

The signed-in form needs no import token.
**Advanced · Manual import credentials** is for separate clients that
require an import token.
The current userscript uses browser binding. See the
[import API](protocol-connections.md#chatgpt-browser-import) for custom clients.

## How imports are grouped

Each conversation maps to one private session per owner. On first import,
a matching [folder mapping](components/rules.md#group-new-tasks) takes
precedence. Otherwise a named project gets a parent task with that name.
The script allows up to five seconds for the project name to appear.
Chats without a readable project name go under `chat-gpt-web`. Generic
titles and titles repeating the opening prompt are omitted. The fallback
is **ChatGPT conversation**.

Repeated message IDs are safe across retries, new bindings and overlapping
imports. ContextShare preserves existing task names, folder assignments,
edits and deletions. It can insert recovered turns before the next verified
message in the same conversation. Message numbers still reflect recording
order. Without a verified reference, new messages stay in recording order.

A batch holds up to 20 complete messages and 20 following message IDs.
The entire UTF-8 JSON request must fit within 500 KiB, including metadata
and ordering details. A batch can split to fit. A single oversized turn
stops that import without truncating the message.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| **Sync** is missing | Check sign-in, the script version and access to `chatgpt.com`. In Chrome check Tampermonkey’s **Allow User Scripts** permission. See [Tampermonkey’s permission guide](https://www.tampermonkey.net/faq.php?locale=en&q=Q209). Save drafts before reloading. |
| Pairing failed | Check the code in the requesting tab. For an expired request or too many incorrect attempts, start again with **Bind this browser**. If approval is uncertain, open **Connections** and review existing access first. |
| Automatic sync did not start | Keep the tab visible. Allow up to 15 seconds for the account controls and conversation to appear. If they load later, choose **Sync this chat**. |
| A chat stays incomplete | Wait for the reply to finish. Expand **Show more** or **Show source** yourself, including code and math in prompts. Try **Sync this chat** or **Retry this chat**. Use an export for text the page never loads. |
| An image-only prompt is missing | Let the gallery and its reply finish loading. A recognized gallery contributes only an omission marker such as `[ChatGPT Web import · 2 images omitted]`. An ambiguous gallery can delay sync. |
| Delivery is uncertain | Keep the chat open for automatic retries. Check **Sync** and the saved session before trying again. If requesting help, share the script version, error and counts only. Keep chat text, codes and credentials private. |
| Access was rejected | For a rejected or expired binding, unbind and bind again. For a 403 response, check that your account can write to the private session. |
| Conflict (409) | Compare the displayed message with the saved one. A conflicting change cannot overwrite the original. If another writer holds the session, wait for it to release the session before retrying. |
| Request too large (413) | Check the complete message size, including metadata. Retrying the same oversized message cannot bypass the 500 KiB limit. |

## Pause or remove access

- **ContextShare · Disable** in Tampermonkey stops automatic sync and the
  history queue. Use **ContextShare · Enable** or **Enable sync** in the
  panel to resume ordinary sync.
- **ContextShare · Unbind** removes the local connection and tries to
  revoke it in ContextShare. If offline, or if Tampermonkey cannot verify
  its settings, use **Open Connections** and choose **Disconnect** →
  **Confirm disconnect** for the affected browser. Other tabs may still
  sync if local settings could not be saved.
- Disconnecting stops future imports through that credential. Existing
  private sessions remain in ContextShare.
