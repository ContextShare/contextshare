import type { DB, DirectorySync, Index, IndexEntry, PCP } from "./session-manager-common.ts"

type Counts = ReturnType<typeof Index.stats>

// Transcripts that decoded to nothing are subtracted: they are neither
// imported nor importable, so counting them as owed leaves a figure that
// never reaches zero no matter how often the button is pressed.
export function pendingImports(counts: Counts) {
  return counts.total - counts.imported - counts.empty
}

export function sessionTime(time: number | string) {
  return new Date(time).toISOString().slice(0, 16).replace("T", " ")
}

function action(key: string, label: string) {
  return { key, label, type: "action" as const, action: key }
}

export function panelSettings({ syncConfig, config, counts, unpushed, exportDir, rescanMinutes }: {
  syncConfig: DirectorySync.Config
  config: PCP.Config
  counts: Counts
  unpushed: number
  exportDir: string
  rescanMinutes: number
}) {
  const pending = pendingImports(counts)
  const archive = "Export to a local archive"
  const pcp = "Export to PCP"
  const field = (key: keyof PCP.Config, label: string, placeholder: string) =>
    ({ key, label, type: "string" as const, value: config[key], placeholder })

  return [
    { group: "Directory sync", expanded: true, key: "sync.directory", label: "Sync folder", type: "string" as const, value: syncConfig.directory },
    { group: "Directory sync", key: "sync.mode", label: "Sync mode", type: "select" as const, value: syncConfig.mode,
      options: [{ value: "manual", label: "Manual — no active merge" }, { value: "local", label: "Local only — merge local AI agent stores" }, { value: "directory", label: "Directory — merge configured folder only" }, { value: "auto", label: "Auto — local agents and optional directory" }],
      description: "Directory layout: projects/<name-id>/imported/<session-id>/<device-revision>.json; retained conflicts, raw provider records and operation history are content-addressed under history/. One-time .tar.gz export is separate. The remote folder defaults to blank." },
    { group: "Directory sync", ...action("sync-directory", "Sync / read folder now") },
    // Indexing is maintenance, so it lives with the settings rather than
    // on the Info tab, which is for reading.
    {
      ...action("scan", "Rescan stores"),
      description:
        `Re-reads the Claude Code, Codex and dsh stores. Runs on its own after a session finishes and ` +
        `every ${rescanMinutes} minutes; this forces one now. ` +
        `Currently ${counts.total} transcripts, ${counts.imported} imported.`,
    },
    // Importing and pushing are the plugin's two bulk operations, and both
    // were previously reachable only by asking a model to call the tool.
    // They are the reason the settings page exists, so they belong here.
    {
      group: "Import from Claude Code, Codex and dsh", expanded: true,
      ...action("import-all", pending > 0 ? `Import ${pending} pending sessions` : "Import pending sessions"),
      description:
        pending > 0
          ? `${pending} indexed transcripts are not in opencode yet. Importing scans first, then writes ` +
            `every one of them into opencode's database; sessions with fewer than two turns are skipped.`
          : "Every indexed transcript is already in opencode. Rescan first if a new one should have appeared.",
    },
    // The offline destination. Unlike PCP this needs no server, which is
    // what makes it the one usable as a backup or to carry work onto a
    // machine that has nothing set up yet.
    {
      group: archive, expanded: true, ...field("exportDir", "Archive folder", exportDir),
      description: `Where the .tar.gz is written. Empty uses ${exportDir}.`,
    },
    {
      group: archive, ...action("archive-all", "Export complete session history to .tar.gz"),
      description:
        "Exports native and imported OpenCode sessions, messages, tool records, events, source payloads and retained revisions. Unavailable source pointers remain recorded.",
    },
    {
      group: archive, ...action("import-archive", "Import from .tar.gz…"),
      prompt: "Path to the archive. Leave empty for the newest one in the folder above.",
      description:
        "Imports a full-history version 2 archive. Stable record IDs merge duplicates; newer revisions update records while both histories are retained. Older text-only archives require a fresh export.",
    },
    { group: pcp, expanded: true, ...field("baseURL", "PCP base URL", "https://…") },
    { group: pcp, ...field("scopedToken", "PCP scoped token", "pcp_…"), secret: true },
    {
      group: pcp,
      ...action("export-all", unpushed > 0 ? `Push ${unpushed} sessions to PCP` : "Push sessions to PCP"),
      description:
        unpushed > 0
          ? `${unpushed} transcripts have not reached PCP, or grew since they last did. Each resumes from ` +
            `its own remote cursor, so only the new turns are uploaded.`
          : "Every indexed transcript has reached PCP at its current length.",
    },
  ]
}

