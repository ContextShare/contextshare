# Import ChatGPT conversations

For a one-time import, sign in to ContextShare and open
**Settings → ChatGPT import → Import history**. You can manually import
visible conversations or an official ChatGPT `conversations.json` file in
chronological order.

For an exported conversation, tool activity belongs to the answer for
that prompt. If a new prompt interrupts the request, the next answer
doesn't inherit its tools. A result can supply the call ID even if the
original invocation omitted it. Repeated calls remain separate.

**Review import** prepares the message batches locally. After you
confirm, a long conversation may need an extra order check before the
first upload. ContextShare compares up to 64 message IDs at a time with
your existing private conversation. The check returns only matching
positions in the list you supplied. It creates no sessions or messages.

If Settings was left open during an update, **Review import** may report
that the importer could not load. Your input stays in the form and no
messages have been sent. Keep a copy of pasted JSON before reloading,
then select the file or paste the JSON again and repeat the review.

For ongoing sync, install the Tampermonkey script. It copies the rendered
user messages and final assistant replies from signed-in conversations
you open, including earlier messages on the page. It never reads ChatGPT
credentials, private APIs or other tabs’ content. It reads links in the
history sidebar only when you choose the history command.

Imported sessions are private by default. ContextShare administrators
can read them. The script tries to remove common credentials from titles,
project names and messages. **Redaction is best effort.** It can miss
secrets and replace ordinary text. Pause sync before opening sensitive
chats. A later visit with sync enabled can still import earlier turns.

## Connect a browser

1. On `pcp.trance-0.com`, sign in and open **Settings → ChatGPT import**.
   Choose **Install userscript**. Review the destination and permissions
   in Tampermonkey before installing the script.
2. In Settings, name this browser, choose an expiry and select **Create token**.
   Copy the import token while it is visible. It is shown once.
   If you already installed the script, the Tampermonkey menu on ChatGPT
   has **ContextShare · Open import settings** to take you there.
3. Open ChatGPT. In the Tampermonkey menu, choose **ContextShare · Configure**,
   paste only the new ContextShare token and confirm the import scope.
   Never paste ChatGPT account credentials, session cookies or API keys.
4. Open a normal signed-in conversation and wait for the reply to finish.
   Check **ContextShare · Status** and then **Sessions** in ContextShare.
   Use a fictional test message for the first check.
