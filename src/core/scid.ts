import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { resolveSymbolPriceMultiplier } from './logs.js'
import { validateAndResolvePath } from './paths.js'

const SCID_HEADER_SIZE = 56
const SCID_RECORD_SIZE = 40
// Sierra SCDateTime epoch: 1899-12-30T00:00:00Z in Unix ms = -2209161600000
const SC_EPOCH_UNIX_MS = Date.UTC(1899, 11, 30, 0, 0, 0)
const MAX_CHT_INFLATE_BYTES = 32 * 1024 * 1024 // 32 MB zip-bomb cap

export interface ScidRecordSummary {
  timestampUtc: string
  isTickRecord: boolean
  open: number
  high: number
  low: number
  close: number
  numTrades: number
  totalVolume: number
  bidVolume: number
  askVolume: number
  note?: string
}

export interface ScidAggregatedBar {
  timestampUtc: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  bidVolume: number
  askVolume: number
  delta: number
  trades: number
}

export interface ScidSliceSummary {
  startTimeRequested: string | null
  endTimeRequested: string | null
  aggregateMinutes: number
  recordsScanned: number
  scanCapped: boolean
  barCount: number
  sessionHigh: number | null
  sessionLow: number | null
  totalVolume: number
  totalDelta: number
  vwap: number | null
  outOfOrderCount: number
  maxGapMinutes: number
  bars: ScidAggregatedBar[]
}

export interface ScidInspectResult {
  file: string
  resolvedPath: string
  fileSizeBytes: number
  fileSizeMB: number
  version: number
  headerSize: number
  recordSize: number
  recordCount: number
  priceMultiplier: number
  firstRecord: ScidRecordSummary | null
  lastRecord: ScidRecordSummary | null
  spanDays: number | null
  staleDays: number | null
  warnings: string[]
  slice?: ScidSliceSummary
}

export interface ScidDirectoryScan {
  dataDir: string
  totalFiles: number
  totalSizeMB: number
  staleOver30DaysCount: number
  staleOver30DaysMB: number
  largestFiles: Array<{
    file: string
    sizeMB: number
    modifiedUtc: string
    staleDays: number
  }>
}

function scMicrosToIso(micros: bigint): string {
  // Clamp unreasonable values safely
  const msBig = micros / 1000n
  const unixMs = Number(msBig) + SC_EPOCH_UNIX_MS
  if (!Number.isFinite(unixMs) || unixMs < Date.UTC(1970, 0, 1) || unixMs > Date.UTC(2100, 0, 1)) {
    return `invalid(${micros.toString()})`
  }
  return new Date(unixMs).toISOString()
}

function scaleScidPrice(raw: number, mult: number): number {
  return Number((mult === 1 ? raw : raw * mult).toFixed(6))
}

function parseScidRecord(buf: Buffer, priceMultiplier = 1): ScidRecordSummary {
  const rawMicros = buf.readBigInt64LE(0)
  const rawOpen = buf.readFloatLE(8)
  const rawHigh = buf.readFloatLE(12)
  const rawLow = buf.readFloatLE(16)
  const rawClose = buf.readFloatLE(20)
  const numTrades = buf.readUInt32LE(24)
  // In Sierra Chart 1-tick SCID files, Open is -1.999e37 sentinel (any numTrades) or 0 on 1-tick records
  const isTickRecord = rawOpen < -1e30 || (numTrades === 1 && rawOpen === 0)
  const close = scaleScidPrice(rawClose, priceMultiplier)
  return {
    timestampUtc: scMicrosToIso(rawMicros),
    isTickRecord,
    open: rawOpen < -1e30 ? close : scaleScidPrice(rawOpen, priceMultiplier),
    high: scaleScidPrice(rawHigh, priceMultiplier),
    low: scaleScidPrice(rawLow, priceMultiplier),
    close,
    numTrades,
    totalVolume: buf.readUInt32LE(28),
    bidVolume: buf.readUInt32LE(32),
    askVolume: buf.readUInt32LE(36),
    ...(isTickRecord ? { note: 'Tick record: High is Ask price and Low is Bid price in Sierra .scid format.' } : {}),
  }
}

