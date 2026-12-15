import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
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

export interface ScidInspectResult {
  file: string
  resolvedPath: string
  fileSizeBytes: number
  fileSizeMB: number
  version: number
  headerSize: number
  recordSize: number
  recordCount: number
  firstRecord: ScidRecordSummary | null
  lastRecord: ScidRecordSummary | null
  spanDays: number | null
  staleDays: number | null
  warnings: string[]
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

function parseScidRecord(buf: Buffer): ScidRecordSummary {
  const rawMicros = buf.readBigInt64LE(0)
  const open = Number(buf.readFloatLE(8).toFixed(6))
  const high = Number(buf.readFloatLE(12).toFixed(6))
  const low = Number(buf.readFloatLE(16).toFixed(6))
  const close = Number(buf.readFloatLE(20).toFixed(6))
  const numTrades = buf.readUInt32LE(24)
  // In Sierra Chart 1-tick SCID files, Open is commonly 0 (or -1.999e37 sentinel) while High=Ask and Low=Bid
  const isTickRecord = numTrades === 1 && (open === 0 || open < -1e30)
  return {
    timestampUtc: scMicrosToIso(rawMicros),
    isTickRecord,
    open,
    high,
    low,
    close,
    numTrades,
    totalVolume: buf.readUInt32LE(28),
    bidVolume: buf.readUInt32LE(32),
    askVolume: buf.readUInt32LE(36),
    ...(isTickRecord ? { note: 'Tick record: High is Ask price and Low is Bid price in Sierra .scid format.' } : {}),
  }
}

export function inspectScidFile(
  rawPath: string,
  allowedRoots: string[]
): ScidInspectResult {
  const resolvedPath = validateAndResolvePath(rawPath, {
    allowedRoots,
    allowedExtensions: ['.scid'],
  })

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
      firstRecord = parseScidRecord(recBuf)

      if (recordCount === 1) {
        lastRecord = firstRecord
      } else {
        const lastOffset = headerSize + (recordCount - 1) * SCID_RECORD_SIZE
        fs.readSync(fd, recBuf, 0, SCID_RECORD_SIZE, lastOffset)
        lastRecord = parseScidRecord(recBuf)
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

    return {
      file: path.basename(resolvedPath),
      resolvedPath,
      fileSizeBytes: stat.size,
      fileSizeMB,
      version,
      headerSize,
      recordSize,
      recordCount,
      firstRecord,
      lastRecord,
      spanDays,
      staleDays,
      warnings,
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
  cannot_guarantee: string[]
}

/**
 * Read-only heuristic inspector for Sierra Chart .Cht chartbooks.
 * Never writes or modifies chartbooks; strictly caps zlib decompression to prevent zip bombs.
 */
export function inspectChartbook(rawPath: string, allowedRoots: string[]): ChartbookInspectResult {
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

  const dllRe = /(?<![A-Za-z0-9_])([A-Za-z0-9_.\-]{2,60}\.dll)\b/gi
  for (const m of ascii.matchAll(dllRe)) {
    const name = m[1]!.trim()
    if (!/^kernel32|user32|gdi32|ntdll|msvcp|vcruntime/i.test(name)) dllSet.add(name)
    if (dllSet.size >= 100) break
  }

  const scsfRe = /\b(scsf_[A-Za-z_][A-Za-z0-9_]{2,80})\b/g
  for (const m of ascii.matchAll(scsfRe)) {
    scsfSet.add(m[1]!)
    if (scsfSet.size >= 100) break
  }

  // Common Sierra futures/equity symbol patterns (e.g. ESH26-CME, NQZ25-CME, @ES#, VIX, SPY)
  const symRe = /\b([A-Z]{1,4}[FGHJKMNQUVXZ]\d{2}(?:-[A-Z0-9.]+)?|@[A-Z]{1,4}#|\$[A-Z]{2,6})\b/g
  for (const m of ascii.matchAll(symRe)) {
    symSet.add(m[1]!)
    if (symSet.size >= 40) break
  }

  // Heuristic chart names (often stored near .scid/.dly references)
  const dataFileRe = /\b([A-Za-z0-9_\-@#$]+(?:\.scid|\.dly))\b/gi
  for (const m of ascii.matchAll(dataFileRe)) {
    chartNameSet.add(m[1]!)
    if (chartNameSet.size >= 40) break
  }

  return {
    file: path.basename(resolvedPath),
    resolvedPath,
    confidence: 'heuristic',
    compressed,
    compressedBytes: raw.length,
    decompressedBytes: payload.length,
    detectedSymbols: Array.from(symSet).sort(),
    detectedCustomDlls: Array.from(dllSet).sort(),
    detectedStudyFunctions: Array.from(scsfSet).sort(),
    detectedChartNames: Array.from(chartNameSet).sort(),
    cannot_guarantee: [
      'Chartbook binary layout is proprietary and changes across Sierra Chart versions.',
      'Cannot reliably distinguish hidden, disabled, or orphaned studies from active ones.',
      'Cannot guarantee exact study input values, chart numbers, or chart-link bindings.',
      'Read-only inspection only; never edit .Cht files outside Sierra Chart.',
    ],
  }
}