5. For older chats, open the sidebar and choose **ContextShare · Sync all
   sidebar history (oldest first)**. Review the count before you start.
   See [history sync](#sync-your-history-in-one-tab) for ordering and limits.

If the menu has no ContextShare commands, check that the script is
enabled for `chatgpt.com`. In Chrome, check Tampermonkey’s **Allow User
Scripts** setting. See [Tampermonkey’s permission guide](https://www.tampermonkey.net/faq.php?locale=en&q=Q209)
for your browser version. Reload ChatGPT after saving any drafts.

In version 1.1.23, **Configure** checks the saved connection again after
you confirm. If another tab paused, disconnected or replaced it while
the dialog was open, the script cancels the change and stops sync in
this tab. Check the other tab before choosing **Configure** again.

Starting in version 1.1.16, automatic sync gives the account control,
conversation panel and messages up to 15 seconds to become visible even
when only the layout changes. If they appear later, resizing the window
or choosing **Sync this chat now** prompts another check. The script
stays idle on hidden tabs.

Open **ContextShare · Status** to see the running script version and the
number of distinct messages confirmed during this visit to the open chat.
An existing message counts once, even after a retry. A pending or rejected
update still needs a new receipt.

Starting with version 1.1.21, a history run shows completed and remaining
chats. The current chat stays in the remaining count until it finishes.
The tab carries forward message totals for completed chats, separating
new messages from previously recorded ones. A rejected upload attempt
stays in the attempt count even if the retry succeeds. Network interruptions
do not prove rejection. A queue started on an older version may show chat
progress only. These counts stay in the tab.

The supplied script is restricted to `https://chatgpt.com/` and sends
imports only to `https://pcp.trance-0.com/`. A different installation
requires a reviewed script with its own matching destination, permission
and settings link. Use one browser profile per account. Pause sync before
switching accounts or opening a conversation you want to keep out of PCP.

## Sync your history in one tab

1. Open ChatGPT, show the history sidebar and save any unsent drafts.
2. In Tampermonkey, choose **ContextShare · Sync all sidebar history
   (oldest first)**. The script scrolls the sidebar for you. It checks
   that adjacent groups overlap and waits 20 seconds at the end for older
   links to load. **Status** shows the count. **Cancel history sync** stops
   the scan. To use only links already loaded, choose **Sync visible
   history (oldest first)** instead.
3. Review the count and order before confirming. With a reliable update
   time on every link the oldest update goes first. Otherwise the script
   reads from the bottom up. Pinned or grouped chats can make this order
   approximate. Only chats that the sidebar reveals are included.
4. Keep this tab visible. **ContextShare · Status** shows progress. On
   supported pages, history sync checks overlapping sections from top to
   bottom, then returns to the top before uploading. If older turns appear,
   it repeats the check. During import it uses **Show more** on long prompts
   and **Show source** on supported code and math previews in final replies. It waits
   for the complete text and confirmation of each batch.
   The script checks the beginning again and verifies that the server
   acknowledged every message ID seen during the walk. If a prompt or
   reply disappeared before its ID was readable, the script revisits
   that turn before advancing. On older layouts, it also waits for a
   readable reply and its message ID.

Leave the sidebar open and avoid scrolling it during discovery. A change
of page, account settings or visibility stops discovery. If the sidebar
has been stuck for 45 seconds, or scanning has taken 10 minutes, check
the sidebar and retry. A slow page can still reveal more links later.

The script skips duplicates, shared chats, hidden links and links with
query strings or fragments. Tampermonkey temporarily keeps the remaining
paths and progress in this tab. Each conversation has its own 30-minute
deadline. The entire queue can take longer.

Starting with version 1.1.13, the script waits for Tampermonkey to save
the remaining chats and checks the whole list before changing pages. On
arrival it clears that saved list before any upload. If the check fails
or takes 10 seconds, sync stops in this tab. Save any draft, reload the
page and check **Status** before starting history sync again.

In version 1.1.17, if the next chat fails to open, the script tells you
and stops the history run. It allows 30 seconds for a page change and
stops immediately if the browser rejects the navigation. A random ID
identifies each saved queue. Starting in version 1.1.18 the script
checks the tab again before clearing an interrupted transfer. It leaves
a replacement queue alone if it sees one. Tampermonkey saves the tab
separately, so a change after the last check can still race with that
save. Normal sync can continue once the
script verifies tab storage. If the new chat opens in a hidden tab,
you’ll see the interruption when you return. Keep the tab visible and
restart history sync. Previously confirmed messages stay in place.

With version 1.1.19, **Cancel history sync** can also stop a queue while
the next chat opens. Tampermonkey stores a random transfer ID and expiry
so the arriving page can discard that queue. It clears the record after
confirming removal and reuses expired slots. If Tampermonkey cannot save
the cancellation, cancel again in the arriving chat. Ordinary sync stays
on. Choose **Pause sync** to stop both.

Starting with 1.1.22, a queued project link must open under the same
project ID. Renaming a project is fine. If the project changes or
disappears, check the link and restart history sync. A link without a
project can still open inside one.

### Resume a paused chat

Since version 1.1.18, a busy indicator with no growth in the visible reply
for 30 seconds pauses the history run. The script tracks only the reply
length while it waits. Version 1.1.19 also recognizes a busy indicator
on the whole transcript panel. When generation finishes, choose **Retry paused
history sync** in the same tab to continue the queue. The original
deadline still applies. Ordinary page sync keeps waiting for a finished
reply and resumes automatically.

Version 1.1.12 pauses on an unreadable section after 30 seconds, an
oversized message or a rejected import. **Status** shows the chat number,
reason and local deadline. Check the page, reveal incomplete text or wait
for a busy session to become available. Choose **Retry paused history sync**
in the same tab before that deadline. The script checks the conversation
again and keeps earlier receipts. It waits for every missing message
and a fresh receipt for any rejected update before opening the next chat.
It never truncates a message or replaces a conflicting saved turn.

In version 1.1.15, an interrupted branch or metadata update needs its
own confirmation. A receipt for an earlier copy or a different branch
cannot finish that chat. If **Status** reports an unconfirmed update,
return to the original branch, wait for the same details to appear and
choose **Retry paused history sync**. The original deadline still applies.

Refreshing, changing chats, changing the connection or reaching the
deadline ends the queue. Start history sync again to continue. Repeated
message IDs are safe. If the token was rejected, configure a new import
token first. **Cancel history sync** leaves ordinary sync enabled, but a
failed chat stays stopped until you choose **Sync this chat now** or
leave that chat. In 1.1.22 switching tabs keeps that stop in effect.
Reloading or changing the connection resets it. An upload that was
already in flight may have reached ContextShare. Check **Status** and the
saved session before retrying. **Pause sync** stops both.

## What the script can import

Single chats and history batches use the same importer. Each includes the
conversation ID and a resume link without a project slug or tracking
parameters. The script includes the displayed title, project name and
stable project ID when available. It can also preserve message and
conversation timestamps, parent message IDs, the visible branch tip,
the model used for a reply, token counts, durations and recognized tool
activity such as a web search. Tool inputs and outputs are excluded.
With Stats disabled, ContextShare keeps tool names and outcomes but drops
token counts and timing measurements. Missing measurements stay empty.
The model selected for a new prompt
does not identify the model that wrote an earlier reply.

The signed-in history importer and userscript 1.1.8 omit generic titles such as
**New chat** and titles that repeat the first visible user message.
When no usable title is available, a new import uses **ChatGPT conversation**.
This keeps the opening prompt in the transcript and out of the task list.
Existing task names and folder assignments stay unchanged.

Ordinary sync leaves your scroll position and the current view alone.
If **Status** asks you to expand a prompt or a code or math preview, choose
**Show more** or **Show source** yourself, or use the history command.
The script waits for missing prompt text to appear or
for the page to lift a visible height limit on text it already loaded.
Both the script and **Import history** send the selected branch tip only
with its message. An interrupted upload cannot point to a reply still
waiting to be sent. If an export ends on a hidden or tool-only node,
the importer leaves the branch tip unset.

ChatGPT may render a temporary preview before a final
reply has its own message ID. The script waits for that ID and checks
that it belongs to the open conversation. Version 1.1.4 also recognizes
a final reply when ChatGPT repeats its ID at the start of a group of
three search IDs. The group must contain a single reply body and its
conversation must match the open chat. A rendered code block can
switch to a scrolling editor. The importer preserves its complete text
when the page provides it through the visible copy control.

In version 1.1.9, a newly confirmed history sync can choose **Show source**
once per code or math preview in a final reply. Queues started before this
update still leave code previews to you. The script looks for **Show source**,
**Enable word wrap** and **Copy code** in that order.
It waits for the source to appear on screen, even if the preview already
shows code. It never clicks **Copy code**, reads the clipboard or imports
text from an inactive panel. If the toolbar is different or has more than
one copy control, open the source yourself and retry.

Version 1.1.7 also waits when a visible code or math block is still loading
or its source is hidden. If the panel disappears while loading, the script
remembers the block count and waits for it to return before sending the
reply. This keeps the surrounding text and formula together. Ordinary sync
leaves **Show source** to you.

Version 1.1.8 also waits when a prompt is clipped, even if **Show more**
has not appeared. If a code or math panel in your prompt hides the source
or shows only part of an editor, reveal the complete text before retrying.
History sync leaves code and math controls in your prompts alone.

Version 1.1.10 preserves a prompt made entirely of images when the
page identifies a single completed gallery and its reply. Only the count
is saved, for example `[ChatGPT Web import · 2 images omitted]`. The
script waits for thumbnails to settle and for any prompt text to appear.
If a gallery is incomplete or ambiguous, sync waits. The page can still
add thumbnails after the 4.5-second check without a loading indicator.

The script skips hidden alternatives,
secondary panes, thinking summaries, shared and temporary conversations,
files, images and audio. If it cannot match the visible transcript to the
open chat, it waits. Use a ChatGPT export for history the page never loads.

## How imports are grouped

Each conversation gets one private session for this owner. Reloads and
additional tabs can send earlier turns again. The server checks message
IDs and records a turn only once. A repeat import can supply previously
missing metadata. A conflicting change stops that import
and leaves stored messages intact. Replacing a token keeps these links.

If ChatGPT displays metadata after upload, the script can send one
follow-up per message during the next minute. It checks up to 64 recent
messages while the chat stays open. It keeps only the message ID, role,
metadata field names, expiry and a fingerprint of the redacted text in
memory for this check. The role and fingerprint must still match. To
pick up information that appears later or completes a partial usage
report or tool list, choose **Sync this chat now** after the page loads.
During a history run, a retry can finish beyond the one-minute window
only for an update already attempted. The script compares a fingerprint
of that update in memory and sends only the same fields and values.

When an import fills a gap, Dashboard shows the newly found turns before
the next verified message in the same conversation. Message numbers still
identify the original recording order. For example, two earlier turns can
appear as #7 and #8 above #1 through #6. Edits and deletions are preserved.

When earlier turns appear after browser sync, the script can reference
the next visible message already confirmed by the server. For files and
pasted JSON, **Import history** can find that message many batches ahead.
Each upload still contains at most 20 messages and 20 following IDs.
A batch may split to fit the order information within 500 KiB. The
progress count reflects any extra batches.

Version 1.1.6 and the signed-in importer keep long replies intact, including
replies over 100,000 characters. Each complete request must fit in 500 KiB
of UTF-8 JSON, including escapes and metadata. If one turn cannot fit with
the information needed to keep its place, the import stops before sending
that turn. A retry keeps the same message ID.

The server rechecks each reference during upload. If no following
message can be verified, the new turns stay in recording order. Retrying
a stopped import checks the same IDs and adds only missing turns. It
leaves previously saved positions intact.

On a recognized project page, version 1.1.13 waits up to five seconds
for ChatGPT to display the project name once the messages are ready.
On first import, a matching [folder mapping](components/rules.md#group-new-tasks)
takes precedence. Other named folders get a private parent task with the
displayed name. Chats with no readable folder name go under `chat-gpt-web`.
Later imports preserve your task assignments and titles.

## Pause or remove access

Use **Pause sync** or **Resume sync** in Tampermonkey. **Sync this chat now**
rechecks all visible turns in the open conversation, including turns
already acknowledged in this tab. It can report edits that conflict with
the original import. **Disconnect** clears the local token.
Under **Settings → ChatGPT import**, choose **Revoke** and confirm to
invalidate the credential at the server. Revocation preserves previously
imported sessions. If a token expires, issue a new one and configure it
again. See the [import API](protocol-connections.md#chatgpt-browser-import).
