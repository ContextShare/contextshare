import {
  Index, DB, Desktop, Registry, PCP, Progress, DirectorySync, Transfer, localDevice, path, fsp, PLUGIN_ID,
  RESCAN_INTERVAL_MS, SOURCE_LABEL, REVIEW_STATE, REVIEW_LIMIT, PROJECT_STATUS, projectStatus,
  EXPORT_DIR, reviewState, withDatabase, type Plugin, type Logger,
} from "./session-manager-common.ts"
import type { createSessionOperations } from "./session-manager-operations.ts"
import { needsPush } from "./session-manager-batches.ts"
import { panelEntries, panelSettings, pendingImports, projectMenu, rowAction, sessionTime, splitInput } from "./session-manager-display.ts"

type JobResult = { summary: string; failed?: boolean; message?: string }

// The progress log keeps the summary. The action may also return guidance
// for the user, such as how to find newly imported sessions.
function panelJob(
  id: string,
  busy: string,
  work: (handle: ReturnType<typeof Progress.start>, input?: string) => Promise<JobResult>,
  initial = "Scanning the session stores…",
) {
  return async (input?: string) => {
    if (!Registry.isEnabled(PLUGIN_ID)) return "session-manager is disabled"
    if (Progress.running(PLUGIN_ID, id)) return busy
    const handle = Progress.start(PLUGIN_ID, id, initial)
    try {
      const { summary, failed, message } = await work(handle, input)
      handle.finish(failed ? "failed" : "done", summary)
      return message ?? summary
    } catch (error) {
      handle.finish("failed", error instanceof Error ? error.message : String(error))
      throw error
    }
  }
}

function importResult(summary: string, written: number, failed: number): JobResult {
  const message = summary + (written > 0 ? " Restart opencode to see them in the session picker." : "")
  return { summary, failed: failed > 0, message }
}

