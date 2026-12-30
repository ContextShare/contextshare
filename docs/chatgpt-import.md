# Import open ChatGPT conversations

Use the Tampermonkey script to copy the rendered user and assistant
messages of conversations you open into your private ContextShare account.
It also sends the conversation identifier, title and visible project label.
Earlier messages on the page can be included. The script does not read
ChatGPT credentials, private APIs, other tabs’ content or the chat list.
This is a one-way import of visible text. Files, images, audio, unrendered
history and hidden or temporary conversations are outside its scope.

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

## How imports are grouped

Each conversation gets one private session for this owner. Reloads and
additional tabs can send earlier turns again. The server checks message
IDs and records a turn only once. A conflicting change stops that import
and leaves stored messages intact. Replacing a token keeps these links.

When enabled, [task grouping](components/rules.md#group-new-tasks) checks
the visible project label on first import. A known project with an
unreadable name stays ungrouped. Grouping changes never move an existing
conversation.

## Pause or remove access

Use **Pause sync** or **Resume sync** in Tampermonkey. **Sync this chat now**
rechecks all visible turns in the open conversation, including turns
already acknowledged in this tab. It can report edits that conflict with
the original import. **Disconnect** clears the local token.
Under **Settings → ChatGPT import**, choose **Revoke** and confirm to
invalidate the credential at the server. Revocation preserves previously
imported sessions. If a token expires, issue a new one and configure it
again. See the [import API](protocol-connections.md#chatgpt-browser-import).
