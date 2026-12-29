# Approval: remote decisions for waiting agents

**In-process pilot in core 0.4.31.** See the [service structure](service-structure.md)
and [API contract](../protocol-connections.md#approval-decisions).
An agent already running locally can ask a developer to resolve a blocker
from PCP on another device. A decision answers that question only. It does
not start jobs, grant shell access or bypass a local permission prompt.

For a new blocker the server queues one [core notification](service-structure.md#core-notifications)
for each subscribed destination. The web bell, verified email and Bark
devices use separate event choices. The link requires sign-in. A delivery
failure leaves the question open in the inbox. Neither
email replies nor external chat messages authorize a choice.

## Compare sample interfaces

Open a question marked **UI demos**. The option thumbnails show the
first page of each saved design. Choose **Preview demo** to enlarge one
or **Open in Artifacts** to open a separate read-only page with a source
toggle and the full digest. Switch views, filter the sample rows or open
a row to see more detail. Close the preview to return to the same choice.
Only submitting the decision sends an answer. Earlier revisions keep their
own previews. A batch review shows the recommended design inline.

For a new question, save a synthetic JSON example or an
[isolated HTML page](artifacts.md#preview-a-design) in the writer’s own task. Include an optional `demo` object on each option
with its `asset_id` (UUID), `version` (1–1024) and `sha256` (lowercase hex).
Use the exact saved revision. The Artifacts web session must still be able
to read it when the reviewer opens the preview. No file contents enter the
approval record. Older clients can continue sending ordinary options.

Three fictional samples show a [coverage table](../examples/rules-coverage.json),
[session timeline](../examples/rules-activity.json) and [scope board](../examples/rules-scopes.json).
Use the `contextshare.ui-demo.v1` format with `sample: true`, a title and
one to six views. Each view has a unique label, a layout (`table`, `timeline`
or `board`), three column labels and up to 60 rows. Each row provides a title,
subtitle, group, status, tone and one to eight label/value details. Tone
can be `neutral`, `info`, `success` or `attention`. Keep each file within
64 KiB. Supply fictional values only. The viewer has no script, external
resource, form submission or account data bindings.

## What the developer sees

Example: **Where should the new search fallback run?**

- **Where:** ContextShare / Search fallback / local coding session, device,
  agent, working branch and `src/lib/session-search.ts`, with links to the
  relevant task and messages subject to access checks.
- **Why blocked:** a minimal install must search existing sessions without an
  index service. The agent cannot finish the query path until scope is chosen.
- **How:** implement the chosen query, test revoked access and measure response
  time against a restored database. Show what changes and how to reverse it.

| Choice | Advantage | Drawback | Agent estimate |
| --- | --- | --- | --- |
| A. Bounded PostgreSQL query (recommended) | Works with existing storage and no extra service | Limited ranking and recall | 55% |
| B. PostgreSQL full-text index | Better keyword ranking | Additional migration, disk use and maintenance | 45% |

Actions: **Submit choice**, **Ask for clarification**, **Decide locally**.
Clarification sends a follow-up to the same agent, not a decision. Keep the
discussion on the question, display its response, and require a new revision
if the options, evidence, scope or recommendation change. Show offline,
waiting for agent, answered, consumed and expired states distinctly.

## Inbox and entropy

Sort the least certain questions first. Require a model-provided
estimated probability of suitability per mutually exclusive option, not just
the recommended option. Validate finite values in [0, 1] summing to one
within 0.001. Reject missing or invalid distributions before upload
and again at the API for every create and revision. For `n >= 2` use normalized Shannon entropy:

```text
uncertainty = -sum(p * log2(p) for p > 0) / log2(n)
```

For two choices, 50/50 scores 1.00, 55/45 about 0.99 and 95/5 about 0.29.
Normalization makes equally divided questions comparable across option counts.
Break ties by oldest request, then stable ID. Show legacy missing or invalid estimates
last as **Unmeasured**. Never invent confidence. The agent's estimate
is not a measured probability of success. Show impact and urgency separately.

**Approve all recommended** previews each eligible question and the
agent's recommendation in the current filtered inbox, including the count,
scope and exclusions. Confirm once against that exact list of IDs and revisions.
Exclude newly arrived, changed, expired, already handled, clarification-pending,
unrecommended and individually restricted items. Require individual review for
destructive or security-sensitive decisions. Recheck authorization per item,
report successes and skips separately, and never enable future auto-approval.

## Delivery and verification

1. The adapter declares whether it can wait, clarify and consume replies. Bind
   each request ID and revision to the owner, project, task, session, native
   thread, device, agent, run and expiry. Include a redacted summary, evidence
   references, options, recommendation, trade-offs and expected next action.
2. Authenticate the human in PCP. Check scope and revision on each action.
   Atomically accept the first valid local or remote answer. A concurrent
   response shows the winning answer; never replace it silently.
3. The original adapter fetches the answer over an authenticated outbound
   connection, checks the question is still active, consumes the decision ID
   idempotently and acknowledges it. Retries reuse the ID. If consumption is
   uncertain after a crash, reconcile locally before repeating any side effect.
4. Expire or cancel on loss of authority, rebinding, changed run or timeout.
   A notification is not proof of receipt. Without an adapter-supported wait
   mechanism, show **Local action required**. Never type into an arbitrary
   terminal or write a user message into another session.
5. Keep question versions, actor, choice, reason, timestamps and acknowledgement
   for the development log. A decision may seed a draft rule; publication is a
   separate review. Do not put sensitive context in notifications.

**Acceptance:** test an actual suspended local agent and a second-device UI.
Ask for clarification, revise the options, answer, then observe exactly one
continuation on the original thread. Test stale tabs, two reviewers, wrong
device, replay, disconnection, revocation, missing scores, partial bulk success
and a client without remote support. Local decisions remain available on outage.

## Open the pilot

[Start a wait in Codex](../approval-adapter.md) from the existing thread.
Sign in with Casdoor and open **Components → Approvals** on desktop or phone. Use `/approvals?id=<UUID>`
for a direct link. **Inbox** groups current questions and delivery status.
Saving an answer immediately selects the next open question. The header
history icon opens decisions ordered by the time the owner answered.
Other closed requests use their last update. Search the full history through
the shared search field and select Approvals. A delivery acknowledgment
does not reorder the decision. A locally required action closes the remote choice.

Choose **Latest message** on a question, in a batch review or in History
to see the newest recorded message from that session in another tab. The
page shows the author role, position and recording time. **Refresh** checks
for newer messages, **Open session** opens the conversation, and **Back to
question** returns to the decision. A device may still have unsynced turns.
If the session has no messages yet, the page says so. Links stop working
when you lose access.

Review the question, evidence, impact and estimates. No choice is selected
until you pick it. To accept the agent's choices together, check the filtered
scope and eligible count above the inbox. **Approve all recommended** opens
a preview, even for a single recommendation or from a phone's question view.
The scope covers the filtered inbox, including questions beyond the one in
view. Inspect the recommendations and exclusions, then confirm the listed
choices or cancel without sending any decisions.

Only open questions with a valid recommendation and normal impact qualify.
Review destructive or security-sensitive choices individually. Choose your
own option when there is no recommendation. Offline agents, pending
clarifications and questions already answered are excluded. A preview can
include up to 100 eligible questions. Narrow the filters if more qualify.
Changes, new arrivals and expired questions never receive a decision from
an earlier preview. Each skipped item has a reason. If the preview expires,
start a new review. No action grants approval for future questions.
The preview opens at the summary. When titles repeat, use the question
IDs in the preview and results to distinguish them.
If access is withdrawn, refresh the inbox before reviewing again. The
results retain the counts and hide the withdrawn question's title and ID.
Restoring an archived session does not reactivate its pending questions.
