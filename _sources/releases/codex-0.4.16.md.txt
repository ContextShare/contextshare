# Codex plugin 0.4.16

An open [Approval](../approval-adapter.md) can survive a short server
restart. A poll and its writer heartbeat share up to 25 seconds to recover
from a connection interruption or HTTP 502, 503 or 504. The client checks
the original request, writer and deadline before it accepts a response.
It never starts a new run to recover a decision.

If the interruption lasts longer, follow the
[recovery steps](../approval-adapter.md#recover-after-an-interruption)
with the same request ID. A changed writer or revoked grant still stops
the wait. An interruption never selects the recommendation.

This package also includes the [path options](codex-0.4.15.md) for
Conditional Rules. The server and the account's component settings
control whether published additions are available to the current task.
No extra repository access or device enrollment is required.

Follow the [installation and rollback steps](codex-0.4.14.md#install)
with the verified 0.4.16 archive. Avoid replacing a running client until
the original approval has a confirmed outcome.
