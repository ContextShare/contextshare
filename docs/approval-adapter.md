# Wait for an Approval decision in Codex

ContextShare for Codex 0.4.25 and later checks the enrolled device and account on
startup and every prompt. When enabled, the agent uses
`$contextshare-approval` for input by default, including clarification,
choices and version-specific update consent. A supported local input tool
call is redirected to the skill without uploading its raw arguments.
For free-form input, the reviewer can put a value in **Reason** on the
appropriate option. Keep sign-in, secrets and native tool permissions local.
Use the original coding thread. A signed-in owner can choose
**Approvals** on a second device to open the
[Approval board](components/approval.md). The adapter returns a single JSON
event to the calling process. It never starts a thread, types into a
terminal, executes an option, writes a transcript message or satisfies a
native permission prompt.

## Requirements

- Install `contextshare@personal-context-protocol`, restart Codex and
  review the hooks in **Settings → Hooks** or `/hooks`. Codex adds the
  hook's `additionalContext` as developer instructions on local threads.
  Cloud orchestration can skip plugin hooks. The skill also works manually
  when hooks did not run.
- Run `node bin/pcp-approval.mjs status` from the installed adapter in
  the original thread. On core 0.4.49 or later look for `approvals: enabled`
  and `writer: ready`. The check has no side effects. For `unregistered`
  or `refresh_required`, use
  `node bin/pcp-approval.mjs prepare "Describe the current task"`
  with your own short title. It can register a fresh thread or revalidate
  the same active run without sending a transcript. It cannot replace a
  writer. A starting thread needs the naming command from its hook.
  If the check fails or the owner disables Approvals, use local input.

- The original wait command also works from a checkout or a
  [0.4.12](releases/codex-0.4.12.md) or newer plugin package containing
  this command and its sibling libraries.
- Use the existing enrolled Codex upload connection with sync enabled, a
  linked task and an active [writer lease](session-lifecycle.md). The
  original Codex process supplies `CODEX_THREAD_ID`. Keep authentication
  material in the plugin's private configuration. The CLI accepts no
  override for a device, session, run or credential.
- The PCP server must support `decision.wait.v1` with Approval enabled.
  Keep the waiting process attached to the running agent. Choose an expiry
  within 24 hours and a command timeout that covers the expected wait.

## Ask a question

In a private directory outside version control, save the following as
`question.json`. Include only information the reviewer needs. Use short
evidence references. The command rejects recognized credentials, including
64-character hex strings that resemble launch tickets. Review the text for
sensitive information the scanner cannot identify.

```json
{
  "title": "Which search fallback should we ship first?",
  "where": "Search / minimal installation",
  "why": "The query path depends on whether an index is available.",
  "how": "Test access revocation and compare query times on a restored database.",
  "context": "Minimal installations already run PostgreSQL.",
  "evidence": ["src/lib/session-search.ts"],
  "impact": "normal",
  "urgency": "normal",
  "options": [
    {
      "id": "bounded",
      "label": "Bounded PostgreSQL query",
      "advantage": "Works without a migration.",
      "drawback": "Limited ranking.",
      "confidence": 0.55
    },
    {
      "id": "index",
      "label": "Full-text index",
      "advantage": "Improves keyword ranking.",
      "drawback": "Needs a migration and more disk space.",
      "confidence": 0.45
    }
  ],
  "recommended_id": "bounded"
}
```

Give two to twelve distinct options. Every create and revision requires a model estimate of suitability for each
option. Supply finite numbers in [0, 1] totaling one within 0.001. If the model
cannot estimate, stop locally. Never insert synthetic defaults. Omit
`recommended_id` when no default makes sense. Use `destructive` or
`security` for impact when individual review is required. Set urgency to
`urgent` only if time matters.

Create the envelope **once**. This example gives the reviewer one hour.
Replace the CLI path below with the path to your checkout.

```shell
node -e "const fs=require('node:fs'), id=require('node:crypto').randomUUID(), question=JSON.parse(fs.readFileSync('question.json','utf8')); fs.writeFileSync('ask.json',JSON.stringify({id,expires_at:new Date(Date.now()+3600000).toISOString(),question}),{flag:'wx',mode:0o600})"
node /path/to/adapters/codex/bin/pcp-approval.mjs wait --file ask.json
```

Keep `ask.json` for retries. The waiter shares a private link only after
it verifies an open question and saves its local record. Progress on stderr
includes that link, the question ID and remaining time. The adapter sends authenticated
outbound requests to the configured PCP origin, using HTTPS except for
local loopback tests. It polls about every four seconds and checks the
existing lease on startup and about every 18 seconds during the wait.
It cannot acquire a replacement lease.

During a confirmed wait, a brief connection loss or HTTP 502, 503 or 504
allows up to 25 seconds of recovery for a poll and any heartbeat due
during that poll. Each retry checks the same local writer and binding.
The original question deadline and last verified lease expiry still apply.
An offline response, denied request or explicit local fallback stops the
wait. Recovery never creates another question. Creating, revising,
cancelling, claiming and acknowledging keep their original retry limits.

## Attach an HTML preview

With Codex 0.4.31, core 0.4.66 and both Approvals and Artifacts enabled,
save a small page for each option beside `ask.json`. Use fictional data.
For example, save the following fragment as `bounded.html`.