export function projectMenu({ id: input, name }: Pick<DB.ProjectRow, "id" | "name">, targets: { value: string; label: string }[]) {
  const prompt = (action: "rename-project" | "add-directory", label: string, prompt: string, value: string) =>
    ({ type: "prompt" as const, action, label, input, prompt, value })
  return [
    { type: "button" as const, action: "open-project", label: "Open in opencode", input },
    prompt("rename-project", "Rename project…", `New name for "${name}"`, name),
    prompt("add-directory", "Add folder or remote URL…", "Local folder path or remote URL to associate with this project", ""),
    { type: "select" as const, action: "merge-project", label: "Merge into…", input,
      options: targets.filter(target => target.value !== input) },
  ]
}

/** Compare paths the way the two stores spell them: either slash, either case. */
function normalize(directory: string): string {
  return directory.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
}

/**
 * How much each project still owes, taken from the index.
 *
 * A project is matched to index entries by working directory, because that is
 * exactly what `importSession` registers against the project row — no git or
 * remote resolution is repeated here, so this stays cheap enough for a panel
 * the dashboard polls. A pending transcript in a directory no project owns
 * yet belongs to no project until its first import, and is counted by the
 * Settings tab's totals instead.
 */
export function panelEntries(projects: DB.ProjectRow[], entries: IndexEntry[]) {
  const backlog = new Map<string, { pending: number; conflicts: number; imported: number }>()
  const byDirectory = new Map<string, string>()
  for (const project of projects) {
    backlog.set(project.id, { pending: 0, conflicts: 0, imported: 0 })
    for (const directory of [project.worktree, ...project.directories]) {
      if (directory) byDirectory.set(normalize(directory), project.id)
    }
  }

  // What still has to be reviewed: never imported, or changed since it was.
  // Transcripts already found to hold nothing are listed too — they are the
  // explanation for a pending count that stopped falling — but as their own
  // "empty" state, so they never read as work owed.
  const review: IndexEntry[] = []
  for (const entry of entries) {
    if (entry.missing) continue
    if (entry.conflict || !entry.imported) review.push(entry)
    const projectID = entry.imported?.projectID ?? byDirectory.get(normalize(entry.directory))
    const counts = projectID ? backlog.get(projectID) : undefined
    if (!counts) continue

    if (entry.conflict) counts.conflicts++
    else if (entry.imported) counts.imported++
    else if (entry.emptyAt !== entry.fingerprint) counts.pending++
  }
  review.sort((a, b) => b.modified - a.modified)
  return { backlog, review }
}

/**
 * Split a panel control's `"<input>=<value>"` argument.
 *
 * The dashboard prefixes a control's `input` onto the value the user supplied,
 * so a project id arrives joined to the new name. Only the first `=` separates
 * them: a value may legitimately contain more (a remote URL with a query).
 */
export function splitInput(input?: string): [string, string] {
  if (!input) return ["", ""]
  const at = input.indexOf("=")
  if (at === -1) return [input.trim(), ""]
  return [input.slice(0, at).trim(), input.slice(at + 1).trim()]
}

export function rowAction(label: string, missing: string, apply: (id: string, value: string) => string | Promise<string>) {
  return {
    label, hidden: true,
    async run(input?: string) {
      const [id, value] = splitInput(input)
      if (!id || !value) throw new Error(missing)
      return apply(id, value)
    },
  }
}
