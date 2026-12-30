import type { IndexEntry, Logger } from "./session-manager-common.ts"

export type BatchKind = "import" | "push"
export type BatchFilter = { source?: string; limit?: number }
export type BatchProgress = (done: number, total: number, tally: Record<string, number>, title: string) => void

export function needsPush(entry: IndexEntry) {
  return !entry.missing && (!entry.pcp || entry.pcp.fingerprint !== entry.fingerprint)
}

// The local import and PCP upload cursors are independent. Full archives
// include every available source, even a previously empty transcript.
export function selectSessions(kind: BatchKind | "archive", entries: IndexEntry[], { source, limit }: BatchFilter = {}) {
  const selected = entries.filter(entry => {
    if (kind === "push") return needsPush(entry)
    if (entry.missing || (source && entry.kind !== source)) return false
    if (kind === "archive") return true
    // A transcript already found to decode to nothing at this exact
    // fingerprint owes nothing. A changed fingerprint deserves another try.
    return entry.emptyAt !== entry.fingerprint && (!entry.imported || entry.conflict)
  })
  selected.sort((a, b) => b.modified - a.modified)
  return limit ? selected.slice(0, limit) : selected
}

type BatchOptions = {
  run: (entry: IndexEntry) => Promise<{ key: string; status: string }>
  save: () => Promise<void>
  log: Logger
  progress?: BatchProgress
  aborted?: () => boolean
}

// Both destinations resume from the same index. Save every twenty attempts,
// including failures, and save the final partial batch even after cancellation.
export async function runSessionBatch(kind: BatchKind, planned: IndexEntry[], options: BatchOptions) {
  const { run, save, log, progress, aborted } = options
  const importing = kind === "import"
  const tally: Record<string, number> = importing
    ? { imported: 0, merged: 0, branched: 0, skipped: 0, empty: 0, failed: 0 }
    : { pushed: 0, "up-to-date": 0, empty: 0, failed: 0 }
  const failures: Array<{ key: string; error: string }> = []
  const results: Array<Record<string, unknown>> = []

  for (const [position, entry] of planned.entries()) {
    if (aborted?.()) break
    const done = position + 1
    progress?.(done, planned.length, tally, `${importing ? "Importing" : "Pushing"} ${done}/${planned.length}: ${entry.title.slice(0, 60)}`)
    try {
      const result = await run(entry)
      // A local merge with no new turns counts as skipped. The PCP report
      // exposes the remote cursor status and the full per-session result.
      const status = importing && result.status === "up-to-date" ? "skipped" : result.status
      tally[status] = (tally[status] ?? 0) + 1
      if (!importing) results.push(result)
    } catch (error) {
      tally.failed++
      const message = error instanceof Error ? error.message : String(error)
      const failure = { key: entry.key, error: message }
      if (importing) failures.push(failure)
      else results.push({ key: entry.key, status: "failed", error: message })
      log("warn", `${importing ? "import" : "PCP push"} failed for ${entry.key}: ${message}`)
    }
    if (done % 20 === 0) await save()
  }
  await save()
  log("info", importing ? "sync complete" : "PCP sync complete", { ...tally })
  return { tally, failures, results }
}
