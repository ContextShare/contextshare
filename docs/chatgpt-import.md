# Import ChatGPT conversations

For a one-time import, sign in to ContextShare and open
**Settings → ChatGPT import → Import history**. You can manually import
visible conversations or an official ChatGPT `conversations.json` file in
chronological order.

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

The supplied script is restricted to `https://chatgpt.com/` and sends
imports only to `https://pcp.trance-0.com/`. A different installation
requires a reviewed script with its own matching destination, permission
and settings link. Use one browser profile per account. Pause sync before
switching accounts or opening a conversation you want to keep out of PCP.

## Sync several visible chats

1. Open the ChatGPT history sidebar and check which chats are displayed.
   Save any unsent drafts. The script opens each conversation in this tab.
2. Choose **ContextShare · Sync visible history (oldest first)** in
   Tampermonkey. Review the count and order before confirming. If every
   visible link has a reliable update time, the oldest update goes first.
   Otherwise the script reads the sidebar from bottom to top. Pinned or
   grouped chats can make that order approximate.
3. Keep this tab visible. **ContextShare · Status** shows progress. The
   script waits for a stable page and confirmation of every message batch
   before opening the next chat. An empty or unrecognized conversation
   can leave the queue waiting. **Cancel history sync** stops further
   navigation and leaves ordinary sync enabled. **Pause sync** stops both.

The command uses only the conversation links already rendered in the
sidebar. It skips duplicates, shared chats, hidden links and links with
query strings or fragments. Tampermonkey temporarily keeps the remaining
paths and progress in this tab. The queue expires after 30 minutes and
stops on a refresh, a manual change of conversation or a rejected import.
You can restart safely. Repeated message IDs are checked on the server.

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

ChatGPT may load only part of a long conversation. Scroll through older
messages with sync enabled to make them available. Return to the latest
reply to identify the active branch. The script skips hidden alternatives,
secondary panes, thinking summaries, shared and temporary conversations,
files, images and audio. If it cannot match the visible transcript to the
open chat, it waits. Use a ChatGPT export for history the page never loads.

## How imports are grouped

Each conversation gets one private session for this owner. Reloads and
additional tabs can send earlier turns again. The server checks message
IDs and records a turn only once. A repeat import can supply previously
missing metadata. A conflicting change stops that import
and leaves stored messages intact. Replacing a token keeps these links.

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
