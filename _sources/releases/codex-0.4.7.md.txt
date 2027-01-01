# Codex plugin 0.4.7

Presence refreshes every five seconds. The bound watcher checks local turn
markers for completed or aborted turns even if the Stop hook is missed, and
closes its presence lease when the thread writer disappears. Idle sessions
stay connected without lighting the task board. Writer locking, transcript
sync and completion notifications remain separate from the activity light.

Install the verified package and restart Codex to load the updated hooks.
Existing enrollment and sync receipts are preserved.