export function registerSessionPanel(operations: ReturnType<typeof createSessionOperations>, log: Logger, client: Parameters<Plugin>[0]["client"]) {
  const { sweep, importSession, planSync, importBatch, pushBatch, planArchive } = operations
  Registry.register({
    id: "session-manager",
    title: "Session Manager",
    description: "Index Claude Code, Codex and dsh transcripts and import them into opencode.",
    async settings() {
      const syncConfig = await DirectorySync.config()
      const config = await PCP.resolveConfig()
      const index = await Index.load()
      return panelSettings({
        syncConfig, config, counts: Index.stats(index), unpushed: Object.values(index.entries).filter(needsPush).length,
        exportDir: EXPORT_DIR, rescanMinutes: RESCAN_INTERVAL_MS / 60000,
      })
    },
    async update(key, value) {
      const text = String(value).trim()
      if (key === "sync.directory") { await DirectorySync.configure({ directory: text }); return }
      if (key === "sync.mode") { await DirectorySync.configure({ mode: text as DirectorySync.Config["mode"] }); return }
      // The archive folder may be cleared, which restores the default; the two
      // PCP fields cannot, because an empty one is not a usable endpoint.
      if (key === "exportDir") {
        await PCP.saveConfig({ exportDir: text })
        return
      }
      if (key !== "baseURL" && key !== "scopedToken") throw new Error(`unknown setting: ${key}`)
      if (!text) throw new Error(`${key} cannot be empty`)
      await PCP.saveConfig({ [key]: text })
    },
    async status() {
      const index = await Index.load()
      const counts = Index.stats(index)
      const pending = pendingImports(counts)
      const device = await localDevice()

      // The index only describes external transcripts, so its totals are not
      // opencode's session count: opencode also holds natively created
      // sessions this plugin never imported. Reporting both, separately
      // labelled, is what stops the two numbers from looking like a mismatch.
      let live = { sessions: 0, projects: 0, bySource: {} as Record<string, number> }
      try {
        withDatabase("read", (db) => {
          live = DB.counts(db)
        })
      } catch {
        // The database is unreadable (opencode mid-write, or not yet created).
      }
      const native = live.bySource.opencode ?? 0

      return [
        { label: "sources", value: counts.total, tone: "muted" },
        { label: "imported", value: counts.imported, tone: counts.imported > 0 ? "ok" : "muted" },
        { label: "pending", value: pending, tone: pending > 0 ? "warn" : "muted" },
        { label: "conflicts", value: counts.conflicts, tone: counts.conflicts > 0 ? "error" : "muted" },
        { label: "opencode sessions", value: live.sessions, tone: "ok" },
        { label: "native", value: native, tone: "muted" },
        { label: "projects", value: live.projects, tone: "muted" },
        { label: "device", value: device.id, tone: "muted" },
      ]
    },
    /**
     * The Info tab: search, the pending queue, and the projects tree.
     *
     * The pending table is deliberately not a second copy of the tree. The tree
     * answers "where is this session"; the table answers "what still has to be
     * reviewed", which is a homogeneous list of the same four facts per row —
     * exactly the shape cards are worst at and a table is for.
     */
    async panels() {
      // Every project opencode knows about, with its sessions loaded on
      // expand. This reads opencode's own tables, so natively created sessions
      // appear next to imported ones instead of being invisible here.
      let projects: DB.ProjectRow[] = []
      try {
        withDatabase("read", (db) => {
          projects = DB.listProjects(db)
        })
      } catch {
        // Unreadable database: fall back to the flat list below.
      }

      const index = await Index.load().catch(() => null)
      const { backlog, review } = panelEntries(projects, index ? Object.values(index.entries) : [])

      const mergeTargets = projects.map((project) => ({
        value: project.id,
        label: `${project.name} (${project.sessions})`,
      }))

      return [
        {
          key: "review",
          type: "table" as const,
          noun: "session",
          title: "Pending review",
          description:
            review.length
              ? `${review.length} transcripts are not in opencode at their current length. ` +
                "Import one to bring it in, or read it first to see what it holds."
              : "Every indexed transcript is in opencode at its current length.",
          columns: [
            { label: "state" },
            { label: "source" },
            { label: "size", align: "right" as const },
            { label: "modified" },
            { label: "device" },
          ],
          // The same vocabulary the projects tree uses, so "pending" means one
          // thing across the page.
          filters: [...REVIEW_STATE],
          empty: "Nothing pending — every transcript is imported and unchanged since.",
          action: "import-all",
          items: review.slice(0, REVIEW_LIMIT).map((entry) => {
            const state = reviewState(entry)
            const tone =
              state === "rewritten" ? ("error" as const) : state === "empty" ? ("muted" as const) : ("warn" as const)
            return {
              title: entry.sourceTitle || entry.title || "(untitled)",
              subtitle: entry.directory || undefined,
              group: state,
              tone,
              fields: [
                { label: "state", value: state, tone },
                { label: "source", value: SOURCE_LABEL[entry.kind] ?? entry.kind },
                { label: "size", value: entry.size < 1024 ? `${entry.size} B` : `${Math.round(entry.size / 1024)} KB` },
                { label: "modified", value: sessionTime(entry.modified) },
                { label: "device", value: entry.device || "—" },
              ],
              // An empty source has nothing to import, so it gets no button
              // that could only report having done nothing.
              controls:
                state === "empty"
                  ? []
                  : [{ type: "button" as const, action: "import-one", label: "Import", input: entry.key }],
            }
          }),
        },
        {
          key: "projects",
          type: "tree" as const,
          title: "Projects",
          description:
            `${projects.length} projects across ${projects.reduce((n, p) => n + p.sessions, 0)} opencode sessions. ` +
            "Expand a project to load its sessions; each card is labelled with the source it came from. " +
            "Use the ⋯ menu to rename a project, add a directory, or merge it into another.",
          items: [],
          // Which projects still owe work, without expanding each one. The
          // counts come from the index, so a project whose Codex transcript
          // grew is visible as such before anything is imported.
          filters: [...PROJECT_STATUS],
          groups: projects.map((project) => {
            const state = backlog.get(project.id) ?? { pending: 0, conflicts: 0, imported: 0 }
            return {
            id: project.id,
            title: project.name,
            group: projectStatus(state),
            subtitle: project.directories.length > 1
              ? `${project.worktree}  (+${project.directories.length - 1} more)`
              : project.worktree,
            count: project.sessions,
            tone: state.conflicts > 0 ? ("error" as const) : state.pending > 0 ? ("warn" as const) : undefined,
            fields: [
              ...Object.entries(project.bySource)
                .sort((a, b) => b[1] - a[1])
                .map(([source, n]) => ({ label: source, value: String(n) })),
              ...(state.pending > 0
                ? [{ label: "pending", value: String(state.pending), tone: "warn" as const }]
                : []),
              ...(state.conflicts > 0
                ? [{ label: "conflicts", value: String(state.conflicts), tone: "error" as const }]
                : []),
              ...(project.lastActivity
                ? [{ label: "active", value: new Date(project.lastActivity).toISOString().slice(0, 10) }]
                : []),
            ],
            menu: projectMenu(project, mergeTargets),
            }
          }),
          empty: "No projects yet — import some sessions first.",
          /**
           * One project's sessions, fetched when the group is expanded.
           *
           * Clicking a card opens the transcript in this dashboard. The
           * opencode desktop app cannot be asked to focus a specific session —
           * its deep-link handler accepts only `open-project` and
           * `new-session` — so there is nothing to redirect to yet.
           */
          async children(projectID: string) {
            return withDatabase("read", (db) => {
              return DB.listSessions(db, projectID).map((session) => ({
                title: session.title || "(untitled)",
                subtitle: session.directory || undefined,
                tone: session.source === "opencode" ? ("ok" as const) : ("muted" as const),
                fields: [
                  { label: "source", value: SOURCE_LABEL[session.source] ?? session.source },
                  // Shown only once it has diverged: opencode's title starts
                  // as the source's, and repeating it would be noise. After
                  // session-rename rewrites one, this is how the session can
                  // still be recognised by the name its tool gave it.
                  ...(session.sourceTitle && session.sourceTitle !== session.title
                    ? [{ label: "source title", value: session.sourceTitle }]
                    : []),
                  { label: "turns", value: String(session.turns) },
                  { label: "updated", value: sessionTime(session.updated) },
                  ...(session.device ? [{ label: "device", value: session.device }] : []),
                ],
                link: { view: "session", arg: session.id },
              }))
            })
          },
        },
      ]
    },
    /**
     * Full-text search over every opencode session.
     *
     * Reads the message bodies, so it finds sessions by what was discussed in
     * them rather than by title — which for an imported transcript is only the
     * first prompt and often says nothing about the work.
     */
    search: {
      placeholder: 'Search every session… (use "quotes" for a phrase)',
      async run(query: string) {
        const hits = withDatabase("read", (db) => DB.search(db, query, { limit: 60, matchesPerSession: 5 }))

        return hits.map((hit) => ({
          title: hit.title,
          // The header carries the session's identity; the matched messages
          // below carry the evidence, so the snippet is not repeated here.
          subtitle: hit.directory || undefined,
          tone: hit.source === "opencode" ? ("ok" as const) : ("muted" as const),
          fields: [
            { label: "project", value: hit.projectName },
            { label: "source", value: SOURCE_LABEL[hit.source] ?? hit.source },
            { label: "matches", value: String(hit.matches), tone: "ok" as const },
            { label: "updated", value: sessionTime(hit.updated) },
          ],
          link: { view: "session", arg: hit.sessionID },

          // The card body: each matching message, with the offsets to
          // highlight and the message id a fork would start from.
          sessionID: hit.sessionID,
          matchCount: hit.matches,
          hits: hit.hits,
          tokens: hit.tokens,
          cost: hit.cost,
          model: hit.model,
        }))
      },
    },
    actions: {
      "sync-directory": { label: "Sync / read folder now", hidden: true, run: () => DirectorySync.sync(() => Registry.get(PLUGIN_ID)!.actions!["import-all"]!.run()) },
      scan: {
        label: "Rescan stores",
        async run() {
          if (!Registry.isEnabled(PLUGIN_ID)) return "session-manager is disabled"
          const result = await sweep("manual")
          if (!result) return "a scan is already running"
          return `scanned ${result.scanned}; ${result.added.length} new, ${result.grown.length} grown`
        },
      },

      /**
       * The importer and the exporter, as buttons.
       *
       * Both were previously reachable only through `session_sync_all` and
       * `pcp_sync` — a model had to be asked to run the plugin's own bulk
       * operation, which is not something the Settings tab should require.
       */
      "import-all": {
        label: "Import pending sessions",
        run: panelJob("import-all", "An import is already running.", async handle => {
          const { index, planned } = await planSync("import")
          if (planned.length === 0) {
            await Index.save(index)
            return {
              summary: "Nothing to import — everything is already in opencode.",
              message: "Nothing to import — every indexed transcript is already in opencode.",
            }
          }

          handle.step(0, planned.length, `Importing ${planned.length} sessions`)
          const { tally, failures } = await importBatch(index, planned, (done, total, _, title) => handle.step(done, total, title))
          for (const failure of failures) handle.log(`${failure.key}: ${failure.error}`, "error")

          const summary =
            `Imported ${tally.imported}, merged ${tally.merged}, branched ${tally.branched} of ${planned.length}` +
            (failures.length ? `; ${failures.length} failed.` : ".")
          return importResult(summary, tally.imported + tally.merged + tally.branched, failures.length)
        }),
      },

      /**
       * Import one transcript, from its row in the pending table.
       *
       * The row-level counterpart of `import-all`: reviewing a queue usually
       * means acting on one entry, not on all of it.
       */
      "import-one": {
        label: "Import this session",
        hidden: true,
        async run(input) {
          const [key] = splitInput(input)
          if (!key) throw new Error("Pick a session to import")

          const { entry, result } = await importSession(key, false)
          log("info", `${result.status}: ${key}`)
          return `${result.status}: ${entry.sourceTitle || entry.title}`
        },
      },

      "archive-all": {
        label: "Export sessions to .tar.gz",
        run: panelJob("archive-all", "An export is already running.", async handle => {
          const { file, planned } = await planArchive()
          handle.step(0, planned.length, `Exporting ${planned.length} sessions`)
          handle.log(`writing ${file}`)

          const result = await Transfer.exportLocal(file, planned, (done, total) =>
            handle.step(done, total, `Exporting history ${done}/${total}`),
          )
          for (const failure of result.failures) handle.log(`${failure.key}: ${failure.error}`, "warn")

          const mb = (result.bytes / 1024 / 1024).toFixed(1)
          const summary =
            `Exported ${result.sessions} sessions (${mb} MB) to ${result.file}` +
            (result.failures.length ? `; ${result.failures.length} could not be read.` : ".")
          return { summary }
        }),
      },

      /**
       * Read an archive back in.
       *
       * Given no path it takes the newest archive in the configured folder,
       * which is what "restore what I just exported" means; a path names any
       * other file, including one carried from another device.
       */
      "import-archive": {
        label: "Import from .tar.gz",
        run: panelJob("import-archive", "An archive import is already running.", async (handle, input) => {
          const config = await PCP.resolveConfig()
          const folder = config.exportDir || EXPORT_DIR
          const [named] = splitInput(input)
          let file = named.trim()

          if (!file) {
            const entries = await fsp.readdir(folder).catch(() => [] as string[])
            const archives = entries.filter((name) => name.endsWith(".tar.gz")).sort()
            if (archives.length === 0) {
              return {
                failed: true,
                summary: `No .tar.gz found in ${folder}`,
                message: `No archive found in ${folder} — export one first, or give a path.`,
              }
            }
            // Lexical order is chronological: the names are timestamped.
            file = path.join(folder, archives[archives.length - 1]!)
            handle.log(`no path given — using the newest archive in ${folder}`)
          } else if (!path.isAbsolute(file)) {
            file = path.join(folder, file)
          }

          await fsp.access(file)
          const tally = await Transfer.importLocal(file, handle)
          const summary =
            `Imported ${tally.imported}, merged ${tally.merged}, skipped ${tally.skipped} already current` +
            (tally.failed ? `; ${tally.failed} failed.` : ".")
          return importResult(summary, tally.imported + tally.merged, tally.failed)
        }, "Opening the archive…"),
      },

      "export-all": {
        label: "Push sessions to PCP",
        run: panelJob("export-all", "A push is already running.", async handle => {
          const config = await PCP.resolveConfig()
          const { index, planned } = await planSync("push")
          if (planned.length === 0) {
            await Index.save(index)
            return {
              summary: "Nothing to push — PCP is up to date.",
              message: "Nothing to push — PCP holds every indexed transcript at its current length.",
            }
          }

          handle.step(0, planned.length, `Pushing ${planned.length} sessions to ${config.baseURL}`)
          const { tally, results } = await pushBatch(index, config, planned, (done, total, _, title) => handle.step(done, total, title))
          for (const result of results) {
            if (result.status === "failed") handle.log(`${result.key}: ${result.error}`, "error")
          }

          const summary =
            `Pushed ${tally.pushed} of ${planned.length} to ${config.baseURL}` +
            (tally.failed ? `; ${tally.failed} failed.` : ".")
          return { summary, failed: tally.failed > 0 }
        }),
      },

      /**
       * Branch a new session from one message of an existing one.
       *
       * Finding the turn where something was decided is usually the point of
       * searching; continuing from there, without the turns that came after,
       * is what makes that useful. opencode's own fork endpoint does the copy,
       * so the branch is a first-class session rather than a transcript this
       * plugin reassembled.
       */
      "fork-session": rowAction("Fork from this message", "Pick a message to fork from", async (sessionID, messageID) => {
        // The API is directory-scoped: a session in another project is only
        // reachable when its own directory is named.
        const directory = withDatabase("read", (db) => {
          const row = db.prepare(`SELECT directory FROM "session" WHERE id = ?`).get(sessionID) as
            | { directory: string | null }
            | undefined
          if (!row) throw new Error(`Unknown session: ${sessionID}`)
          return row.directory ?? null
        })

        const response = await client.session.fork({
          path: { id: sessionID },
          body: { messageID },
          ...(directory ? { query: { directory } } : {}),
        })
        if (response.error) {
          const message =
            typeof response.error === "string" ? response.error : JSON.stringify(response.error)
          throw new Error(`Fork failed: ${message.slice(0, 200)}`)
        }

        const forked = (response.data as { id?: string; title?: string } | undefined) ?? {}
        log("info", `forked ${sessionID} at ${messageID} → ${forked.id ?? "?"}`)
        return forked.id
          ? `Forked into ${forked.title || forked.id}. Open it from the opencode session picker.`
          : "Forked."
      }),

      /**
       * Project edits, driven by the ⋯ menu on the Projects panel.
       *
       * Each receives `"<projectID>=<value>"` (or a bare id) from the menu
       * control. opencode reads the project list at startup, so every one of
       * these ends by telling the user to restart before the change shows up
       * in the app itself.
       */
      /**
       * Hand a project to the desktop app.
       *
       * This opens the project, not a specific session: the app's deep-link
       * handler accepts only `open-project` and `new-session`, so there is no
       * way to focus one session from here. Session cards therefore open their
       * transcript in this dashboard instead.
       */
      "open-project": {
        label: "Open in opencode",
        // Needs a project, so it is offered by the ⋯ menu that knows which one.
        hidden: true,
        async run(input) {
          const [projectID] = splitInput(input)
          if (!projectID) throw new Error("Pick a project to open")

          const project = withDatabase("read", (db) => DB.listProjects(db).find((entry) => entry.id === projectID))
          if (!project) throw new Error(`Unknown project: ${projectID}`)

          await Desktop.openProject(project.worktree)
          log("info", `opened project ${project.name} in the desktop app`)
          return `Opening ${project.name} in opencode.`
        },
      },

      "rename-project": rowAction("Rename project", "Pick a project and enter a name", (projectID, name) => {
        withDatabase("write", (db) => DB.renameProject(db, projectID, name))
        log("info", `renamed project ${projectID} to ${name}`)
        return `Renamed to "${name}" — restart opencode to see it in the app.`
      }),

      "add-directory": rowAction("Add folder", "Pick a project and enter a folder or URL", (projectID, directory) => {
        withDatabase("write", (db) => DB.addProjectDirectory(db, projectID, directory))
        log("info", `added directory ${directory} to ${projectID}`)
        return `Added ${directory} — restart opencode to see it in the app.`
      }),

      "merge-project": rowAction("Merge project", "Pick a project to merge into", (fromID, intoID) => {
        const result = withDatabase("write", (db) => DB.mergeProjects(db, fromID, intoID))
        log("info", `merged ${fromID} into ${intoID}`, { moved: result.moved })
        return (
          `Moved ${result.moved} sessions — backup at ${result.backup}. ` +
          "Restart opencode to see the merge in the app."
        )
      }),
    },
  })

}
