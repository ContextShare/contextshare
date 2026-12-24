# Scoped search (web UI only)

## Find on the current page

Type in the signed-in navigation bar to highlight visible page text.
Enter or the down arrow advances to the next match. Shift+Enter or the
up arrow goes back. Use the arrow buttons on touchscreens. Escape closes
find and clears the highlights. Matching ignores case, treats punctuation
literally and skips form values, hidden content and the navigation bar.
The scan stops at 2,000 matches or 2,228,224 UTF-16 code units. A limited scan
is marked in the count. Older browsers can show just the current selection.

After a short pause, the same term goes to PCP for **PCP results**.
**Search all** opens the full workspace. In the Task files editor, find
stays on the device. Search queries sent to PCP can include sensitive text.

Core searches visible projects, tasks, session text and Messaging. Enabled
components contribute Approvals, Rules, Artifacts and Stats according to
their own permissions. The optional Search component adds session ranking
and semantic matching. With it off, or the index unavailable, core uses
PostgreSQL for keyword matching. Files match by name. Opening a result
checks access again.

## Search dashboard

Open **Settings → Health & diagnostics** for index coverage and health.
The **Search** settings page links to this report when Search is enabled.
For one task, choose **Check task index in Settings** in its details.
The report opens in a separate tab and lists only visible sessions linked
to that task. A missing or unreachable index leaves coverage unknown.

- Indexed sessions compares current visible session IDs with index documents.
- Indexed messages counts stored message ordinals against recorded messages.
  Edits and deletions can take time to reconcile, so counts may differ.
- Embeddings ready counts indexed sessions marked ready for vector lookup.

The dashboard and navigation preview sample at most the 5,000 newest
visible sessions by creation time. They label a limited sample. Full
searches keep their existing scope. If access to a session changes during a
lookup, stale counts and suggestions are withheld. Authorized project and
task matches can still be returned if the session index fails. Members see owned and linked sessions.
Administrators have the same visibility as in the session viewer. The
browser receives no cluster address, node information, vectors or raw
OpenSearch responses. The backend uses the configured session index only.

### Index operations for administrators

Signed-in Casdoor administrators also see **Index operations** when an
index service is configured. This section covers the entire PCP index,
including documents the indexer has yet to remove. Members and break-glass
sessions do not trigger these reads or receive any of these fields.

- The [Cluster Health API](https://docs.opensearch.org/latest/api-reference/cluster-api/cluster-health/)
  reports allocation for the PCP index. Green means all copies are
  allocated, yellow means replicas are missing, and red means a primary
  is unavailable. The shard total includes configured replicas.
- The [Index Stats API](https://docs.opensearch.org/latest/api-reference/index-apis/stats/)
  reports storage across all shard copies. Document and pending deletion
  counts come from primary shards and can include nested passages. Deleted
  documents disappear from these counts as segments merge.
- Shard queries include replica reads and the dashboard's own coverage
  probes. One search can query multiple shards. Indexing operations count
  primary writes. These cumulative counters can reset when shards move.

PCP makes two independent, read-only requests with the fixed index name,
wildcard expansion disabled and [response field filters](https://docs.opensearch.org/latest/api-reference/common-parameters/).
No additional OpenSearch permissions are required to use ordinary search.
If either monitoring request times out, fails or lacks permission, its
measurements show as **Unknown**. Other readings and session coverage
remain available independently.

Administrators may set `PCP_SEARCH_DASHBOARDS_URL` to an HTTPS URL with no
embedded credentials, query string or fragment. Only a signed-in Casdoor
administrator sees this optional **OpenSearch Dashboards** link. There is
no default link. The destination needs its own authentication and access
controls. PCP sends no credentials and does not provision this service.

## Web API

All four endpoints use browser authentication and private, non-cacheable
responses. POST requests require the normal CSRF proof for cookie sessions.
The optional Search switches gate the index and its status endpoint.
Status returns HTTP 503 with `SEARCH_DISABLED` when the engine is off.

`GET /api/v1/search/status` accepts no parameters. It returns `state`
(`available`, `unconfigured` or `unavailable`), `checked_at`, `limited`,
`visible` session and message counts, and `indexed` counts for `sessions`,
`messages` and `ready`. Missing, partial or timed-out index counters give
`indexed: null`. Only eligible administrators can receive `dashboards_url`
or `operations`. The latter includes `health`, `active_shards`,
`total_shards`, `unassigned_shards`, `store_bytes`, `documents`,
`deleted_documents`, `search_queries` and `index_operations`.
Each unavailable field is `null`. A measured zero remains `0`.

`POST /api/v1/search/quick` accepts only a `q` string of 1–500 characters.
It returns `limited`, `enhanced`, up to five session titles and up to three
results per other category with a category and destination link. PostgreSQL rechecks access and supplies current titles.

`POST /api/v1/search` accepts `q` (1–500 characters), optional `scope`
(`all`, `projects`, `tasks`, `sessions`, `approvals`, `rules`, `stats`, `artifacts`, `messaging`), and `mode` (`keyword`, `hybrid`).
A request with only `q` searches all available categories.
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
