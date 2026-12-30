# Operator guide for historical instruction imports

Use these commands only for reviewed source migrations. See the
[Markdown rule guide](components/rules.md) to manage instructions in ContextShare.

## Archive reviewed repository instructions

The following operator commands deal with private import metadata.
The archive command stores historical snapshots. Use the draft command
below to stage editable rules for an owner to review.

The operator runs `node scripts/import-rules.mjs --plan` inside the
runtime with private JSON on standard input. Inspect the counts and
fingerprint, then send the same bytes with `--apply FINGERPRINT`.
A second plan should show no new revisions. The command never opens a
checkout or runs anything from Markdown. Keep private bundles out of
source control, shell arguments and Jenkins logs.

The bundle names an `ownerTask` and an array of `repositories`. Each
project supplies a normalized `git:host/owner/repository` key in
`repository`, its full `commit`, optional `linkOwnerTask` and `rules`.
Each rule supplies `path`, `kind` (git or shared), `repository`,
`commit`, Git `blob` object ID, `digest` (SHA-256 of original UTF-8
bytes), `text` and `paths`. Shared submodules carry their own pinned
repository and commit. A changed source requires its prior `expected`
revision and digest. Source removal, uncommitted edits and branch
switches are never inferred from a missing file.

For an existing project, set `complete: true` only after inspecting the
entire default branch and pinned submodules. Include an empty `rules` array
for a verified empty repository. A nested submodule source has its project
`path`, relative `sourcePath` and a directory restriction like
`external/tools/**`. A deliberately shared root guide may apply project-wide.
The importer checks the blob and digest against the original bytes.
An unchanged file can keep an earlier pin as the checked branch head advances.

Use the top-level `scans` array to report inaccessible registrations with
`projectId`, canonical `repository`, `status: "unavailable"` and `files: []`.
For a reviewed name-based workspace use `status: "workspace"`, its registered
`workspaces` IDs and a list of `workspaceId`, `path` and `digest` entries.
Stage the cited workspace drafts first. Check that the follow-up plan has
zero `scansChanged` as well as zero `revisionsToAdd`.

Review exact sources, exclude secrets, executable hooks, unrelated
templates and lookalike documentation before import. The recognizer is
a secondary check. An existing alias conflict, changed identity, stale
plan or changed owner blocks the transaction. For a renamed GitHub repository, verify the old and new API names
return the same numeric repository ID and current name. Only then supply
`registration` with the existing canonical `key` and string `githubId`.
The operator provides this evidence. The importer does not access GitHub.
It rejects a missing old registration or an occupied new identity.
No alias, project metadata or launch policy is rewritten. First imports
register missing canonical Git projects for that owner. Existing project metadata
and Git files stay intact. Recheck a docs path, a migration path, both
together, and an unrelated project before enabling delivery.

Agent delivery starts disabled. A single-account rollout uses the
[account selector](protocol-components.md) in the private deployment
environment. The library shows the effective setting for the signed-in
account. Set `PCP_RULES_DELIVERY=false` and redeploy to stop future
delivery without changing any drafts, publications or task links.

When enabled, published Markdown rules from the authorized scope supply
conditions for task decisions. A client can use `--path docs/setup.md`
on its context command to resolve a file condition. Use repository-relative names only. Shell and proxy logs can
record command arguments or request parameters. No source file is opened.

## Stage reviewed files as inactive drafts

Use this operator command for reviewed local or checkout instructions
that should remain private drafts. Verify a current database backup
first. Run inside the PCP runtime with delivery disabled
(`PCP_RULES_DELIVERY=false`). Supply a private UTF-8 JSON bundle on
standard input to `node scripts/import-rule-drafts.mjs --plan`. The
command returns a fingerprint, repository and draft counts, proposed
revision count, unchanged count and whether the plan was applied.
Keep source files, the bundle and database credentials out of logs,
command arguments and version control.

The bundle contains `ownerTask` and a `drafts` array. The task identifies
the owner. Each draft has the following fields.

| Field | Required value |
| --- | --- |
| `repository` | Exact registered canonical Git key. The owner must already have a Git or shared mirror in that project. |
| `origin`, `path` | `local` or `checkout` for a root or nested `AGENTS.md`. Use `copilot` for `.github/copilot-instructions.md` or `.github/instructions/copilot.instructions.md`. Use repository-relative paths up to 400 characters. |
| `commit` | Full lowercase 40-digit hexadecimal Git commit. For a local edit this identifies only the base checkout. |
| `text`, `digest` | Original UTF-8 text up to 64 KiB and its lowercase SHA-256 hex digest. Preserve line endings and any byte order mark. |
| `condition` | Required prose describing applicability in 1 to 1,000 characters. |
| `paths` | Up to 16 exact paths or directory conditions such as `docs/**`. An empty array adds no file restriction. |

For a registered checkout or a project without a Git remote, supply
`origin: "workspace"`, the exact project key and its matching `workspaceId`.
This form checks the registration instead of requiring an existing Git
mirror. Omit `commit` when the file has no Git base. A moved registration
invalidates the reviewed plan. No local directory is added to its citation.

Review the exact files and repository identity independently. The
command validates supplied bytes and metadata without reading Git or
opening the checkout. Each bundle can contain up to 512 drafts and
16 MiB of JSON. A batch that would exceed the 256-rule limit on any
branch is rejected.

Review the counts and send the same bundle to
`node scripts/import-rule-drafts.mjs --apply FINGERPRINT`. A changed rule
revision invalidates the plan. Review changes before planning again.
An error rolls back the whole batch. Verify that a fresh plan reports
`revisionsToAdd` of zero, then inspect each draft in **Project library**.

Each source path and content digest creates an independent project
draft. A repeat checks the original revision and keeps subsequent
edits, publications and retirements intact. A changed digest creates
a separate draft. The same bytes at the same path with different
provenance or conditions stop the import for review. The importer
leaves project registrations, task links, mirrors and effective prompts
unchanged. Publication remains a separate owner decision.