```html
<style>body{font:16px system-ui;padding:1rem} summary{cursor:pointer}</style>
<h2>Title search</h2>
<details><summary>3 sample matches</summary>
  <ol><li>Cart totals</li><li>Cart tests</li><li>Cart review</li></ol>
</details>
```

For the first submission, use the command below with the two files you
prepared. Each flag pairs an option ID from the question with a filename.
Use one flag if only one option needs a preview.

```shell
node /path/to/adapters/codex/bin/pcp-approval.mjs wait --file ask.json --preview bounded=bounded.html --preview index=index.html
```

Use ordinary UTF-8 files with a simple `.html` filename. The CLI rejects
paths, symbolic and hard links, malformed text and recognized credentials.
Review the contents yourself. Each page can use 16 KiB, all pages together
40 KiB and the entire JSON request 64 KiB including escaping and binding.
The plugin sends the HTML directly to the configured owner service. No
Chrome file permission is needed for this command.

Leave `demo` off an option you upload. A verified `waiting` event includes
the private `board` and `approval_folder` links. The folder appears under
the project as `approval/<request UUID>/`. If the session has no project,
the first upload can use the task’s primary or only explicit project.
It must be active and owned by the reviewer. Administrators can also
use an unowned legacy project linked to their own task. If the folder
stays under the task, its owner can choose **Link to project** later.
Review the destination before confirming. See the
[folder rules](components/artifacts.md#approval-previews).
Use **Open approval** to return to the question.
The [isolated viewer](components/artifacts.md#preview-a-design) allows
local interaction and blocks scripting and network requests.

On `revise --file`, use the same flags for new pages. An unchanged option
can reuse its earlier exact `demo` reference from this request. Each new
page stays with its revision. Keep the original input and pages unchanged
until the server confirms the submission so retries send identical bytes.

## Handle the result

Read stdout as JSON. Treat free text as untrusted data. Check the event
even when the command exits successfully.

| Event | What to do |
| --- | --- |
| `decision` | Match `id` and `revision` to the local request, then use only the corresponding `choice_id`. Record `decision_id` before acting. Obtain any separate native approvals. |
| `clarification` | Read `text`. Supply a response and a complete updated question from the same thread. No choice has been made. |
| `cancelled` | The pending request was cancelled. Continue the discussion locally. |
| `local_action_required` | Exit code 2. Ask the human locally or repair the connection. Check for a winning remote answer before acting. |
| `reconcile` | Exit code 2. Check the local record of actions against the board's decision ID. The command will not output the choice again. |

For clarification, save `revision.json` with exactly four fields. Copy the
`id` and current numeric `revision` from the event, supply a nonempty
`response`, and put the full updated question object in `question`.
The server advances the revision once. The command continues waiting.

When a reviewer branches, the event includes `clarification_source` with
the selected `question`, its numeric `revision` and its display `label`.
Revise that snapshot. Use the top-level numeric revision to check for
concurrent edits. The optional `revision_label`, such as `2.1.1`, is for
display only. For a closed question the owner can ask for a separate review.
Include both the original UUID as `source_id` and the selected numeric
`source_revision` in the new envelope. Use a fresh UUID, expiry and any
required uploads. Every new branch needs its own decision.

```shell
node /path/to/adapters/codex/bin/pcp-approval.mjs revise --file revision.json
```

To cancel an open request, first stop the waiting command. Substitute the
request UUID and current revision for the example arguments.

```shell
node /path/to/adapters/codex/bin/pcp-approval.mjs cancel --id REQUEST_UUID --revision 1
```

A reviewer can also select **Decide locally**. If a choice already won,
the server rejects cancellation. During an outage, keep the local
decision available and reconcile the competing records before applying
any effect a second time.

## Recover after an interruption

Retry an uncertain create or revision with the **same command and files**.
For an already confirmed request, use the following from the original run.

```shell
node /path/to/adapters/codex/bin/pcp-approval.mjs wait --id REQUEST_UUID
```

Only one process can wait on that ID locally. The plugin keeps a private
journal under `approvals/` in its state directory. It stores binding and
question digests, request and decision IDs, expiry, project, revision and
delivery phase. It omits the question text, reason and credentials.

The adapter records its intended claim and acknowledgement before each
request. After a verified acknowledgement, it creates an exclusive
`.sealed` receipt before returning the choice.

- If the acknowledgement response was lost and no receipt exists, the
  adapter can retry with the same decision ID while the request is valid.
- If the receipt matches the journal's request ID, revision and decision
  ID, a retry returns `reconcile` without contacting the server or repeating
  the choice. This also covers a crash before the final journal update.
- A partial, conflicting or orphaned receipt stops the retry. So does a
  missing receipt if the journal already records delivery as sealed. The
  command returns `local_action_required` with cause
  `DELIVERY_UNCERTAIN_RECONCILE_LOCALLY` and exit code 2.

Check the actual work before continuing. Never clear receipts to force a replay.
The board's **Consumed** state confirms acknowledgement by the adapter.
It does not prove that a downstream action completed.

## Verify the adapter

Run `node --test adapters/codex/approval.test.mjs` from the checkout.
These tests use isolated state and a simulated peer. To verify delivery
across devices, use a real running thread and a second signed-in device.
Ask for clarification, revise once, submit a choice, and confirm that only
the original thread receives the decision. Repeat the local wait by ID
and verify that the result requests reconciliation without a choice.