function isoToScMicros(iso: string): bigint {
  const trimmed = iso.trim()
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    throw new Error(`Timestamp "${iso}" must include UTC "Z" or explicit timezone offset (e.g. 2026-12-15T14:30:00Z).`)
  }
  const ms = Date.parse(trimmed)
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid ISO timestamp "${iso}" (expected e.g. 2026-12-15T14:30:00Z).`)
  }
  return BigInt(Math.trunc(ms - SC_EPOCH_UNIX_MS)) * 1000n
}

/**
 * O(log N) binary search over fixed-40-byte SCID records to locate the first record >= targetMicros.
 */
function lowerBoundScidRecord(fd: number, headerSize: number, recordCount: number, targetMicros: bigint): number {
  let lo = 0
  let hi = recordCount
  const tsBuf = Buffer.alloc(8)
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    fs.readSync(fd, tsBuf, 0, 8, headerSize + mid * SCID_RECORD_SIZE)
    const cur = tsBuf.readBigInt64LE(0)
    if (cur < targetMicros) lo = mid + 1
    else hi = mid
  }
  return lo
}

function readScidTimeSlice(
  fd: number,
  headerSize: number,
  recordCount: number,
  options: { startTime?: string; endTime?: string; tailBars?: number; aggregateMinutes?: number },
  priceMultiplier = 1
): ScidSliceSummary {
  const aggMin = Math.min(Math.max(Math.floor(options.aggregateMinutes ?? 5), 1), 1440)
  const bucketMicros = BigInt(aggMin) * 60_000_000n
  const maxBars = Math.min(Math.max(Math.floor(options.tailBars ?? 30), 1), 120)
  const MAX_SCAN_RECORDS = 500_000

  let endIdx = recordCount
  if (options.endTime) {
    const endMicros = isoToScMicros(options.endTime)
    endIdx = lowerBoundScidRecord(fd, headerSize, recordCount, endMicros + 1n)
  }

  let startIdx: number
  let scanCapped = false
  let tailWindowClipped = false
  if (options.startTime) {
    const startMicros = isoToScMicros(options.startTime)
    startIdx = lowerBoundScidRecord(fd, headerSize, recordCount, startMicros)
    if (endIdx - startIdx > MAX_SCAN_RECORDS) {
      endIdx = startIdx + MAX_SCAN_RECORDS
      scanCapped = true
    }
  } else {
    // Estimate window from endIdx backwards (capped by MAX_SCAN_RECORDS)
    if (endIdx > MAX_SCAN_RECORDS) {
      startIdx = endIdx - MAX_SCAN_RECORDS
      scanCapped = true
      tailWindowClipped = true
    } else {
      startIdx = 0
    }
  }

  const totalToRead = Math.max(0, endIdx - startIdx)
  const CHUNK_RECS = 8192
  const chunkBuf = Buffer.alloc(CHUNK_RECS * SCID_RECORD_SIZE)

  const buckets = new Map<bigint, { bar: ScidAggregatedBar; pvSum: number }>()
  let prevMicros: bigint | null = null
  let outOfOrderCount = 0
  let maxGapMinutes = 0

  let readDone = 0
  while (readDone < totalToRead) {
    const batch = Math.min(CHUNK_RECS, totalToRead - readDone)
    const bytes = batch * SCID_RECORD_SIZE
    fs.readSync(fd, chunkBuf, 0, bytes, headerSize + (startIdx + readDone) * SCID_RECORD_SIZE)

    for (let i = 0; i < batch; ++i) {
      const off = i * SCID_RECORD_SIZE
      const micros = chunkBuf.readBigInt64LE(off)
      if (prevMicros !== null) {
        if (micros < prevMicros) outOfOrderCount += 1
        else {
          const gapMin = Number((micros - prevMicros) / 60_000_000n)
          if (gapMin > maxGapMinutes) maxGapMinutes = gapMin
        }
      }
      prevMicros = micros

      const rawOpen = chunkBuf.readFloatLE(off + 8)
      const high = chunkBuf.readFloatLE(off + 12)
      const low = chunkBuf.readFloatLE(off + 16)
      const close = chunkBuf.readFloatLE(off + 20)
      const numTrades = chunkBuf.readUInt32LE(off + 24)
      const vol = chunkBuf.readUInt32LE(off + 28)
      const bidVol = chunkBuf.readUInt32LE(off + 32)
      const askVol = chunkBuf.readUInt32LE(off + 36)

      // Handle 1-tick records and Sierra's -1.999e37 sentinel open regardless of numTrades
      const isTick = rawOpen < -1e30 || (numTrades === 1 && rawOpen === 0)
      const effClose = priceMultiplier === 1 ? close : close * priceMultiplier
      const effOpen = isTick ? effClose : (priceMultiplier === 1 ? rawOpen : rawOpen * priceMultiplier)
      const effHigh = isTick ? effClose : (priceMultiplier === 1 ? high : high * priceMultiplier)
      const effLow = isTick ? effClose : (priceMultiplier === 1 ? low : low * priceMultiplier)

      const bKey = (micros / bucketMicros) * bucketMicros
      const existing = buckets.get(bKey)
      if (!existing) {
        buckets.set(bKey, {
          bar: {
            timestampUtc: scMicrosToIso(bKey),
            open: Number(effOpen.toFixed(6)),
            high: Number(effHigh.toFixed(6)),
            low: Number(effLow.toFixed(6)),
            close: Number(effClose.toFixed(6)),
            volume: vol,
            bidVolume: bidVol,
            askVolume: askVol,
            delta: askVol - bidVol,
            trades: numTrades,
          },
          pvSum: effClose * vol,
        })
      } else {
        if (effHigh > existing.bar.high) existing.bar.high = Number(effHigh.toFixed(6))
        if (effLow < existing.bar.low) existing.bar.low = Number(effLow.toFixed(6))
        existing.bar.close = Number(effClose.toFixed(6))
        existing.bar.volume += vol
        existing.bar.bidVolume += bidVol
        existing.bar.askVolume += askVol
        existing.bar.delta += askVol - bidVol
        existing.bar.trades += numTrades
        existing.pvSum += effClose * vol
      }
    }
    readDone += batch
  }

  const sortedEntries = Array.from(buckets.entries()).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  // Drop the leading partial bucket when a tail scan was clipped mid-bucket at MAX_SCAN_RECORDS
  if (tailWindowClipped && sortedEntries.length > 1) {
    sortedEntries.shift()
  }
  const selected = options.startTime ? sortedEntries.slice(0, maxBars) : sortedEntries.slice(-maxBars)
  const bars = selected.map(([, entry]) => entry.bar)

  // Compute summary stats strictly over the returned bars so totals always match `bars`
  let sessionHigh: number | null = null
  let sessionLow: number | null = null
  let totalVolume = 0
  let totalDelta = 0
  let pvSum = 0
  for (const [, entry] of selected) {
    if (sessionHigh === null || entry.bar.high > sessionHigh) sessionHigh = entry.bar.high
    if (sessionLow === null || entry.bar.low < sessionLow) sessionLow = entry.bar.low
    totalVolume += entry.bar.volume
    totalDelta += entry.bar.delta
    pvSum += entry.pvSum
  }

  return {
    startTimeRequested: options.startTime ?? null,
    endTimeRequested: options.endTime ?? null,
    aggregateMinutes: aggMin,
    recordsScanned: totalToRead,
    scanCapped,
    barCount: bars.length,
    sessionHigh: sessionHigh !== null ? Number(sessionHigh.toFixed(6)) : null,
    sessionLow: sessionLow !== null ? Number(sessionLow.toFixed(6)) : null,
    totalVolume,
    totalDelta,
    vwap: totalVolume > 0 ? Number((pvSum / totalVolume).toFixed(6)) : null,
    outOfOrderCount,
    maxGapMinutes,
    bars,
  }
}

export function inspectScidFile(
  rawPath: string,
  allowedRoots: string[],
  sliceOptions?: { startTime?: string; endTime?: string; tailBars?: number; aggregateMinutes?: number },
  sierraRootDir?: string
): ScidInspectResult {
  const resolvedPath = validateAndResolvePath(rawPath, {
    allowedRoots,
    allowedExtensions: ['.scid'],
  })
  const symbolStem = path.basename(resolvedPath, path.extname(resolvedPath))
  const priceMultiplier = resolveSymbolPriceMultiplier(sierraRootDir, symbolStem)

  const fd = fs.openSync(resolvedPath, 'r')
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) throw new Error(`Not a file: ${resolvedPath}`)
    if (stat.size < SCID_HEADER_SIZE) {
      throw new Error(`File too small to be a valid .scid file (${stat.size} bytes).`)
    }

    const header = Buffer.alloc(SCID_HEADER_SIZE)
    fs.readSync(fd, header, 0, SCID_HEADER_SIZE, 0)
    const magic = header.subarray(0, 4).toString('ascii')
    if (magic !== 'SCID') {
      throw new Error(`Invalid .scid magic bytes "${magic}" (expected "SCID").`)
    }

    const headerSize = header.readUInt32LE(4)
    const recordSize = header.readUInt32LE(8)
    const version = header.readUInt16LE(12)
    const warnings: string[] = []

    if (headerSize !== SCID_HEADER_SIZE) {
      warnings.push(`Unexpected headerSize=${headerSize} (standard is ${SCID_HEADER_SIZE}).`)
    }
    if (recordSize !== SCID_RECORD_SIZE) {
      warnings.push(`Unexpected recordSize=${recordSize} (standard is ${SCID_RECORD_SIZE}).`)
    }

    const dataBytes = Math.max(0, stat.size - headerSize)
    const recordCount = recordSize > 0 ? Math.floor(dataBytes / recordSize) : 0
    if (recordSize > 0 && dataBytes % recordSize !== 0) {
      warnings.push(`Trailing ${dataBytes % recordSize} partial bytes at end of file (possible incomplete write).`)
    }

    let firstRecord: ScidRecordSummary | null = null
    let lastRecord: ScidRecordSummary | null = null

    if (recordCount > 0 && recordSize === SCID_RECORD_SIZE) {
      const recBuf = Buffer.alloc(SCID_RECORD_SIZE)
      fs.readSync(fd, recBuf, 0, SCID_RECORD_SIZE, headerSize)
      firstRecord = parseScidRecord(recBuf, priceMultiplier)

      if (recordCount === 1) {
        lastRecord = firstRecord
      } else {
        const lastOffset = headerSize + (recordCount - 1) * SCID_RECORD_SIZE
        fs.readSync(fd, recBuf, 0, SCID_RECORD_SIZE, lastOffset)
        lastRecord = parseScidRecord(recBuf, priceMultiplier)
      }
    }

    let spanDays: number | null = null
    let staleDays: number | null = null
    if (firstRecord && lastRecord && !firstRecord.timestampUtc.startsWith('invalid') && !lastRecord.timestampUtc.startsWith('invalid')) {
      const firstMs = Date.parse(firstRecord.timestampUtc)
      const lastMs = Date.parse(lastRecord.timestampUtc)
      spanDays = Number(((lastMs - firstMs) / 86400000).toFixed(1))
      staleDays = Number(((Date.now() - lastMs) / 86400000).toFixed(1))
    }

    const fileSizeMB = Number((stat.size / (1024 * 1024)).toFixed(2))
    if (fileSizeMB > 500) {
      warnings.push(`Large .scid file (${fileSizeMB} MB) can slow chart loads and replay startup.`)
    }
    if (staleDays !== null && staleDays > 30) {
      warnings.push(`Last record is ${staleDays} days old (stale contract or unused symbol).`)
    }

    let slice: ScidSliceSummary | undefined
    const wantsSlice = Boolean(
      sliceOptions &&
        (sliceOptions.startTime ||
          sliceOptions.endTime ||
          sliceOptions.tailBars !== undefined ||
          sliceOptions.aggregateMinutes !== undefined)
    )
    if (wantsSlice && recordCount > 0 && recordSize === SCID_RECORD_SIZE) {
      slice = readScidTimeSlice(fd, headerSize, recordCount, sliceOptions!, priceMultiplier)
    }

    return {
      file: path.basename(resolvedPath),
      resolvedPath,
      fileSizeBytes: stat.size,
      fileSizeMB,
      version,
      headerSize,
      recordSize,
      recordCount,
      priceMultiplier,
      firstRecord,
      lastRecord,
      spanDays,
      staleDays,
      warnings,
      ...(slice ? { slice } : {}),
    }
  } finally {
    fs.closeSync(fd)
  }
}

export function scanScidDirectory(dataDir: string, limit = 15): ScidDirectoryScan {
  if (!fs.existsSync(dataDir)) {
    throw new Error(`Sierra Data directory not found: ${dataDir}`)
  }
  const files: Array<{ file: string; sizeBytes: number; mtimeMs: number }> = []
  let totalBytes = 0
  let staleCount = 0
  let staleBytes = 0
  const now = Date.now()
  const thirtyDaysMs = 30 * 86400000

  for (const entry of fs.readdirSync(dataDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.scid')) continue
    try {
      const st = fs.statSync(path.join(dataDir, entry.name))
      totalBytes += st.size
      const ageMs = now - st.mtimeMs
      if (ageMs > thirtyDaysMs) {
        staleCount += 1
        staleBytes += st.size
      }
      files.push({ file: entry.name, sizeBytes: st.size, mtimeMs: st.mtimeMs })
    } catch {
      // ignore unreadable entry
    }
  }

  files.sort((a, b) => b.sizeBytes - a.sizeBytes)
  const cap = Math.min(Math.max(limit, 1), 40)

  return {
    dataDir,
    totalFiles: files.length,
    totalSizeMB: Number((totalBytes / (1024 * 1024)).toFixed(2)),
    staleOver30DaysCount: staleCount,
    staleOver30DaysMB: Number((staleBytes / (1024 * 1024)).toFixed(2)),
    largestFiles: files.slice(0, cap).map((f) => ({
      file: f.file,
      sizeMB: Number((f.sizeBytes / (1024 * 1024)).toFixed(2)),
      modifiedUtc: new Date(f.mtimeMs).toISOString(),
      staleDays: Number(((now - f.mtimeMs) / 86400000).toFixed(1)),
    })),
  }
}

export interface ChartbookDllHealth {
  dll: string
  existsInDataDir: boolean
  matchingCpp: string | null
  staleBuild: boolean
  dllModifiedUtc: string | null
  cppModifiedUtc: string | null
}

export interface ChartbookScidHealth {
  file: string
  existsInDataDir: boolean
  sizeMB: number | null
  staleDays: number | null
}

export interface ChartbookInspectResult {
  file: string
  resolvedPath: string
  confidence: 'heuristic'
  compressed: boolean
  compressedBytes: number
  decompressedBytes: number
  detectedSymbols: string[]
  detectedCustomDlls: string[]
  detectedStudyFunctions: string[]
  detectedChartNames: string[]
  dependencyHealth?: {
    dlls: ChartbookDllHealth[]
    missingDllCount: number
    staleDllCount: number
    scidFiles: ChartbookScidHealth[]
    missingScidCount: number
    bloatedOrStaleScidCount: number
  }
  cannot_guarantee: string[]
}

/**
 * Read-only heuristic inspector for Sierra Chart .Cht chartbooks.
 * Never writes or modifies chartbooks; strictly caps zlib decompression to prevent zip bombs.
 * Optionally cross-checks detected DLLs and .scid files against local Data/ and ACS_Source/.
 */
export function inspectChartbook(
  rawPath: string,
  allowedRoots: string[],
  healthDirs?: { dataDir: string; acsSourceDir: string }
): ChartbookInspectResult {
  const resolvedPath = validateAndResolvePath(rawPath, {
    allowedRoots,
    allowedExtensions: ['.cht'],
  })

  const fd = fs.openSync(resolvedPath, 'r')
  let raw: Buffer
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) throw new Error(`Not a file: ${resolvedPath}`)
    if (stat.size > 24 * 1024 * 1024) {
      throw new Error(`Chartbook exceeds 24 MB safety limit (${stat.size} bytes).`)
    }
    raw = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < stat.size) {
      const n = fs.readSync(fd, raw, offset, stat.size - offset, offset)
      if (n <= 0) break
      offset += n
    }
  } finally {
    fs.closeSync(fd)
  }

  let payload = raw
  let compressed = false
  // Sierra .Cht files commonly begin with ASCII "ZLib\0" followed by a zlib stream
  const zlibMagicIdx = raw.indexOf(Buffer.from('ZLib\0', 'ascii'))
  if (zlibMagicIdx >= 0 && zlibMagicIdx < 32) {
    const start = zlibMagicIdx + 5
    // Find zlib header byte 0x78 (common deflate CMF) within first 16 bytes after ZLib\0
    let streamStart = start
    for (let i = start; i < Math.min(raw.length - 1, start + 16); ++i) {
      if (raw[i] === 0x78 && (raw[i + 1] === 0x01 || raw[i + 1] === 0x5e || raw[i + 1] === 0x9c || raw[i + 1] === 0xda)) {
        streamStart = i
        break
      }
    }
    try {
      payload = zlib.inflateSync(raw.subarray(streamStart), { maxOutputLength: MAX_CHT_INFLATE_BYTES })
      compressed = true
    } catch (err) {
      throw new Error(
        `Failed to inflate chartbook zlib stream (safety cap 32 MB): ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  // Extract printable ASCII runs for heuristic inspection
  const ascii = payload.toString('latin1')
  const dllSet = new Set<string>()
  const scsfSet = new Set<string>()
  const symSet = new Set<string>()
  const chartNameSet = new Set<string>()

  const BUILTIN_CHT_DLL_STEMS = new Set([
    'sierrachartstudies',
    'sierrachartstudies_64',
    'usercontributedstudies',
    'usercontributedstudies_64',
  ])

  // 1. Explicit `.dll` strings (used in older chartbooks or synthetic fixtures)
  const dllRe = /(?<![A-Za-z0-9_])([A-Za-z0-9_.\-]{2,60}\.dll)(?![A-Za-z0-9_])/gi
  for (const m of ascii.matchAll(dllRe)) {
    const name = m[1]!.trim()
    const baseStem = name.replace(/\.dll$/i, '').toLowerCase()
    if (!/^kernel32|user32|gdi32|ntdll|msvcp|vcruntime/i.test(name) && !BUILTIN_CHT_DLL_STEMS.has(baseStem)) {
      dllSet.add(name)
    }
    if (dllSet.size >= 100) break
  }

  // 2. Real Sierra .Cht format stores custom studies as length-prefixed `<DllStem>.scsf_<FuncName>` TLV strings
  //    immediately followed by the next TLV tag (e.g. `S\xC3\x00\x00`). Use the 4-byte uint32 length prefix when present
  //    so we never swallow the trailing `S` tag byte and accurately detect missing custom DLLs.
  const dotScsfRe = /([A-Za-z0-9_.\-]{2,80})\.(scsf_[A-Za-z_][A-Za-z0-9_]{2,80})/g
  for (const m of ascii.matchAll(dotScsfRe)) {
    const matchIdx = m.index ?? -1
    let fullToken = m[0]!
    if (matchIdx >= 4) {
      const tlvLen = payload.readUInt32LE(matchIdx - 4)
      if (tlvLen >= 8 && tlvLen <= fullToken.length && matchIdx + tlvLen <= payload.length) {
        fullToken = payload.subarray(matchIdx, matchIdx + tlvLen).toString('latin1')
      }
    }
    // Strip trailing `S` if followed directly by Sierra's next TLV header `\xC3\x00\x00`
    if (matchIdx >= 0 && matchIdx + fullToken.length + 3 <= payload.length) {
      const endPos = matchIdx + fullToken.length
      if (
        fullToken.endsWith('S') &&
        payload[endPos] === 0xc3 &&
        payload[endPos + 1] === 0x00 &&
        payload[endPos + 2] === 0x00
      ) {
        fullToken = fullToken.slice(0, -1)
      }
    }
    const dotPos = fullToken.indexOf('.scsf_')
    if (dotPos > 0) {
      const dllStem = fullToken.slice(0, dotPos)
      const fnName = fullToken.slice(dotPos + 1)
      if (scsfSet.size < 100) scsfSet.add(fnName)
      if (!BUILTIN_CHT_DLL_STEMS.has(dllStem.toLowerCase()) && dllSet.size < 100) {
        const dllFile = /_64$/i.test(dllStem) ? `${dllStem}.dll` : `${dllStem}_64.dll`
        dllSet.add(dllFile)
      }
    }
  }

  // Fallback for standalone `scsf_` mentions not prefixed by `<DllStem>.`
  if (scsfSet.size === 0) {
    const scsfRe = /\b(scsf_[A-Za-z_][A-Za-z0-9_]{2,80})\b/g
    for (const m of ascii.matchAll(scsfRe)) {
      let fnName = m[1]!
      const matchIdx = m.index ?? -1
      if (matchIdx >= 0 && matchIdx + fnName.length + 3 <= payload.length) {
        const endPos = matchIdx + fnName.length
        if (fnName.endsWith('S') && payload[endPos] === 0xc3 && payload[endPos + 1] === 0x00 && payload[endPos + 2] === 0x00) {
          fnName = fnName.slice(0, -1)
        }
      }
      scsfSet.add(fnName)
      if (scsfSet.size >= 100) break
    }
  }

  // Common Sierra futures/equity symbol patterns (e.g. ESH26-CME, NQZ25-CME, @ES#, VIX, SPY)
  const symRe = /\b([A-Z]{1,4}[FGHJKMNQUVXZ]\d{1,2}(?:[-.][A-Z0-9]+(?:\.[A-Z0-9]+)*)?|@[A-Z]{1,4}#|\$[A-Z]{2,6})\b/g
  for (const m of ascii.matchAll(symRe)) {
    const cleanSym = m[1]!.replace(/\.+$/, '')
    if (cleanSym) symSet.add(cleanSym)
    if (symSet.size >= 40) break
  }

  // Chart data files (.scid / .dly) - allow dots (e.g. ESH7.CME.scid) and do not require trailing \b (TLV byte follows)
  const dataFileRe = /([A-Za-z0-9_\-@#$.]{1,80}\.(?:scid|dly))/gi
  for (const m of ascii.matchAll(dataFileRe)) {
    const rawName = m[1]!.replace(/^.*[\\/]/, '')
    if (rawName.length >= 6 && !/^\./.test(rawName)) {
      chartNameSet.add(rawName)
    }
    if (chartNameSet.size >= 40) break
  }

  const detectedCustomDlls = Array.from(dllSet).sort()
  const detectedChartNames = Array.from(chartNameSet).sort()

  let dependencyHealth: ChartbookInspectResult['dependencyHealth']
  if (healthDirs) {
    const now = Date.now()
    const dlls: ChartbookDllHealth[] = detectedCustomDlls.map((dll) => {
      const dllFull = path.join(healthDirs.dataDir, dll)
      let dllStat: fs.Stats | null = null
      try {
        if (fs.existsSync(dllFull)) dllStat = fs.statSync(dllFull)
      } catch {
        dllStat = null
      }
      const exists = dllStat !== null
      const stem = dll.replace(/_64\.dll$/i, '').replace(/\.dll$/i, '')
      const cppName = `${stem}.cpp`
      const cppFull = path.join(healthDirs.acsSourceDir, cppName)
      let cppStat: fs.Stats | null = null
      try {
        if (fs.existsSync(cppFull)) cppStat = fs.statSync(cppFull)
      } catch {
        cppStat = null
      }
      const cppExists = cppStat !== null
      const staleBuild = Boolean(dllStat && cppStat && cppStat.mtimeMs > dllStat.mtimeMs + 2000)
      return {
        dll,
        existsInDataDir: exists,
        matchingCpp: cppExists ? cppName : null,
        staleBuild,
        dllModifiedUtc: dllStat ? new Date(dllStat.mtimeMs).toISOString() : null,
        cppModifiedUtc: cppStat ? new Date(cppStat.mtimeMs).toISOString() : null,
      }
    })

    const scidFiles: ChartbookScidHealth[] = detectedChartNames
      .filter((n) => n.toLowerCase().endsWith('.scid'))
      .map((f) => {
        const full = path.join(healthDirs.dataDir, f)
        try {
          if (!fs.existsSync(full)) {
            return { file: f, existsInDataDir: false, sizeMB: null, staleDays: null }
          }
          const st = fs.statSync(full)
          return {
            file: f,
            existsInDataDir: true,
            sizeMB: Number((st.size / (1024 * 1024)).toFixed(2)),
            staleDays: Number(((now - st.mtimeMs) / 86400000).toFixed(1)),
          }
        } catch {
          return { file: f, existsInDataDir: false, sizeMB: null, staleDays: null }
        }
      })

    dependencyHealth = {
      dlls,
      missingDllCount: dlls.filter((d) => !d.existsInDataDir).length,
      staleDllCount: dlls.filter((d) => d.staleBuild).length,
      scidFiles,
      missingScidCount: scidFiles.filter((s) => !s.existsInDataDir).length,
      bloatedOrStaleScidCount: scidFiles.filter(
        (s) => s.existsInDataDir && ((s.sizeMB ?? 0) > 2048 || (s.staleDays ?? 0) > 30)
      ).length,
    }
  }

  return {
    file: path.basename(resolvedPath),
    resolvedPath,
    confidence: 'heuristic',
    compressed,
    compressedBytes: raw.length,
    decompressedBytes: payload.length,
    detectedSymbols: Array.from(symSet).sort(),
    detectedCustomDlls,
    detectedStudyFunctions: Array.from(scsfSet).sort(),
    detectedChartNames,
    ...(dependencyHealth ? { dependencyHealth } : {}),
    cannot_guarantee: [
      'Chartbook binary layout is proprietary and changes across Sierra Chart versions.',
      'Cannot reliably distinguish hidden, disabled, or orphaned studies from active ones.',
      'Cannot guarantee exact study input values, chart numbers, or chart-link bindings.',
      'Read-only inspection only; never edit .Cht files outside Sierra Chart.',
    ],
  }
}
