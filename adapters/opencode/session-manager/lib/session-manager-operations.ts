import { pushTranscript } from "./pcp-project-sync.ts"
import { runSessionBatch, type BatchProgress } from "./session-manager-batches.ts"
import {
  Index, DB, Identity, Registry, PCP, DirectorySync, LARGE_FILE_BYTES, readTurns, scanAll, localDevice,
  path, PLUGIN_ID, MAX_TURNS, RESCAN_INTERVAL_MS, EXPORT_DIR, normalize,
  type Logger, type IndexEntry,
} from "./session-manager-common.ts"

export function createSessionOperations(log: Logger, sweepState: { running: boolean; last: number; scheduled: boolean }, directory: string) {
  // Callers decide when to persist. Imports and pushes save their first
  // checkpoint together with the changes from the scan.
  async function scanIndex() {
    const device = await localDevice()
    const index = await Index.load()
    const scanned = await scanAll()
    const diff = Index.reconcile(index, scanned, device.id)
    return { device, index, scanned: scanned.length, diff }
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
  async function projectBacklog(projects: DB.ProjectRow[]) {
    const state = new Map<string, { pending: number; conflicts: number; imported: number }>()
    const byDirectory = new Map<string, string>()
    for (const project of projects) {
      state.set(project.id, { pending: 0, conflicts: 0, imported: 0 })
      for (const directory of [project.worktree, ...project.directories]) {
        if (directory) byDirectory.set(normalize(directory), project.id)
      }
    }

    const index = await Index.load().catch(() => null)
    if (!index) return state

    for (const entry of Object.values(index.entries)) {
      if (entry.missing) continue
      const projectID = entry.imported?.projectID ?? byDirectory.get(normalize(entry.directory))
      const counts = projectID ? state.get(projectID) : undefined
      if (!counts) continue

      if (entry.conflict) counts.conflicts++
      else if (entry.imported) counts.imported++
      else if (entry.emptyAt !== entry.fingerprint) counts.pending++
    }
    return state
  }

  /**
   * Build a resolver primed with every remote the index has seen.
   *
   * Sharing learned remotes across the whole index is what keeps sessions that
   * ran in one directory from splitting between a remote-keyed project and a
   * name-keyed one just because only some tools record the remote.
   */
  async function resolverFor(index: Index.Index) {
    const resolver = Identity.createResolver()
    await resolver.learn(Object.values(index.entries))
    return resolver
  }

  /** Index one source session into opencode, or merge/branch if already there. */
  async function importOne(
    entry: IndexEntry,
    resolver: ReturnType<typeof Identity.createResolver>,
    force: boolean,
  ) {
    const turns = (await readTurns(entry, LARGE_FILE_BYTES)).slice(0, MAX_TURNS)
    if (turns.length === 0) {
      // Remembered against this fingerprint, so a transcript that decodes to
      // nothing stops being re-read by every sync and stops counting as owed.
      // A later version of the same file has a new fingerprint and is retried.
      entry.emptyAt = entry.fingerprint
      return { key: entry.key, status: "empty" as const }
    }
    delete entry.emptyAt

    // The remote recorded in the transcript is what lets a session captured on
    // another device resolve onto the same project as its local counterparts.
    const target = await resolver.identify(entry.directory || directory)
    const db = DB.open()
    try {
      // Already imported and unchanged, unless the caller insists.
      if (entry.imported && !force && !entry.conflict && DB.sessionExists(db, entry.imported.sessionID)) {
        return { key: entry.key, status: "skipped" as const, sessionID: entry.imported.sessionID }
      }

      // Append-only growth merges the new tail into the existing session.
      if (entry.imported && entry.conflict === "grown" && DB.sessionExists(db, entry.imported.sessionID)) {
        const already = entry.imported.turns
        const tail = turns.slice(already)
        if (tail.length === 0) {
          entry.imported.fingerprint = entry.fingerprint
          delete entry.conflict
          return { key: entry.key, status: "up-to-date" as const, sessionID: entry.imported.sessionID }
        }
        const added = DB.appendTurns(db, {
          sessionID: entry.imported.sessionID,
          target,
          turns: tail,
          model: entry.model,
          source: entry.kind,
        })
        entry.imported.turns = turns.length
        entry.imported.fingerprint = entry.fingerprint
        delete entry.conflict
        log("info", `merged ${added} new turns into ${entry.imported.sessionID}`, { key: entry.key })
        return { key: entry.key, status: "merged" as const, sessionID: entry.imported.sessionID, added }
      }

      // Everything else (new, rewritten, or forced) becomes a fresh session.
      const branched = Boolean(entry.imported)
      const result = DB.importSession(db, {
        target,
        // The tool's own name when it has one: Codex writes a short summary
        // like "Debug slow Python extension load", which is far better than
        // the raw first prompt this otherwise falls back to. Both are kept —
        // `sourceTitle` below preserves the original regardless.
        title: entry.sourceTitle || entry.title,
        turns,
        created: entry.created,
        model: entry.model,
        source: entry.kind,
        sourceID: entry.nativeID,
        device: entry.device,
        branch: entry.branch,
        sourceTitle: entry.sourceTitle,
      })
      entry.imported = {
        sessionID: result.sessionID,
        projectID: result.projectID,
        projectSource: target.source,
        fingerprint: entry.fingerprint,
        turns: turns.length,
        importedAt: Date.now(),
        device: entry.device,
      }
      delete entry.conflict
      log("info", `imported ${entry.key} as ${result.sessionID}`, { turns: turns.length, project: target.projectID })
      return {
        key: entry.key,
        status: branched ? ("branched" as const) : ("imported" as const),
        sessionID: result.sessionID,
        projectID: result.projectID,
        projectSource: target.source,
        turns: turns.length,
      }
    } finally {
      db.close()
    }
  }

  /**
   * Push one indexed transcript to PCP, resuming from its remote cursor.
   *
   * The external key is what makes a retry idempotent: PCP returns the existing
   * remote session for a key it has already seen, so only the turns after the
   * cursor are uploaded. A source that shrank was rewritten under the same id,
   * which the append-only remote cannot represent — that needs an explicit
   * `force` replay rather than a silent partial upload.
   */
  async function pushOne(entry: IndexEntry, config: PCP.Config, force: boolean) {
    const turns = (await readTurns(entry, LARGE_FILE_BYTES)).slice(0, MAX_TURNS)
    const identity = await Identity.resolve({ directory: entry.directory, recordedRemote: entry.remote })
    const result = await pushTranscript(entry, config, turns, identity, force)
    if ('added' in result && (result.added ?? 0) > 0) log("info", `pushed ${result.added} turns of ${entry.key} to ${result.sessionID}`)
    return result
  }

  /** Indexed transcripts that opencode does not hold at their current length. */
  function pendingImports(index: Index.Index, source?: string) {
    return Object.values(index.entries)
      .filter((entry) => !entry.missing)
      .filter((entry) => (source ? entry.kind === source : true))
      // A transcript already found to decode to nothing at this exact
      // fingerprint owes nothing; re-reading it every pass only ever produces
      // the same verdict.
      .filter((entry) => entry.emptyAt !== entry.fingerprint)
      .filter((entry) => !entry.imported || entry.conflict)
      .sort((a, b) => b.modified - a.modified)
  }

  /** Indexed transcripts PCP does not hold at their current length. */
  function pendingPushes(index: Index.Index) {
    return Object.values(index.entries)
      .filter((entry) => !entry.missing)
      .filter((entry) => !entry.pcp || entry.pcp.fingerprint !== entry.fingerprint)
      .sort((a, b) => b.modified - a.modified)
  }

  async function importSession(key: string, force: boolean) {
    const index = await Index.load()
    const entry = index.entries[key]
    if (!entry) throw new Error(`Unknown session key: ${key}`)
    if (entry.missing) throw new Error(`Source file for ${key} no longer exists`)

    const result = await importOne(entry, await resolverFor(index), force)
    await Index.save(index)
    return { entry, result }
  }

  async function importBatch(index: Index.Index, planned: IndexEntry[], progress?: BatchProgress, aborted?: () => boolean) {
    const resolver = await resolverFor(index)
    const { tally, failures } = await runSessionBatch("import", planned, {
      run: entry => importOne(entry, resolver, false),
      save: () => Index.save(index),
      log, progress, aborted,
    })
    return { tally, failures }
  }

  async function pushBatch(index: Index.Index, config: PCP.Config, planned: IndexEntry[], progress?: BatchProgress, aborted?: () => boolean) {
    const { tally, results } = await runSessionBatch("push", planned, {
      run: entry => pushOne(entry, config, false),
      save: () => Index.save(index),
      log, progress, aborted,
    })
    return { tally, results }
  }

  // The panel and tools use the same archive plan. The host owns the archive
  // format and transfer, including the handling of retained source revisions.
  async function planArchive(options: { file?: string; pendingOnly?: boolean; source?: string; limit?: number } = {}) {
    const config = await PCP.resolveConfig()
    const { device, index } = await scanIndex()
    await Index.save(index)
    const candidates = options.pendingOnly
      ? pendingImports(index, options.source)
      : Object.values(index.entries)
        .filter(entry => !entry.missing && (!options.source || entry.kind === options.source))
        .sort((a, b) => b.modified - a.modified)
    const planned = options.limit ? candidates.slice(0, options.limit) : candidates
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")
    const file = options.file || path.join(config.exportDir || EXPORT_DIR, `sessions-${device.id}-${stamp}.tar.gz`)
    return { file, planned }
  }

  /**
   * Fold the source stores into the index without importing anything.
   *
   * Scanning is stat-and-head only, so it is cheap enough to run while
   * opencode is working; importing is not, and is left to an explicit request.
   */
  async function sweep(reason: string) {
    if (reason !== "manual" && (await DirectorySync.config()).mode === "directory") return null
    if (!Registry.isEnabled(PLUGIN_ID)) return null
    if (sweepState.running) return null

    // A scan asked for by hand, or the one on load, runs regardless of when
    // the last one happened; only the periodic sweep is paced. Without the
    // `load` exemption a second opencode window starting inside the interval
    // would come up with a stale index.
    const forced = reason === "manual" || reason === "load"
    const now = Date.now()
    if (!forced && now - sweepState.last < RESCAN_INTERVAL_MS) return null

    sweepState.running = true
    try {
      const { index, scanned, diff } = await scanIndex()
      await Index.save(index)
      sweepState.last = Date.now()

      const changed = diff.added.length + diff.grown.length + diff.rewritten.length
      // Only speak up when something moved; a quiet sweep every ten minutes
      // would bury the lines that matter.
      if (changed > 0 || reason === "manual") {
        log(
          "info",
          `${reason} scan: ${scanned} transcripts, ${diff.added.length} new, ` +
            `${diff.grown.length} grown, ${diff.rewritten.length} rewritten`,
        )
      }

      const counts = Index.stats(index)
      const pending = counts.total - counts.imported
      if (pending > 0 && changed > 0) {
        log("info", `${pending} transcripts are not yet imported — run session_sync_all to bring them in`)
      }
      return { scanned, ...diff }
    } catch (error) {
      log("warn", `scan failed: ${error instanceof Error ? error.message : String(error)}`)
      return null
    } finally {
      sweepState.running = false
    }
  }

  return {
    scanIndex, sweep, projectBacklog, importSession, pushOne, pendingImports, pendingPushes,
    importBatch, pushBatch, planArchive,
  }
}
