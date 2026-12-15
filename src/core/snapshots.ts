import fs from 'node:fs'
import path from 'node:path'
import type { HeaderIndex } from './headers.js'
import { writeFileAtomic } from './paths.js'

export interface SnapshotManifest {
  schemaVersion: number
  capturedAt: string
  appVersion: string | null
  scDllVersion: string | null
  chartArrayDataType: string | null
  headerHash: string
  symbols: Record<string, string[]>
}

export interface SnapshotSummary {
  id: string
  capturedAt: string
  appVersion: string | null
  scDllVersion: string | null
  chartArrayDataType: string | null
  headerHash: string
  symbolCount: number
}

export interface DiffChange {
  symbol: string
  before: string[]
  after: string[]
}

export interface VersionDiffResult {
  from: SnapshotSummary
  to: SnapshotSummary
  chartArrayDataTypeChanged: boolean
  addedCount: number
  removedCount: number
  changedCount: number
  added: Array<{ symbol: string; signatures: string[] }>
  removed: Array<{ symbol: string; signatures: string[] }>
  changed: DiffChange[]
  note: string
}

const SNAPSHOT_SCHEMA = 1

export function getSnapshotsDir(cacheDir: string): string {
  return path.join(cacheDir, 'snapshots')
}

export function buildSnapshotManifest(index: HeaderIndex): SnapshotManifest {
  const symbols: Record<string, string[]> = {}
  for (const [name, entries] of Object.entries(index.symbols)) {
    const sigs = Array.from(
      new Set(entries.map((e) => `${e.kind}|${e.parentPath}|${e.signature}`))
    ).sort()
    symbols[name] = sigs
  }
  return {
    schemaVersion: SNAPSHOT_SCHEMA,
    capturedAt: new Date().toISOString(),
    appVersion: index.appVersion,
    scDllVersion: index.scDllVersion,
    chartArrayDataType: index.chartArrayDataType,
    headerHash: index.headerHash,
    symbols,
  }
}

export function saveSnapshotIfNew(index: HeaderIndex, cacheDir: string): { id: string; saved: boolean } {
  const dir = getSnapshotsDir(cacheDir)
  fs.mkdirSync(dir, { recursive: true })
  const verPart = index.appVersion ?? index.scDllVersion ?? 'unknown'
  const id = `${verPart}-${index.headerHash.slice(0, 10)}`
  const filePath = path.join(dir, `${id}.json`)
  if (fs.existsSync(filePath)) return { id, saved: false }

  const manifest = buildSnapshotManifest(index)
  writeFileAtomic(filePath, JSON.stringify(manifest))
  return { id, saved: true }
}

export function listSnapshots(cacheDir: string): SnapshotSummary[] {
  const dir = getSnapshotsDir(cacheDir)
  if (!fs.existsSync(dir)) return []
  const out: SnapshotSummary[] = []
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.json')) continue
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as SnapshotManifest
      if (m.schemaVersion !== SNAPSHOT_SCHEMA || !m.symbols) continue
      out.push({
        id: file.slice(0, -5),
        capturedAt: m.capturedAt,
        appVersion: m.appVersion,
        scDllVersion: m.scDllVersion,
        chartArrayDataType: m.chartArrayDataType,
        headerHash: m.headerHash,
        symbolCount: Object.keys(m.symbols).length,
      })
    } catch {
      // ignore corrupt snapshot
    }
  }
  out.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
  return out
}

function loadSnapshot(cacheDir: string, idOrVersion: string): { id: string; manifest: SnapshotManifest } | null {
  const dir = getSnapshotsDir(cacheDir)
  if (!fs.existsSync(dir)) return null
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
  const match =
    files.find((f) => f === `${idOrVersion}.json`) ??
    files.find((f) => f.startsWith(`${idOrVersion}-`)) ??
    files.find((f) => f.includes(idOrVersion))
  if (!match) return null
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, match), 'utf8')) as SnapshotManifest
  return { id: match.slice(0, -5), manifest }
}

export function diffAcsilVersion(
  currentIndex: HeaderIndex,
  cacheDir: string,
  options?: { fromSnapshot?: string; limit?: number }
): { ok: true; diff: VersionDiffResult } | { ok: false; message: string; availableSnapshots: SnapshotSummary[] } {
  const currentSaved = saveSnapshotIfNew(currentIndex, cacheDir)
  const all = listSnapshots(cacheDir)

  let fromEntry: { id: string; manifest: SnapshotManifest } | null = null
  if (options?.fromSnapshot) {
    fromEntry = loadSnapshot(cacheDir, options.fromSnapshot)
    if (!fromEntry) {
      return {
        ok: false,
        message: `Snapshot "${options.fromSnapshot}" not found.`,
        availableSnapshots: all,
      }
    }
  } else {
    // Pick the most recent prior snapshot with a different headerHash
    const priors = all.filter((s) => s.headerHash !== currentIndex.headerHash)
    const latestPrior = priors[priors.length - 1]
    if (!latestPrior) {
      return {
        ok: false,
        message:
          `Only one header snapshot is recorded locally (${currentSaved.id}). ` +
          'When you next update Sierra Chart, run doctor or diff_acsil_version to see exact added, removed, and changed ACSIL declarations.',
        availableSnapshots: all,
      }
    }
    fromEntry = loadSnapshot(cacheDir, latestPrior.id)
  }

  if (!fromEntry) {
    return {
      ok: false,
      message: 'Could not load baseline snapshot.',
      availableSnapshots: all,
    }
  }

  const toManifest = buildSnapshotManifest(currentIndex)
  const fromSym = fromEntry.manifest.symbols
  const toSym = toManifest.symbols
  const limit = Math.min(Math.max(options?.limit ?? 40, 1), 150)

  const added: Array<{ symbol: string; signatures: string[] }> = []
  const removed: Array<{ symbol: string; signatures: string[] }> = []
  const changed: DiffChange[] = []

  const allKeys = new Set([...Object.keys(fromSym), ...Object.keys(toSym)])
  for (const key of Array.from(allKeys).sort()) {
    const a = fromSym[key]
    const b = toSym[key]
    if (!a && b) {
      added.push({ symbol: key, signatures: b })
    } else if (a && !b) {
      removed.push({ symbol: key, signatures: a })
    } else if (a && b && (a.length !== b.length || a.some((v, idx) => v !== b[idx]))) {
      changed.push({ symbol: key, before: a, after: b })
    }
  }

  const toSummary = (id: string, m: SnapshotManifest): SnapshotSummary => ({
    id,
    capturedAt: m.capturedAt,
    appVersion: m.appVersion,
    scDllVersion: m.scDllVersion,
    chartArrayDataType: m.chartArrayDataType,
    headerHash: m.headerHash,
    symbolCount: Object.keys(m.symbols).length,
  })

  return {
    ok: true,
    diff: {
      from: toSummary(fromEntry.id, fromEntry.manifest),
      to: toSummary(currentSaved.id, toManifest),
      chartArrayDataTypeChanged: fromEntry.manifest.chartArrayDataType !== toManifest.chartArrayDataType,
      addedCount: added.length,
      removedCount: removed.length,
      changedCount: changed.length,
      added: added.slice(0, limit),
      removed: removed.slice(0, limit),
      changed: changed.slice(0, limit),
      note: 'Symbol diff compares local header signatures by name; renamed identifiers appear as one removal and one addition.',
    },
  }
}
