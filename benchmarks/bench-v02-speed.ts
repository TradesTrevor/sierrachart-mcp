import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadRuntimeConfig } from '../src/core/config.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLI = path.join(ROOT, 'dist', 'cli.js')

function timeCli(args: string[], extraRoots?: string): { ms: number; bytes: number; out: string } {
  const t0 = performance.now()
  const out = execFileSync(process.execPath, [CLI, ...args], {
    env: {
      ...process.env,
      SIERRACHART_MCP_NO_UPDATE_CHECK: '1',
      ...(extraRoots ? { SIERRACHART_MCP_EXTRA_ROOTS: extraRoots } : {}),
    },
    encoding: 'utf8',
    windowsHide: true,
  })
  return { ms: Math.round(performance.now() - t0), bytes: out.length, out }
}

async function main() {
  const cfg = loadRuntimeConfig()
  if (!cfg.sierraDir) throw new Error('Sierra Chart not found locally.')

  // 1. CLI Lookup: 8 individual CLI calls (v0.1.0 pattern) vs 1 batched call (v0.2.0)
  const syms = [
    'GetTradeAccountData',
    'GetTradeStatisticsForSymbolV2',
    's_TradeStatistics',
    'GetStudyProfileInformation',
    's_StudyProfileInformation',
    'HMSToTime',
    's_GraphicsFont',
    'DrawRectangle',
  ]
  let singleTotalMs = 0
  let singleTotalBytes = 0
  for (const s of syms) {
    const r = timeCli(['lookup', s, '--limit', '3', '--json'])
    singleTotalMs += r.ms
    singleTotalBytes += r.bytes
  }
  const batchRes = timeCli(['lookup', '--queries', syms.join(','), '--limit', '3', '--json'])

  // 2. MSVC env cold (deleting msvc-env disk cache) vs warm disk-cached CLI compile_check_study
  const cacheSubDir = path.join(cfg.cacheDir, 'cache')
  if (fs.existsSync(cacheSubDir)) {
    for (const f of fs.readdirSync(cacheSubDir)) {
      if (f.startsWith('msvc-env-')) fs.unlinkSync(path.join(cacheSubDir, f))
    }
  }
  const sampleStudy = path.join(ROOT, 'benchmarks', 'runs', '2026-12-15-v2', 'mcp', '01-prop-guardrail-hud.cpp')
  const extra = path.dirname(sampleStudy)

  // v0.1.0 CLI pattern: cold vcvarsall + separate lint call
  const coldCheck = timeCli(['check', sampleStudy, '--no-lint', '--json'], extra)
  const separateLint = timeCli(['lint', sampleStudy, '--json'], extra)
  const v010CombinedMs = coldCheck.ms + separateLint.ms

  // v0.2.0 CLI pattern: warm disk-cached env + combined lint in 1 call (average of 3 runs)
  const warmRuns: number[] = []
  for (let i = 0; i < 3; ++i) {
    warmRuns.push(timeCli(['check', sampleStudy, '--json'], extra).ms)
  }
  const v020AvgMs = Math.round(warmRuns.reduce((a, b) => a + b, 0) / warmRuns.length)

  // 3. O(log N) binary-searched .scid time-slice on largest real .scid file in Data/ using explicit --start
  const dataDir = path.join(cfg.sierraDir, 'Data')
  const scids = fs
    .readdirSync(dataDir)
    .filter((f) => f.toLowerCase().endsWith('.scid'))
    .map((f) => ({ f, size: fs.statSync(path.join(dataDir, f)).size }))
    .sort((a, b) => b.size - a.size)

  let scidBench: Record<string, unknown> = { skipped: true }
  if (scids[0]) {
    const top = scids[0]
    const meta = JSON.parse(timeCli(['scid', top.f, '--json']).out) as { lastRecord?: { timestampUtc?: string } }
    const lastMs = meta.lastRecord?.timestampUtc ? Date.parse(meta.lastRecord.timestampUtc) : NaN
    const startIso = Number.isFinite(lastMs) ? new Date(lastMs - 2 * 3600 * 1000).toISOString() : undefined
    const sliceArgs = startIso
      ? ['scid', top.f, '--start', startIso, '--tail', '30', '--agg', '5', '--json']
      : ['scid', top.f, '--tail', '30', '--agg', '5', '--json']
    const slice = timeCli(sliceArgs)
    const parsedSlice = JSON.parse(slice.out) as { slice?: { barCount?: number; recordsScanned?: number } }
    scidBench = {
      file: top.f,
      fileSizeMB: Number((top.size / (1024 * 1024)).toFixed(1)),
      usedBinarySearchStartTime: Boolean(startIso),
      barsReturned: parsedSlice.slice?.barCount ?? 0,
      recordsScanned: parsedSlice.slice?.recordsScanned ?? 0,
      sliceLatencyMs: slice.ms,
      outputBytes: slice.bytes,
    }
  }

  // 4. TradeActivity binary decode + CrashDump MDMP parse + Chartbook dependencyHealth (guarded for fresh installs)
  let taBench: Record<string, unknown> = { skipped: true }
  const taDir = path.join(cfg.sierraDir, 'TradeActivityLogs')
  if (fs.existsSync(taDir) && fs.readdirSync(taDir).some((f) => f.toLowerCase().endsWith('.data'))) {
    const t = timeCli(['logs', '--source', 'trade-activity', '--limit', '20', '--json'])
    const parsed = JSON.parse(t.out) as { fillCount?: number; accountsRedacted?: boolean }
    taBench = { latencyMs: t.ms, outputBytes: t.bytes, fillCount: parsed.fillCount, accountsRedacted: parsed.accountsRedacted }
  }

  let crashBench: Record<string, unknown> = { skipped: true }
  const crDir = path.join(cfg.sierraDir, 'CrashReports')
  if (fs.existsSync(crDir) && fs.readdirSync(crDir).some((f) => f.toLowerCase().endsWith('.dmp'))) {
    const c = timeCli(['logs', '--source', 'crash', '--json'])
    const parsed = JSON.parse(c.out) as { memoryStreamsRead?: boolean; exceptionName?: string }
    crashBench = {
      latencyMs: c.ms,
      outputBytes: c.bytes,
      memoryStreamsRead: parsed.memoryStreamsRead,
      exceptionName: parsed.exceptionName,
    }
  }

  let chtBench: Record<string, unknown> = { skipped: true }
  const chtFiles = fs
    .readdirSync(dataDir)
    .filter((f) => f.toLowerCase().endsWith('.cht'))
    .map((f) => ({ f, size: fs.statSync(path.join(dataDir, f)).size }))
    .sort((a, b) => b.size - a.size)
  if (chtFiles[0]) {
    const c = timeCli(['chartbook', chtFiles[0].f, '--json'])
    const parsed = JSON.parse(c.out) as {
      dependencyHealth?: { dlls?: unknown[]; scidFiles?: unknown[]; missingDllCount?: number; staleDllCount?: number }
    }
    chtBench = {
      latencyMs: c.ms,
      outputBytes: c.bytes,
      dllsChecked: parsed.dependencyHealth?.dlls?.length ?? 0,
      scidsChecked: parsed.dependencyHealth?.scidFiles?.length ?? 0,
      missingDllCount: parsed.dependencyHealth?.missingDllCount ?? 0,
      staleDllCount: parsed.dependencyHealth?.staleDllCount ?? 0,
    }
  }

  console.log(
    JSON.stringify(
      {
        lookup8SymbolsCli: {
          v010SequentialCliCalls: 8,
          v010TotalMs: singleTotalMs,
          v010TotalBytes: singleTotalBytes,
          v020BatchCliCalls: 1,
          v020BatchMs: batchRes.ms,
          v020BatchBytes: batchRes.bytes,
          speedupX: Number((singleTotalMs / Math.max(1, batchRes.ms)).toFixed(2)),
        },
        compileAndLintOneStudyCli: {
          v010Calls: 2,
          v010ColdCheckPlusLintMs: v010CombinedMs,
          v020Calls: 1,
          v020WarmCombinedMs: v020AvgMs,
          warmRunsMs: warmRuns,
          savedMs: v010CombinedMs - v020AvgMs,
          speedupX: Number((v010CombinedMs / Math.max(1, v020AvgMs)).toFixed(2)),
        },
        scidBinarySearchSlice: scidBench,
        tradeActivityDecode: taBench,
        crashDumpTriage: crashBench,
        chartbookDependencyHealth: chtBench,
      },
      null,
      2
    )
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
