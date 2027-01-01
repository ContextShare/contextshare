# Continue a task history read

For [L2, L3 and direct task history](task-context.md#retrieval-levels),
repeat the same request with `cursor=NEXT_CURSOR` when the reply includes
`next_cursor`. Keep the same level, task ID, `versions=1` or `revision`
selection. Omit `offset`. Older clients can keep using `next_offset`.
When neither position is supplied, the read is complete.

The cursor resumes after the last item returned, even when the server
shortens a page to stay within its byte budget. A task added before that
position appears on a fresh read. Archiving an earlier session leaves
the next page in place. L3 uses one position across tasks and unassigned
project sessions. Each page checks the latest permissions and membership.

For a long description, follow `task.description_next_url` to continue
after the first 4,096 characters. This uses `revision=current` with
`task.description_cursor`. The original `task.description_url` starts
from the beginning. If the server returns HTTP 409 with
`CONTEXT_DESCRIPTION_CHANGED`, discard the partial text and read again.
An immutable revision ID also allows a consistent read during edits.

Cursors are signed, use the same account and home session and task, and
survive a grant refresh. A changed request, invalid signature, or mixed
cursor and offset returns HTTP 400 with `INVALID_CONTEXT_CURSOR`. Restart
the read if needed. Session transcript pagination continues to use its
separate snapshot and message ordinals.
