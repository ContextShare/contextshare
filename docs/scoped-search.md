# Scoped search (web UI only)

`POST /api/v1/search` accepts `q` (1–500 characters), optional `scope`
(`all`, `projects`, `tasks`, `sessions`), and `mode` (`keyword`, `hybrid`).
An existing request with only `q` still searches sessions in hybrid mode.
`/search` starts in all scopes, keywords only. Use web UI authentication and
CSRF headers as for other UI POST routes.

## Query examples

| Query | Matches |
| --- | --- |
| `project:pcp timeout` | Search for timeout within a project. |
| `task:"Fix login" device:laptop "token refresh"` | Require the phrase on a particular task and device. |
| `project:pcp project:dashboard -device:desktop` | Browse either project while excluding desktop sessions. |
| `device:linux` | Browse visible sessions recorded on matching devices and their projects and tasks. |

Filters can appear anywhere. Different fields combine with AND, repeated
positive values of one field with OR. A leading `-` excludes a filter value.
Names and device IDs match case-insensitive substrings. `project:` accepts
display names, canonical keys, aliases or an exact project ID. `task:` accepts
titles or an exact task ID. `device:` matches the session's recorded device ID.
Quotes group spaces; escape a literal quote as `\"`. Unknown qualifiers stay
in the keyword text. Empty filter values, unclosed quotes and more than 16
filters and quoted phrases combined return HTTP 400.

Session filters use the session's own project, task and device. Projects and
tasks match each other via a visible session or a board tag. With a device
filter, the relationship must occur on a visible session on a matching device.
With no keywords or phrases, results come directly from PostgreSQL, with the
most recently updated sessions first. Quoted keyword phrases must match in
order; these searches skip vector retrieval even in hybrid mode.

## Results and suggestions

Each requested section returns at most 20 hits with `id`, `title`, and an
optional plain-text `snippet`. `projects` matches visible project display names,
canonical keys and aliases. `tasks` matches titles visible to the current user
under the same rules as the board. Project and task search
use literal, case-insensitive substring matching in PostgreSQL.

Session hits use the existing `results` key and include the recorded `device`
or `null`. OpenSearch ranks title, summary
and message matches; `hybrid` also fuses local vector hits by reciprocal rank.
`semantic` indicates whether vector hits contributed. PostgreSQL rechecks
visibility and supplies current titles and bounded excerpts; indexed transcript
text and vectors are never returned. If session retrieval fails, an all-scope
response includes `sessionError` alongside available project/task results.

`counts` gives the full number of matching records per visible category and their
sum (`all`), including when only one category's result rows were requested. These
are totals, not the size of the displayed page. For hybrid sessions, matches
include the deduplicated union of keyword matches and retrieved related sessions.
An unavailable count is `null`, not zero.

`POST /api/v1/search/suggestions` accepts `q` and optional `scope` (default
`all`) with the same authentication and CSRF checks. For a trailing qualifier
such as `task:` or `device:lap` it returns up to six visible `{text, filter,
value}` choices. Selecting one inserts it and keeps the search box focused.
Otherwise it completes the last
word and returns up to six `{text, count}` items in `suggestions`. Suggestions
come from PCP vocabulary and matching words in visible site content. Counts
are keyword result counts for the **completed query** in the selected scope;
embeddings are not run while typing. Use Tab/Shift+Tab or the arrow keys to
browse, Enter to search, and Escape to dismiss. Enter without a highlighted
suggestion searches the typed text.
