# Codex plugin 0.4.6

The submitting Codex agent names new PCP tasks before registration. If the
thread has no native title yet, the prompt hook supplies an instruction for
the current agent to name the work. Standalone uploads accept `--title`.
Assistant messages report the actual model for each turn, including model
changes within a session. Message IDs and transcript fingerprints are unchanged.

Install the verified package and restart Codex to load the new hooks. Existing
connections and session identities are preserved. Earlier plugins can resume
registered sessions but must upgrade to create new ones with descriptive names.
