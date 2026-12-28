# ContextShare for Codex 0.4.30

On ContextShare 0.4.62 the plugin reports whether the current task
definition, prior work and selected rules reached its prompt or read
command. See **Stats → Remote context** for individual retrievals and
**Conditional Rules → Project library** for decisions and rule history.
Older responses keep their original measurements.

Repeated refreshes of the same session omit previously shown task
text. A fresh start restores the current instructions. Long items remain
available on demand. A failed measurement leaves the read available.

Use `node bin/pcp-context.mjs THREAD_ID --feedback RETRIEVAL_ID useful`
to rate the full response, or `not_useful` when it did not help. Append
the applied rule's key to rate only that rule. The active writer must
match the original task, session and run. Ratings are optional.

With ContextShare 0.4.63, the plugin asks for an observed fact when
checking a global, project or task condition. Use `--rule KEY apply "fact"`
or `--rule KEY skip "fact"`. After a received instruction, use
`--report-rule RETRIEVAL_ID KEY applied "action"` or `not_applied` with a
reason. Session history shows your checks and reports separately from
inherited choices, prompt receipts and votes. Use at most 500 characters
and keep private values out of notes.

Approval options can reference a fictional JSON demonstration pinned to
an exact version and digest in the current task's Artifacts. Previewing
a design leaves the decision open.

Verify the official release checksum and approve each device separately.
Restart Codex and review changed hooks after installation. Existing
registrations and session history stay in place.
