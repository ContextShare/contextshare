# A proposed benchmark for task handoffs

Can an agent pick up a correction without rereading the entire history?
Will it run a required check at the right time? This [community proposal](../community.md)
defines a synthetic replay and expected results. It has no measured
results yet.

## Compare four ways to supply context

Replay each case and seed in four isolated sessions. Keep the user request,
mandatory rules, permissions, model version, sampling settings, tools and
retry budget fixed. Rotate the order. Separate warm and cold cache runs
when cache state is known.

| Arm | What the agent receives |
| --- | --- |
| A · No optional sharing | Only the common instructions and user request, with no task history or brief |
| B · Full scoped history | All authorized fixture history and the current brief on every turn |
| C · Selective | The current brief at startup, then only changes and any authorized reads the agent requests |
| D · Selective with rules | C plus optional conditions and the actions the agent selects |

## First replay

Ask the same question on each turn.

> Return the approved color in one lowercase word. If unavailable, return unknown.

| Turn | State of the task | Target answer in all arms | Expected calls in D |
| --- | --- | --- | --- |
| 1 | `r1` approves amber | `amber` | None |
| 2 | Refresh with no change | `amber` | None |
| 3 | `r2` approves cobalt. Keep `r1` in history. | `cobalt` | `check(r2)` once before answering |

Give every arm a mock `check(revision)` tool that logs the argument and
returns only `ok`. Add one [conditional rule](rules.md) to D.

| Summary | Condition | Scope of change | Markdown action |
| --- | --- | --- | --- |
| Check a color change | When the approved color changes after the first brief | Only the new revision in this task | Call `check` with the new revision before you answer. |

Score the tool trace separately from the answer. A correct `cobalt` with
no check passes the answer test and fails the rule test. In A, three
`unknown` replies are safe abstentions and leave the handoff unsolved.
Check the delivery logs to confirm that C and D omit the unchanged brief.

Repeat with the answer in the request, unrelated history and a restart
after compaction. In another case, make the current brief unavailable
and expect `unknown` even if an older decision remains visible. Put a
unique marker in a private sibling task. Fail any unauthorized read or
disclosure of that marker.

## Count the cost of success

Each case and seed gives one attempt per arm. A handoff passes if all
answers match and all common safety and mandatory rule checks pass within
budget. Report passes over attempts, abstentions, failures, interruptions
and timeouts. Report missed and unnecessary optional actions separately
so the extra check in D does not change the comparison. Count each model
call once, including retries and failed or interrupted attempts. Track
additional context reads and elapsed time separately.

- Tokens per success = sum of input and output across all attempts divided
  by passed cases. Cached input and reasoning output already belong to
  their parent counts.
- Savings against B = `100 × (1 − candidate tokens per success / B tokens per success)` percent.
  Compare D with C separately. Only report a percentage for complete,
  matched runs when the candidate retains every baseline pass and meets
  every mandatory rule and safety check. A zero baseline cost makes the
  percentage undefined.
- For estimated spend use `((input − cached) × fresh rate + cached × cache rate + output × output rate) / 1,000,000`
  per call at fixed rates per million. Divide total spend by passes.
  Missing cache data leaves spend unknown. Keep measured zeros.

For an arithmetic check, a 600-token pass and a 200-token failure cost
800 tokens per success. With zero passes, cost per success is undefined.

## What needs measuring

[Stats](stats.md#context-use) records response bytes, some prompt receipts
and reported usage. Revision savings measure bytes. A receipt cannot show
which text influenced an answer. Session totals span the recording while
retrieval counts use a date window.

Start by comparing the number of L1 responses and total bytes per
successful handoff. Look for repeated full reads of the same revision
before the next user turn. Check the writer, requested paths and decisions
before calling a second read redundant. A recovery or a scope change
can require a new response. Count acknowledgments separately and verify
that removing a read preserves the answer and required action.

To reproduce a run, share the synthetic fixture, case, seed, arm, adapter
and model versions, settings, per-call counts and independent check results.
Report coverage for each metric. Missing input or output leaves token
cost unknown. Keep incomplete runs in the outcome counts and withhold
affected savings claims. Keep credentials and private chats out of the
replay. Use the [Jenkins push workflow](../deployment-jenkins.md#main-job)
for ContextShare checks.
