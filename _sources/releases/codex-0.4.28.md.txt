# ContextShare for Codex 0.4.28

New recordings can match a project by an allowed checkout on this
device, including a directory without a Git remote. ContextShare checks
the closest matching directory and repository together. Conflicting
matches stay available for review on the Projects page.

The plugin compares directory hashes locally with the roots the server
has already authorized for this instance. It sends only matching hashes
at registration. This feature sends no raw directory names. Hashes are
identifiers and should be treated as private. Temporary folders, stale
settings and reconnects do not supply directory evidence. A server that
does not advertise support still uses repository matching.

Existing enrollment, tasks and Stats preferences stay in place. Review
the release and approve installation for each device. Verify the official
archive checksum, restart Codex and review any changed hooks locally.
