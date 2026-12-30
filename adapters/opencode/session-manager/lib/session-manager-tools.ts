import { resumeRemote } from "../../../core/pcp-client.mjs"
import {
  Index, DB, Identity, Desktop, Registry, PCP, Transfer, LARGE_FILE_BYTES, readTurns, localDevice,
  path, tool, PLUGIN_ID, summarize, withDatabase, type Plugin, type Logger,
} from "./session-manager-common.ts"
import type { createSessionOperations } from "./session-manager-operations.ts"
import type { BatchKind, BatchFilter, BatchProgress } from "./session-manager-batches.ts"
import { sessionTime } from "./session-manager-display.ts"

type ToolContext = Parameters<ReturnType<typeof tool>["execute"]>[1]

function jsonResult(title: string, value: unknown) {
  return { title, output: JSON.stringify(value, null, 2) }
}

export function createSessionHooks(operations: ReturnType<typeof createSessionOperations>, log: Logger): Awaited<ReturnType<Plugin>> {
  const { scanIndex, sweep, importSession, pushOne, planSync, importBatch, pushBatch, planArchive } = operations

  async function sync(kind: BatchKind, args: BatchFilter & { dryRun?: boolean }, context: ToolContext) {
    const config = kind === "push" ? await PCP.resolveConfig() : undefined
    const { index, planned } = await planSync(kind, args)
    if (args.dryRun) {
      await Index.save(index)
      const preview = { dryRun: true, pending: planned.length }
      const sessions = planned.slice(0, 40).map(summarize)
      if (config) return jsonResult(`${planned.length} sessions pending for PCP`, { ...preview, sessions })

      const byKind: Record<string, number> = {}
      for (const entry of planned) byKind[entry.kind] = (byKind[entry.kind] ?? 0) + 1
      return jsonResult(`${planned.length} sessions pending`, { ...preview, byKind, sessions })
    }

    const progress: BatchProgress = (done, total, counts, title) =>
      context.metadata({ title, metadata: { progress: done, total, ...counts } })
    const aborted = () => context.abort.aborted
    if (config) {
      const { tally, results } = await pushBatch(index, config, planned, progress, aborted)
      return jsonResult(`Pushed ${tally.pushed} sessions to PCP`, {
        planned: planned.length, ...tally, results: results.slice(0, 40),
      })
    }

    const { tally, failures } = await importBatch(index, planned, progress, aborted)
    return jsonResult(`Synced ${tally.imported + tally.merged + tally.branched} sessions`, {
      planned: planned.length, ...tally, failures: failures.slice(0, 20), index: Index.stats(index),
    })
  }

  return {
    /**
     * A finished session is the moment its transcript stops changing, which is
     * exactly when re-indexing is worth doing — and when opencode is idle
     * enough to afford it.
     */
    event: async ({ event }) => {
      if (!Registry.isEnabled(PLUGIN_ID)) return
      if (event.type !== "session.idle") return
      await sweep("idle")
    },
    tool: {
      session_scan: tool({
        description:
          "Rescan the Claude Code, Codex and dsh session stores on this device and refresh the session index. " +
          "Reports what was added, what grew since it was last imported, what was rewritten, and what disappeared. " +
          "This never writes to opencode's database — run session_import or session_sync_all to do that.",
        args: {},
        async execute() {
          const { device, index, scanned, diff } = await scanIndex()
          await Index.save(index)

          const counts = Index.stats(index)
          log("info", "scan complete", { total: counts.total, added: diff.added.length })

          return jsonResult(`Indexed ${counts.total} sessions`, {
            device: { id: device.id, hostname: device.hostname },
            scanned,
            // What this scan changed, kept separate from the index totals:
            // spreading `counts` over these silently replaced `missing`
            // with the index-wide figure, so the scan reported a number it
            // had not just measured.
            changed: {
              added: diff.added.length,
              grown: diff.grown.length,
              rewritten: diff.rewritten.length,
              unchanged: diff.unchanged.length,
              missing: diff.missing.length,
            },
            ...counts,
            pending: [...diff.added, ...diff.grown, ...diff.rewritten].slice(0, 25),
          })
        },
      }),

      session_search: tool({
        description:
          "Search the full text of every opencode session — both natively created ones and imported Claude Code, " +
          "Codex and dsh transcripts — for sessions whose conversation contains all the given terms. " +
          'Quote a phrase ("rate limit") to match it as a unit. Unlike session_list, which only matches titles ' +
          "and directories, this reads the message bodies. Results are ranked by how often a session matched.",
        args: {
          query: tool.schema.string().describe('Terms to find, all of which must appear. Use "quotes" for a phrase.'),
          project: tool.schema.string().optional().describe("Restrict to one project id (see session_projects)."),
          source: tool.schema
            .enum(["opencode", "claude", "codex", "dsh"])
            .optional()
            .describe("Restrict to one source; 'opencode' means natively created sessions."),
          limit: tool.schema.number().int().min(1).max(200).optional().describe("Max sessions (default 40)."),
        },
        async execute(args) {
          const terms = DB.parseQuery(args.query)
          if (terms.length === 0) throw new Error("Enter at least one term to search for")

          const hits = withDatabase("read", (db) => DB.search(db, args.query, {
            projectID: args.project,
            source: args.source,
            limit: args.limit,
          }))

          const title = hits.length ? `${hits.length} sessions match ${terms.map((t) => `"${t}"`).join(" + ")}` : "No matches"
          return jsonResult(title, {
            terms,
            matched: hits.length,
            sessions: hits.map((hit) => ({
              sessionID: hit.sessionID,
              title: hit.title,
              project: hit.projectName,
              projectID: hit.projectID,
              source: hit.source,
              matches: hit.matches,
              updated: sessionTime(hit.updated),
              directory: hit.directory || null,
              snippet: hit.snippet,
            })),
          })
        },
      }),

      session_list: tool({
        description:
          "List indexed sessions, newest first. Filter by source (claude, codex, dsh), by whether they have been " +
          "imported into opencode, or by a substring match on the title or directory.",
        args: {
          source: tool.schema.enum(["claude", "codex", "dsh"]).optional().describe("Restrict to one source store."),
          imported: tool.schema.boolean().optional().describe("true for imported only, false for not-yet-imported."),
          search: tool.schema.string().optional().describe("Case-insensitive substring of the title or directory."),
          limit: tool.schema.number().int().min(1).max(200).optional().describe("Max rows (default 30)."),
        },
        async execute(args) {
          const index = await Index.load()
          const needle = args.search?.toLowerCase() ?? ""

          const rows = Object.values(index.entries)
            .filter((entry) => (args.source ? entry.kind === args.source : true))
            .filter((entry) => (args.imported === undefined ? true : Boolean(entry.imported) === args.imported))
            // Both titles are searched: a Codex session is known to its user
            // by the name Codex shows, which is not the one derived from the
            // transcript.
            .filter((entry) =>
              needle
                ? `${entry.title} ${entry.sourceTitle ?? ""} ${entry.directory}`.toLowerCase().includes(needle)
                : true,
            )
            .sort((a, b) => b.modified - a.modified)

          const limit = args.limit ?? 30
          return jsonResult(`${rows.length} matching sessions`, {
            matched: rows.length, showing: Math.min(limit, rows.length), sessions: rows.slice(0, limit).map(summarize),
          })
        },
      }),

      session_read: tool({
        description:
          "Read the transcript of one indexed session by its key (as reported by session_list, e.g. 'codex:0199...'). " +
          "Returns normalised user/assistant turns without importing anything.",
        args: {
          key: tool.schema.string().describe("Session key from session_list."),
          limit: tool.schema.number().int().min(1).max(500).optional().describe("Max turns to return (default 40)."),
          offset: tool.schema.number().int().min(0).optional().describe("Turn offset to start from."),
        },
        async execute(args) {
          const index = await Index.load()
          const entry = index.entries[args.key]
          if (!entry) throw new Error(`Unknown session key: ${args.key}`)

          const turns = await readTurns(entry, LARGE_FILE_BYTES)
          const offset = args.offset ?? 0
          const limit = args.limit ?? 40

          return jsonResult(entry.title, {
            ...summarize(entry),
            totalTurns: turns.length,
            turns: turns.slice(offset, offset + limit).map((turn) => ({
              role: turn.role,
              text: turn.text.length > 4000 ? turn.text.slice(0, 4000) + "\n…[truncated]" : turn.text,
            })),
          })
        },
      }),

      session_import: tool({
        description:
          "Import one indexed session into opencode's database so it appears in the session picker. " +
          "A source that only grew since its last import merges its new turns into the existing session; " +
          "a source that was rewritten branches into a new session instead of overwriting.",
        args: {
          key: tool.schema.string().describe("Session key from session_list."),
          force: tool.schema.boolean().optional().describe("Re-import even if unchanged, creating a new session."),
        },
        async execute(args) {
          const { entry, result } = await importSession(args.key, args.force === true)
          return jsonResult(`${result.status}: ${entry.title}`, result)
        },
      }),

      pcp_resume: tool({
        description: "Read the explicitly selected PCP session's recorded turns as prior context for this conversation.",
        args: { key: tool.schema.string().describe("Full origin external key: device:kind:native-id") },
        async execute({ key }) {
          const config = await PCP.resolveConfig()
          const result = await resumeRemote({ baseUrl: config.baseURL, scopedToken: config.scopedToken }, key)
          return { title: `PCP history: ${result.sessionId}`, output: result.transcript }
        },
      }),
      pcp_status: tool({
        description: "Check PCP connectivity using the configured scoped token.",
        args: {},
        async execute() {
          const config = await PCP.resolveConfig()
          const result = await PCP.probe(config)
          return jsonResult("PCP connected", { baseURL: config.baseURL, tree: result })
        },
      }),

      pcp_push: tool({
        description: "Push one indexed external session to PCP. Retries are idempotent by device/kind/native session key.",
        args: {
          key: tool.schema.string().describe("Session key from session_list."),
          force: tool.schema.boolean().optional().describe("Replay every turn into a fresh remote cursor."),
        },
        async execute(args) {
          const config = await PCP.resolveConfig()
          const index = await Index.load()
          const entry = index.entries[args.key]
          if (!entry) throw new Error(`Unknown session key: ${args.key}`)

          const result = await pushOne(entry, config, args.force === true)
          await Index.save(index)

          return jsonResult(`${result.status}: ${entry.title}`, result)
        },
      }),

      session_export: tool({
        description:
          "Write indexed transcripts to a local .tar.gz archive: one JSON file per session holding its " +
          "descriptor and normalised turns, plus a manifest. Needs no server or database to read back, so " +
          "this is the destination to use for a backup or to move sessions onto a machine with nothing set up.",
        args: {
          file: tool.schema.string().optional().describe("Archive path. Omit for a timestamped file in the configured folder."),
          source: tool.schema.enum(["claude", "codex", "dsh"]).optional().describe("Restrict to one source store."),
          pendingOnly: tool.schema
            .boolean()
            .optional()
            .describe("Export only transcripts not yet imported at their current length (default false)."),
          limit: tool.schema.number().int().min(1).optional().describe("Max sessions to write."),
        },
        async execute(args, context) {
          const { file, planned } = await planArchive(args)
          const result = await Transfer.exportLocal(
            file,
            planned,
            (done, total) =>
              context.metadata({
                title: `Archiving history ${done}/${total}`,
                metadata: { progress: done, total },
              }),
            () => context.abort.aborted,
          )

          return jsonResult(`Wrote ${result.sessions} sessions to ${path.basename(result.file)}`, result)
        },
      }),

      pcp_sync: tool({
        description: "Push every indexed session whose transcript has not yet reached PCP, resuming from each session's remote cursor.",
        args: {
          dryRun: tool.schema.boolean().optional().describe("Report the plan without uploading."),
          limit: tool.schema.number().int().min(1).optional().describe("Max sessions to push this pass."),
        },
        execute: (args, context) => sync("push", args, context),
      }),

      session_sync_all: tool({
        description:
          "Scan every source store and import all pending sessions into opencode in one pass. " +
          "Use dryRun first to see the plan. Progress is written to the opencode log as it goes. " +
          "Filter by source or cap the count to keep the first run manageable.",
        args: {
          dryRun: tool.schema.boolean().optional().describe("Report the plan without writing (default false)."),
          source: tool.schema.enum(["claude", "codex", "dsh"]).optional().describe("Restrict to one source store."),
          limit: tool.schema.number().int().min(1).optional().describe("Max sessions to import this pass."),
        },
        execute: (args, context) => sync("import", args, context),
      }),

      session_projects: tool({
        description:
          "Group the indexed sessions into projects the way an import would, showing how sessions from different " +
          "devices and different directories merge. Projects are keyed by git remote when one is known, then by " +
          "root commit, then by directory name.",
        args: {
          resolve: tool.schema
            .boolean()
            .optional()
            .describe("Consult git for directories present on this device (slower, more accurate). Default true."),
        },
        async execute(args) {
          const index = await Index.load()
          const entries = Object.values(index.entries)

          type Group = {
            projectID: string
            source: string
            remote: string | null
            name: string
            sessions: number
            imported: number
            devices: Set<string>
            directories: Set<string>
          }
          const groups = new Map<string, Group>()

          // Learn every recorded remote first so sessions that ran in the same
          // directory without one still resolve to the same project.
          const resolver = Identity.createResolver({ consultGit: args.resolve !== false })
          await resolver.learn(entries)

          for (const entry of entries) {
            const identity = await resolver.identify(entry.directory)

            const group = groups.get(identity.projectID) ?? {
              projectID: identity.projectID,
              source: identity.source,
              remote: identity.remote,
              name: identity.name,
              sessions: 0,
              imported: 0,
              devices: new Set<string>(),
              directories: new Set<string>(),
            }
            group.sessions++
            if (entry.imported) group.imported++
            if (entry.device) group.devices.add(entry.device)
            if (entry.directory) group.directories.add(entry.directory)
            groups.set(identity.projectID, group)
          }

          const rows = [...groups.values()]
            .sort((a, b) => b.sessions - a.sessions)
            .map((group) => ({
              projectID: group.projectID,
              name: group.name,
              mergedBy: group.source,
              remote: group.remote,
              sessions: group.sessions,
              imported: group.imported,
              devices: [...group.devices],
              directories: [...group.directories],
            }))

          return jsonResult(`${rows.length} projects across ${entries.length} sessions`, {
            projects: rows.length,
            sessions: entries.length,
            mergedBy: rows.reduce<Record<string, number>>((acc, row) => {
              acc[row.mergedBy] = (acc[row.mergedBy] ?? 0) + 1
              return acc
            }, {}),
            multiDirectory: rows.filter((row) => row.directories.length > 1).length,
            multiDevice: rows.filter((row) => row.devices.length > 1).length,
            items: rows,
          })
        },
      }),

      session_register_projects: tool({
        description:
          "Make imported projects visible in the opencode desktop app. The desktop keeps its own project list in " +
          "opencode.global.dat rather than reading the database, so a project only appears once its worktree is " +
          "registered there. Adds every project that owns imported sessions; existing entries are left untouched. " +
          "Restart the desktop app afterwards to see them.",
        args: {
          dryRun: tool.schema.boolean().optional().describe("Report what would be added without writing."),
          onlyExisting: tool.schema
            .boolean()
            .optional()
            .describe("Skip worktrees that no longer exist on this device (default true)."),
          minSessions: tool.schema.number().int().min(1).optional().describe("Only register projects with at least this many sessions (default 1)."),
        },
        async execute(args) {
          type Project = { worktree: string; name: string | null; n: number }
          const rows = withDatabase("read", (db) =>
            db
              .prepare(
                `SELECT p.worktree AS worktree, p.name AS name, COUNT(s.id) AS n
                 FROM "project" p JOIN "session" s ON s.project_id = p.id
                 WHERE p.id != 'global'
                 GROUP BY p.id ORDER BY n DESC`,
              )
              .all() as Project[],
          )

          const minSessions = args.minSessions ?? 1
          const candidates = rows.filter((row) => row.n >= minSessions)

          // A worktree that no longer exists would show as a dead entry, so it
          // is skipped unless the caller asks for everything.
          const checkExists = args.onlyExisting !== false
          const live: typeof candidates = []
          const gone: typeof candidates = []
          for (const row of candidates) {
            if (!checkExists) {
              live.push(row)
              continue
            }
            try {
              await (await import("node:fs/promises")).access(row.worktree)
              live.push(row)
            } catch {
              gone.push(row)
            }
          }

          const already = new Set(
            (await Desktop.listProjects()).map((entry) => entry.worktree.replace(/\//g, "\\").toLowerCase()),
          )
          const pending = live.filter((row) => !already.has(Desktop.toNative(row.worktree).toLowerCase()))

          if (args.dryRun) {
            return jsonResult(`${pending.length} projects would be registered`, {
              dryRun: true,
              statePath: Desktop.globalStatePath(),
              alreadyRegistered: already.size,
              wouldAdd: pending.map((row) => ({ worktree: row.worktree, name: row.name, sessions: row.n })),
              skippedMissingWorktree: gone.map((row) => row.worktree),
            })
          }

          const result = await Desktop.registerProjects(live.map((row) => row.worktree))
          log("info", `registered ${result.added.length} desktop projects`, { total: result.total })

          return jsonResult(`Registered ${result.added.length} projects (${result.total} total)`, {
            ...result,
            skippedMissingWorktree: gone.map((row) => row.worktree),
            note: "Restart the opencode desktop app for these to appear.",
          })
        },
      }),

      session_status: tool({
        description:
          "Report the session index: where each source store lives, how many sessions each holds, how many have " +
          "been imported into opencode, and which entries have unresolved conflicts.",
        args: {},
        async execute() {
          const device = await localDevice()
          const index = await Index.load()
          const counts = Index.stats(index)
          const conflicts = Object.values(index.entries).filter((entry) => entry.conflict)

          const opencode = withDatabase("read", (db) => ({
            sessions: (db.prepare(`SELECT COUNT(*) c FROM "session"`).get() as { c: number }).c,
            projects: (db.prepare(`SELECT COUNT(*) c FROM "project"`).get() as { c: number }).c,
          }))

          return jsonResult(`${counts.imported}/${counts.total} imported`, {
            device: { id: device.id, hostname: device.hostname, platform: device.platform },
            knownDevices: index.devices ?? {},
            indexUpdatedAt: index.updatedAt ? new Date(index.updatedAt).toISOString() : null,
            ...counts,
            opencode,
            conflicts: conflicts.slice(0, 20).map(summarize),
          })
        },
      }),
    },
  }
}
