# A community proposal for agent handoffs

A teammate changes a decision after you switch tools. Can the next agent
find the correction, follow the right instruction and leave private work
alone? Two tools can answer that question together without exchanging
anyone’s real conversations.

We propose a small set of shared examples and checks. ContextShare can
serve as one implementation. Another project could run the examples
against its own adapter and storage.

## What we could standardize

| Part of the handoff | What the example should establish |
| --- | --- |
| Task brief | Identify the goal, current decision, next step and revision. Distinguish a correction from an unchanged brief. |
| History | Identify the source and permitted scope of a read. Return an explicit unavailable result when access is denied. |
| Conditional rule | Describe the summary, condition, scope of change and Markdown action. Keep the session’s check distinct from a shared task decision. |
| Evidence | Separate what the server sent, what the client included, what the agent reported and what a test independently verified. |
| Measurements | Give units, coverage, attempts and outcomes. Keep missing values distinct from measured zeroes. |

Each implementation controls storage, sign-in, model choice and how much
history to request. The owner decides what can be shared. A task ID locates
work. Each reader still needs permission, and a rule cannot grant tool
access. Private transcripts, device credentials and live session identifiers
stay outside the examples.

## Start with one correction

In the [three-turn benchmark](components/context-benchmark.md#first-replay),
the approved color changes from amber to cobalt. A mock tool records
whether the agent checked the new revision before answering. A correct
answer with a missing check exposes a failure that an answer-only score
would miss.

Try the same case with a second adapter. Share a synthetic fixture, the
adapter and model versions, expected and observed outcomes, and any
measurements the adapter could supply. Include a failing case or a
disagreement about what should count as success. A useful first
contribution is a case that passes in one tool and fails in another.

For the existing ContextShare behavior, see [task access](task-context.md#when-a-session-moves),
[rule evidence](components/rules.md#verify-a-session) and
[context measurements](components/stats.md#context-use).
