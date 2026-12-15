# Approval: remote decisions for waiting agents

**In-process pilot in core 0.4.31.** See the [service structure](service-structure.md)
and [API contract](../protocol-connections.md#approval-decisions).
An agent already running locally can ask a developer to resolve a blocker
from PCP on another device. A decision answers that question only. It does
not start jobs, grant shell access or bypass a local permission prompt.

For a new blocker the server queues one [core notification](service-structure.md#core-notifications)
for subscribed Bark devices. The link requires sign-in. Email is planned. A delivery failure leaves the question open in the inbox. Neither
email replies nor external chat messages authorize a choice.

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

Sort the least determined questions first. Ask for an
estimated probability of suitability per mutually exclusive option, not just
the recommended option. Validate finite values in [0, 1] summing to one
within rounding tolerance. For `n >= 2` use normalized Shannon entropy:

```text
uncertainty = -sum(p * log2(p) for p > 0) / log2(n)
```

For two choices, 50/50 scores 1.00, 55/45 about 0.99 and 95/5 about 0.29.
Normalization makes equally divided questions comparable across option counts.
Break ties by oldest request, then stable ID. Show missing or invalid estimates
in a visible **Unscored** group; do not invent confidence. The agent's estimate
is not a measured probability of success. Show impact and urgency separately.

**Approve all with default options** previews each eligible question and the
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
Sign in with Casdoor and choose **Approvals**, the first link after the logo
on desktop and mobile. Use `/approvals?id=<UUID>`
for a direct link. **Inbox** groups current questions and delivery status.
**History** includes acknowledgments, local decisions, cancellations and
expired requests. A locally required action closes the remote choice.

Choose **Latest message** on a question, in a batch review or in History
to see the newest recorded message from that session in another tab. The
page shows the author role, position and recording time. **Refresh** checks
for newer messages, **Open session** opens the conversation, and **Back to
question** returns to the decision. A device may still have unsynced turns.
If the session has no messages yet, the page says so. Links stop working
when you lose access.

Review the question, evidence, impact and estimates. No choice is selected
until you pick it. To review several recommendations, filter the queue to
100 items or fewer, choose **Review defaults**, inspect the eligible and
excluded questions, then confirm the listed choices. A newer question stays
open. Each skipped item has a reason. If the preview expires, start a new
review. No action grants approval for future questions.
The preview opens at the summary. When titles repeat, use the question
IDs in the preview and results to distinguish them.
If access is withdrawn, refresh the inbox before reviewing again. The
results retain the counts and hide the withdrawn question's title and ID.
Restoring an archived session does not reactivate its pending questions.
