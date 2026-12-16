import fs from 'node:fs'
import path from 'node:path'
import { validateAndResolvePath } from './paths.js'

const SC_EPOCH_UNIX_MS = Date.UTC(1899, 11, 30, 0, 0, 0)
const MAX_TA_FILE_BYTES = 32 * 1024 * 1024
const MAX_DMP_STREAM_BYTES = 16 * 1024 * 1024
const MAX_DMP_MODULES = 4096
const MAX_MAP_FILE_BYTES = 16 * 1024 * 1024
const BUILTIN_STUDY_DLLS = new Set(['sierrachartstudies_64.dll', 'usercontributedstudies_64.dll'])

function scMicrosToIso(micros: bigint): string {
  const unixMs = Number(micros / 1000n) + SC_EPOCH_UNIX_MS
  if (!Number.isFinite(unixMs) || unixMs < Date.UTC(1970, 0, 1) || unixMs > Date.UTC(2100, 0, 1)) {
    return `invalid(${micros.toString()})`
  }
  return new Date(unixMs).toISOString()
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Extract the raw account token from a Sierra Chart TradeActivityLog filename, if present.
 * Handles both real Sierra naming (`TradeActivityLog_2026-11-24_UTC.<account>.data`)
 * and underscore naming (`TradeActivityLog_2026-11-24_<account>.data`), including dotted account IDs.
 */
export function extractAccountFromFilename(fileName: string): string | null {
  const utcDotM = /^TradeActivityLog_\d{4}-\d{2}-\d{2}_[^.]+\.(.+)\.data$/i.exec(fileName)
  if (utcDotM && utcDotM[1]) {
    return utcDotM[1]
  }
  const underM = /(\d{4}-\d{2}-\d{2})_(.+)\.data$/i.exec(fileName)
  if (underM && underM[2]) {
    return underM[2]
  }
  return null
}

export function redactAccountInFilename(fileName: string): string {
  // Real Sierra format: TradeActivityLog_YYYY-MM-DD_UTC.<account>.data (account may contain dots)
  const utcDotM = /^(TradeActivityLog_\d{4}-\d{2}-\d{2}_[^.]+)\.(.+)(\.data)$/i.exec(fileName)
  if (utcDotM) {
    const acct = utcDotM[2]!
    if (acct.toLowerCase() === 'none') return fileName
    return `${utcDotM[1]}.[REDACTED]${utcDotM[3]}`
  }
  // Underscore fallback format: TradeActivityLog_YYYY-MM-DD_<account>.data (account may contain dots)
  const underM = /^(.*\d{4}-\d{2}-\d{2})_(.+)(\.data)$/i.exec(fileName)
  if (underM) {
    const acct = underM[2]!
    if (acct.toLowerCase() === 'none') return fileName
    return `${underM[1]}_[REDACTED]${underM[3]}`
  }
  return fileName
}

function extractDateFromFilename(fileName: string): string | null {
  const m = /(\d{4}-\d{2}-\d{2})/.exec(fileName)
  return m ? m[1]! : null
}

// --- SymbolSettings XML price multiplier resolver ---

interface SymbolMultiplierRule {
  pattern: RegExp
  exact: string | null
  multiplier: number
}

const symbolMultiplierCache = new Map<string, SymbolMultiplierRule[]>()

function sierraPatternToRegex(pat: string): RegExp {
  let out = '^'
  for (const ch of pat) {
    if (ch === '?') out += '[A-Za-z]'
    else if (ch === '#') out += '[0-9]'
    else if (ch === '*') out += '.*'
    else out += escapeRegExp(ch)
  }
  out += '$'
  return new RegExp(out, 'i')
}

function loadSymbolMultiplierRules(sierraRootDir: string): SymbolMultiplierRule[] {
  const cached = symbolMultiplierCache.get(sierraRootDir)
  if (cached) return cached

  const rules: SymbolMultiplierRule[] = []
  const symDir = path.join(sierraRootDir, 'SymbolSettings')
  if (fs.existsSync(symDir)) {
    try {
      const files = fs
        .readdirSync(symDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.xml'))
        .map((e) => e.name)
        .sort()

      for (const f of files) {
        const full = path.join(symDir, f)
        try {
          const st = fs.statSync(full)
          if (st.size > 16 * 1024 * 1024) continue
          const xml = fs.readFileSync(full, 'utf8')
          const blockRe = /<settings>([\s\S]*?)<\/settings>/gi
          for (const bm of xml.matchAll(blockRe)) {
            const body = bm[1]!
            const multM = /<real-time-multiplier>\s*([0-9.eE+-]+)\s*<\/real-time-multiplier>/i.exec(body)
            if (!multM || !multM[1]) continue
            const mult = Number(multM[1])
            if (!Number.isFinite(mult) || mult <= 0 || mult === 1) continue
            const symM = /<symbol>\s*([^<]+?)\s*<\/symbol>/i.exec(body)
            if (!symM || !symM[1]) continue
            const pat = symM[1].trim()
            const usesWild = /[?#*]/.test(pat)
            rules.push({
              pattern: sierraPatternToRegex(pat),
              exact: usesWild ? null : pat.toLowerCase(),
              multiplier: mult,
            })
          }
        } catch {
          // skip unreadable xml
        }
      }
    } catch {
      // ignore unreadable SymbolSettings dir
    }
  }

  symbolMultiplierCache.set(sierraRootDir, rules)
  return rules
}

export function resolveSymbolPriceMultiplier(sierraRootDir: string | undefined, symbol: string): number {
  if (!sierraRootDir || !symbol) return 1
  const rules = loadSymbolMultiplierRules(sierraRootDir)
  const low = symbol.toLowerCase()
  for (const r of rules) {
    if (r.exact !== null && r.exact === low) return r.multiplier
  }
  for (const r of rules) {
    if (r.exact === null && r.pattern.test(symbol)) return r.multiplier
  }
  return 1
}

export interface TradeActivityRecord {
  timestampUtc: string
  activityType: number
  symbol: string
  internalOrderId?: string
  parentOrderId?: string
  orderType?: string
  buySell?: string
  quantity?: number
  price1?: number
  price2?: number
  fillPrice?: number
  filledQty?: number
  openPositionQty?: number
  tradeAccount: string
  note?: string
}

export interface TradeActivityAccountSlot {
  alias: string
  sizeKB: number
  modifiedUtc: string
  selected: boolean
}

export interface TradeActivityInspectResult {
  source: 'trade-activity'
  file: string
  formatVersion: number
  accountsRedacted: boolean
  priceMultipliers: Record<string, number>
  totalRecordsInFile: number
  matchedRecords: number
  returnedRecords: number
  uniqueSymbols: string[]
  fillCount: number
  rejectCount: number
  records: TradeActivityRecord[]
  availableAccountsForDate?: TradeActivityAccountSlot[]
  availableFilesCount: number
}

function readCleanDouble(buf: Buffer, off: number, multiplier = 1): number | undefined {
  const v = buf.readDoubleLE(off)
  if (!Number.isFinite(v) || Math.abs(v) > 1e15) return undefined
  const scaled = multiplier === 1 ? v : v * multiplier
  return Number(scaled.toFixed(6))
}

function decodeBuySell(byteVal: number): string | undefined {
  if (byteVal === 1 || byteVal === 66) return 'Buy'
  if (byteVal === 2 || byteVal === 83) return 'Sell'
  return undefined
}

function scrubTokensCaseInsensitive(text: string, tokens: string[]): string {
  let out = text
  for (const tok of tokens) {
    if (!tok || tok.length < 2) continue
    out = out.replace(new RegExp(escapeRegExp(tok), 'gi'), '[REDACTED]')
  }
  return out
}

/**
 * Pure-TypeScript decoder for Sierra Chart binary TLV TradeActivityLogs/*.data (version 2).
 * Redacts account identifiers (tag 118, filename tokens, and cross-record note occurrences) by default.
 * Uses bounded rolling memory (keeps at most `limit` records).
 */
export function parseTradeActivityBuffer(
  buf: Buffer,
  options?: {
    symbol?: string
    orderId?: string
    onlyOrders?: boolean
    limit?: number
    redactAccounts?: boolean
    extraRedactTokens?: string[]
    sierraRootDir?: string
  }
): Omit<TradeActivityInspectResult, 'source' | 'file' | 'availableFilesCount' | 'availableAccountsForDate'> {
  const redact = options?.redactAccounts !== false
  const symFilter = options?.symbol?.trim().toLowerCase()
  const orderFilter = options?.orderId?.trim()
  const onlyOrders = Boolean(options?.onlyOrders)
  const limit = Math.min(Math.max(options?.limit ?? 20, 1), 60)

  if (buf.length < 16) {
    throw new Error('TradeActivity .data file is too small to contain a valid header.')
  }

  let off = 0
  const firstTag = buf.readUInt32LE(0)
  const firstLen = buf.readUInt32LE(4)
  if (firstTag !== 1 || firstLen !== 8) {
    throw new Error(`Unsupported TradeActivity .data header (tag=${firstTag}, len=${firstLen}).`)
  }
  const formatVersion = Number(buf.readBigUInt64LE(8))
  if (formatVersion !== 2) {
    throw new Error(`Unsupported TradeActivity .data format version ${formatVersion} (only version 2 is supported).`)
  }
  off = 16

  let totalRecordsInFile = 0
  let matchedRecords = 0
  let fillCount = 0
  let rejectCount = 0
  const symbolsSet = new Set<string>()
  const priceMultipliers: Record<string, number> = {}
  const seenAccountTokens = new Set<string>()
  for (const tok of options?.extraRedactTokens ?? []) {
    const clean = tok.trim()
    if (clean && clean.toLowerCase() !== 'none') seenAccountTokens.add(clean)
  }

  // Rolling ring of at most `limit` matched records to avoid unbounded memory growth on 32 MB files
  const tailRing: TradeActivityRecord[] = []

  interface PendingRaw {
    timestampUtc?: string
    activityType?: number
    symbol?: string
    internalOrderId?: string
    parentOrderId?: string
    orderType?: string
    buySell?: string
    quantity?: number
    rawPrice1?: number
    rawPrice2?: number
    rawFillPrice?: number
    filledQty?: number
    openPositionQty?: number
    rawAccount?: string
    note?: string
  }
  let cur: PendingRaw | null = null

  const getMult = (sym: string): number => {
    if (!sym) return 1
    if (priceMultipliers[sym] !== undefined) return priceMultipliers[sym]!
    const m = resolveSymbolPriceMultiplier(options?.sierraRootDir, sym)
    priceMultipliers[sym] = m
    return m
  }

  const flush = () => {
    if (!cur) return
    totalRecordsInFile += 1
    const rawAcc = cur.rawAccount ?? ''
    if (rawAcc && rawAcc.toLowerCase() !== 'none') {
      seenAccountTokens.add(rawAcc)
    }

    const sym = cur.symbol ?? ''
    const mult = getMult(sym)
    const scalePrice = (v: number | undefined): number | undefined =>
      v === undefined ? undefined : Number((mult === 1 ? v : v * mult).toFixed(6))

    const rec: TradeActivityRecord = {
      timestampUtc: cur.timestampUtc ?? '',
      activityType: cur.activityType ?? 0,
      symbol: sym,
      ...(cur.internalOrderId ? { internalOrderId: cur.internalOrderId } : {}),
      ...(cur.parentOrderId ? { parentOrderId: cur.parentOrderId } : {}),
      ...(cur.orderType ? { orderType: cur.orderType } : {}),
      ...(cur.buySell ? { buySell: cur.buySell } : {}),
      ...(cur.quantity !== undefined ? { quantity: cur.quantity } : {}),
      ...(cur.rawPrice1 !== undefined ? { price1: scalePrice(cur.rawPrice1) } : {}),
      ...(cur.rawPrice2 !== undefined ? { price2: scalePrice(cur.rawPrice2) } : {}),
      ...(cur.rawFillPrice !== undefined ? { fillPrice: scalePrice(cur.rawFillPrice) } : {}),
      ...(cur.filledQty !== undefined ? { filledQty: cur.filledQty } : {}),
      ...(cur.openPositionQty !== undefined ? { openPositionQty: cur.openPositionQty } : {}),
      tradeAccount: redact ? '[REDACTED]' : rawAcc,
      ...(cur.note ? { note: cur.note } : {}),
    }

    if (rec.symbol) symbolsSet.add(rec.symbol)
    // Exact Sierra execution fill activityType === 2 (avoids double-counting order-status updates with tag 113)
    if (rec.activityType === 2) fillCount += 1
    if (rec.note && /\breject|error|failed/i.test(rec.note)) rejectCount += 1

    const passSym = !symFilter || rec.symbol.toLowerCase().includes(symFilter)
    const passOrd = !orderFilter || rec.internalOrderId === orderFilter || rec.parentOrderId === orderFilter
    const passOnly = !onlyOrders || Boolean(rec.internalOrderId)
    if (passSym && passOrd && passOnly) {
      matchedRecords += 1
      if (tailRing.length >= limit) tailRing.shift()
      tailRing.push(rec)
    }
    cur = null
  }

  while (off + 8 <= buf.length) {
    const tag = buf.readUInt32LE(off)
    const len = buf.readUInt32LE(off + 4)
    off += 8
    if (off + len > buf.length) break

    if (tag === 100) {
      flush()
      cur = {}
    } else if (tag === 199) {
      flush()
    } else if (cur) {
      switch (tag) {
        case 101:
          if (len === 4) cur.activityType = buf.readUInt32LE(off)
          break
        case 102:
          if (len === 8) cur.timestampUtc = scMicrosToIso(buf.readBigInt64LE(off))
          break
        case 103:
          cur.symbol = buf.subarray(off, off + len).toString('utf8').replace(/\0+$/, '').trim()
          break
        case 104:
          cur.note = buf.subarray(off, off + len).toString('utf8').replace(/\0+$/, '').trim()
          break
        case 105:
          if (len === 8) {
            const id = buf.readBigInt64LE(off)
            if (id > 0n) cur.internalOrderId = id.toString()
          }
          break
        case 107:
          cur.orderType = buf.subarray(off, off + len).toString('utf8').replace(/\0+$/, '').trim()
          break
        case 108:
          if (len === 8) cur.quantity = readCleanDouble(buf, off)
          break
        case 109:
          if (len === 1) cur.buySell = decodeBuySell(buf.readUInt8(off))
          break
        case 110:
          if (len === 8) cur.rawPrice1 = readCleanDouble(buf, off)
          break
        case 111:
          if (len === 8) cur.rawPrice2 = readCleanDouble(buf, off)
          break
        case 113:
          if (len === 8) cur.rawFillPrice = readCleanDouble(buf, off)
          break
        case 114:
          if (len === 8) cur.filledQty = readCleanDouble(buf, off)
          break
        case 118:
          cur.rawAccount = buf.subarray(off, off + len).toString('utf8').replace(/\0+$/, '').trim()
          break
        case 119:
          if (len === 8) {
            const pid = buf.readBigInt64LE(off)
            if (pid > 0n) cur.parentOrderId = pid.toString()
          }
          break
        case 125:
          if (len === 8) cur.openPositionQty = readCleanDouble(buf, off)
          break
      }
    }
    off += len
  }
  flush()

  // Post-pass: scrub EVERY account token seen anywhere in the file (or filename) case-insensitively BEFORE slicing note length
  const tokens = redact && seenAccountTokens.size > 0
    ? Array.from(seenAccountTokens).sort((a, b) => b.length - a.length)
    : []
  for (const rec of tailRing) {
    if (rec.note) {
      const scrubbed = tokens.length > 0 ? scrubTokensCaseInsensitive(rec.note, tokens) : rec.note
      rec.note = scrubbed.slice(0, 200)
    }
  }

  return {
    formatVersion,
    accountsRedacted: redact,
    priceMultipliers,
    totalRecordsInFile,
    matchedRecords,
    returnedRecords: tailRing.length,
    uniqueSymbols: Array.from(symbolsSet).sort(),
    fillCount,
    rejectCount,
    records: tailRing,
  }
}

export function inspectTradeActivityLogs(options: {
  sierraRootDir: string
  filePath?: string
  date?: string
  accountAlias?: string
  symbol?: string
  orderId?: string
  onlyOrders?: boolean
  limit?: number
  redactAccounts?: boolean
}): TradeActivityInspectResult {
  const taDir = path.join(options.sierraRootDir, 'TradeActivityLogs')
  if (!fs.existsSync(taDir)) {
    throw new Error(`TradeActivityLogs directory not found at ${taDir}`)
  }

  const dateFilter = options.date?.trim()
  if (dateFilter && !/^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) {
    throw new Error(`Invalid date "${dateFilter}": expected strict YYYY-MM-DD format.`)
  }

  const allFiles: Array<{ name: string; full: string; mtimeMs: number; size: number; date: string | null; isNone: boolean }> = []
  for (const e of fs.readdirSync(taDir, { withFileTypes: true })) {
    if (!e.isFile() || !e.name.toLowerCase().endsWith('.data')) continue
    const full = path.join(taDir, e.name)
    try {
      const st = fs.statSync(full)
      const acct = extractAccountFromFilename(e.name)
      allFiles.push({
        name: e.name,
        full,
        mtimeMs: st.mtimeMs,
        size: st.size,
        date: extractDateFromFilename(e.name),
        isNone: acct !== null && acct.toLowerCase() === 'none',
      })
    } catch {
      // ignore concurrently rotated/unreadable files
    }
  }
  allFiles.sort((a, b) => b.mtimeMs - a.mtimeMs)

  let targetFull: string
  let availableAccountsForDate: TradeActivityAccountSlot[] | undefined

  if (options.filePath?.trim()) {
    const raw = options.filePath.trim()
    targetFull = path.isAbsolute(raw) ? raw : path.join(taDir, raw)
  } else {
    if (allFiles.length === 0) {
      throw new Error('No TradeActivityLog .data files found in TradeActivityLogs.')
    }
    const targetDate =
      dateFilter ??
      allFiles.find((f) => !f.isNone && f.date !== null)?.date ??
      allFiles[0]!.date

    const forDate = targetDate
      ? allFiles.filter((f) => f.date === targetDate)
      : allFiles.slice(0, 1)

    if (forDate.length === 0) {
      throw new Error(`No TradeActivityLog .data file found for date "${dateFilter}" in TradeActivityLogs.`)
    }

    // Assign deterministic redacted aliases (acct#1..N for real accounts, `none` for None.data)
    const nonNone = forDate.filter((f) => !f.isNone).sort((a, b) => a.name.localeCompare(b.name))
    const noneFiles = forDate.filter((f) => f.isNone).sort((a, b) => a.name.localeCompare(b.name))
    const aliased = [
      ...nonNone.map((f, i) => ({ alias: `acct#${i + 1}`, file: f })),
      ...noneFiles.map((f, i) => ({ alias: i === 0 ? 'none' : `none#${i + 1}`, file: f })),
    ]

    const aliasReq = options.accountAlias?.trim().toLowerCase()
    let picked = aliasReq ? aliased.find((a) => a.alias.toLowerCase() === aliasReq) : undefined
    if (aliasReq && !picked) {
      throw new Error(
        `Account alias "${options.accountAlias}" not found for ${targetDate ?? 'latest'}. Available: ${aliased.map((a) => a.alias).join(', ')}`
      )
    }
    if (!picked) {
      // Default to the largest non-None account file for the date (most trade activity), falling back to newest
      const nonNoneBySize = aliased.filter((a) => !a.file.isNone).sort((a, b) => b.file.size - a.file.size)
      picked = nonNoneBySize[0] ?? aliased[0]!
    }
    targetFull = picked.file.full
    availableAccountsForDate = aliased.map((a) => ({
      alias: a.alias,
      sizeKB: Number((a.file.size / 1024).toFixed(1)),
      modifiedUtc: new Date(a.file.mtimeMs).toISOString(),
      selected: a.file.full === targetFull,
    }))
  }

  const resolved = validateAndResolvePath(targetFull, {
    allowedRoots: [taDir],
    allowedExtensions: ['.data'],
  })

  const fd = fs.openSync(resolved, 'r')
  let buf: Buffer
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) throw new Error('Target is not a regular file.')
    if (stat.size > MAX_TA_FILE_BYTES) {
      throw new Error(`TradeActivity file exceeds 32 MB safety limit (${stat.size} bytes).`)
    }
    buf = Buffer.alloc(stat.size)
    let pos = 0
    while (pos < stat.size) {
      const n = fs.readSync(fd, buf, pos, stat.size - pos, pos)
      if (n <= 0) break
      pos += n
    }
  } finally {
    fs.closeSync(fd)
  }

  const redact = options.redactAccounts !== false
  const baseName = path.basename(resolved)
  const fileAcct = extractAccountFromFilename(baseName)
  const parsed = parseTradeActivityBuffer(buf, {
    symbol: options.symbol,
    orderId: options.orderId,
    onlyOrders: options.onlyOrders,
    limit: options.limit,
    redactAccounts: redact,
    extraRedactTokens: fileAcct ? [fileAcct] : [],
    sierraRootDir: options.sierraRootDir,
  })

  return {
    source: 'trade-activity',
    file: redact ? redactAccountInFilename(baseName) : baseName,
    ...(availableAccountsForDate ? { availableAccountsForDate } : {}),
    availableFilesCount: allFiles.length,
    ...parsed,
  }
}

const EXCEPTION_NAMES: Record<number, string> = {
  0xc0000005: 'STATUS_ACCESS_VIOLATION',
  0xc0000094: 'STATUS_INTEGER_DIVIDE_BY_ZERO',
  0xc00000fd: 'STATUS_STACK_OVERFLOW',
  0xc000001d: 'STATUS_ILLEGAL_INSTRUCTION',
  0xc0000409: 'STATUS_STACK_BUFFER_OVERRUN',
  0xc0000374: 'STATUS_HEAP_CORRUPTION',
  0xe06d7363: 'MSVC_CPP_EXCEPTION',
}

export interface CrashDumpInspectResult {
  source: 'crash'
  file: string
  modifiedUtc: string
  memoryStreamsRead: false
  streamCount: number
  exceptionCodeHex: string | null
  exceptionName: string | null
  exceptionAddressHex: string | null
  threadId: number | null
  faultingModule: {
    name: string
    baseAddressHex: string
    sizeOfImage: number
    timeDateStampHex: string
    relativeOffsetHex: string
    likelyCustomStudyDll: boolean
    resolvedMapSymbol?: string
    mapTimestampMismatch?: boolean
  } | null
  customStudyModulesLoaded: string[]
  availableDumpCount: number
}

function isCustomStudyDllPath(fullPath: string, fileName: string): boolean {
  if (BUILTIN_STUDY_DLLS.has(fileName.toLowerCase())) return false
  return /[\\/]Data[\\/][^\\/]+_64\.dll$/i.test(fullPath)
}

function resolveOffsetFromMapFile(
  mapDir: string,
  mapName: string,
  relOffset: bigint,
  expectedTimeDateStamp: number
): { symbol?: string; timestampMismatch?: boolean } {
  try {
    if (!/\.map$/i.test(mapName)) return {}
    const cand = path.join(mapDir, mapName)
    if (!fs.existsSync(cand)) return {}
    const resolvedMap = validateAndResolvePath(cand, {
      allowedRoots: [mapDir],
      allowedExtensions: ['.map'],
    })
    const st = fs.statSync(resolvedMap)
    if (!st.isFile() || st.size > MAX_MAP_FILE_BYTES) return {}

    const text = fs.readFileSync(resolvedMap, 'utf8')
    // Verify PE TimeDateStamp matches MINIDUMP_MODULE.TimeDateStamp so remote/stale builds never resolve wrong symbols
    const tsM = /Timestamp is ([0-9a-fA-F]{1,8})\b/.exec(text)
    if (tsM && tsM[1] && expectedTimeDateStamp > 0) {
      const mapTs = parseInt(tsM[1], 16) >>> 0
      if (mapTs !== (expectedTimeDateStamp >>> 0)) {
        return { timestampMismatch: true }
      }
    }

    const baseM = /Preferred load address is ([0-9a-fA-F]+)/.exec(text)
    if (!baseM || !baseM[1]) return {}
    const preferredBase = BigInt('0x' + baseM[1])
    const targetVa = preferredBase + relOffset

    let bestName: string | undefined
    let bestAddr = 0n
    const symRe = /^[ \t]*[0-9a-fA-F]{4}:[0-9a-fA-F]{8}[ \t]+(\S+)[ \t]+([0-9a-fA-F]{8,16})[ \t]+/gm
    for (const m of text.matchAll(symRe)) {
      const addr = BigInt('0x' + m[2]!)
      if (addr <= targetVa && addr >= bestAddr) {
        bestAddr = addr
        bestName = m[1]!
      }
    }
    if (bestName && targetVa - bestAddr < 0x10000n) {
      return { symbol: `${bestName}+0x${(targetVa - bestAddr).toString(16)}` }
    }
  } catch {
    // ignore map parse/path errors
  }
  return {}
}

/**
 * Pure-TypeScript Windows Minidump (MDMP) reader that inspects ONLY ExceptionStream (6)
 * and ModuleListStream (4) - NEVER reads process memory streams.
 */
export function parseMinidumpHeaderStreams(
  fd: number,
  fileSize: number,
  mapSearchDirs: string[]
): Omit<CrashDumpInspectResult, 'source' | 'file' | 'modifiedUtc' | 'availableDumpCount'> {
  if (fileSize < 32) {
    throw new Error('Crash dump is too small to contain a valid MDMP header.')
  }
  const hdr = Buffer.alloc(32)
  fs.readSync(fd, hdr, 0, 32, 0)
  const magic = hdr.subarray(0, 4).toString('ascii')
  if (magic !== 'MDMP') {
    throw new Error(`Invalid crash dump magic "${magic}" (expected "MDMP").`)
  }
  const streamCount = hdr.readUInt32LE(8)
  const dirRva = hdr.readUInt32LE(12)
  if (streamCount > 256 || dirRva + streamCount * 12 > fileSize) {
    throw new Error('Invalid MDMP stream directory bounds.')
  }

  const dirBuf = Buffer.alloc(streamCount * 12)
  fs.readSync(fd, dirBuf, 0, dirBuf.length, dirRva)

  let excStream: { rva: number; size: number } | null = null
  let modStream: { rva: number; size: number } | null = null
  for (let i = 0; i < streamCount; ++i) {
    const sType = dirBuf.readUInt32LE(i * 12)
    const sSize = dirBuf.readUInt32LE(i * 12 + 4)
    const sRva = dirBuf.readUInt32LE(i * 12 + 8)
    if (sType === 6) excStream = { rva: sRva, size: sSize }
    else if (sType === 4) modStream = { rva: sRva, size: sSize }
  }

  let threadId: number | null = null
  let exceptionCode: number | null = null
  let exceptionAddress: bigint | null = null

  if (excStream && excStream.size >= 40 && excStream.rva + excStream.size <= fileSize) {
    const eBuf = Buffer.alloc(Math.min(excStream.size, 168))
    fs.readSync(fd, eBuf, 0, eBuf.length, excStream.rva)
    threadId = eBuf.readUInt32LE(0)
    // MINIDUMP_EXCEPTION_STREAM: ThreadId(4) + __alignment(4) + MINIDUMP_EXCEPTION { ExceptionCode(4) @ 8, Flags(4) @ 12, Record(8) @ 16, Address(8) @ 24 }
    exceptionCode = eBuf.readUInt32LE(8)
    exceptionAddress = eBuf.readBigUInt64LE(24)
  }

  const modules: Array<{ name: string; fullPath: string; base: bigint; size: number; timeDateStamp: number }> = []
  if (modStream && modStream.size >= 4 && modStream.size <= MAX_DMP_STREAM_BYTES && modStream.rva + modStream.size <= fileSize) {
    const mBuf = Buffer.alloc(modStream.size)
    fs.readSync(fd, mBuf, 0, mBuf.length, modStream.rva)
    const count = Math.min(mBuf.readUInt32LE(0), MAX_DMP_MODULES)
    const recSize = 108
    for (let i = 0; i < count && 4 + (i + 1) * recSize <= mBuf.length; ++i) {
      const baseOff = 4 + i * recSize
      const baseAddr = mBuf.readBigUInt64LE(baseOff)
      const imgSize = mBuf.readUInt32LE(baseOff + 8)
      // MINIDUMP_MODULE (108 bytes, packed): BaseOfImage(8)@0, SizeOfImage(4)@8, CheckSum(4)@12, TimeDateStamp(4)@16, ModuleNameRva(4)@20
      const timeDateStamp = mBuf.readUInt32LE(baseOff + 16)
      const nameRva = mBuf.readUInt32LE(baseOff + 20)
      let fullPath = ''
      if (nameRva > 0 && nameRva + 4 <= fileSize) {
        const lenBuf = Buffer.alloc(4)
        fs.readSync(fd, lenBuf, 0, 4, nameRva)
        const strBytes = Math.min(lenBuf.readUInt32LE(0), 1024)
        if (nameRva + 4 + strBytes <= fileSize) {
          const sBuf = Buffer.alloc(strBytes)
          fs.readSync(fd, sBuf, 0, strBytes, nameRva + 4)
          fullPath = sBuf.toString('utf16le').replace(/\0+$/, '')
        }
      }
      const name = fullPath.split(/[\\/]/).pop() || fullPath
      modules.push({ name, fullPath, base: baseAddr, size: imgSize, timeDateStamp })
    }
  }

  const customStudyModulesLoaded = modules
    .filter((m) => isCustomStudyDllPath(m.fullPath, m.name))
    .map((m) => m.name)
    .sort()

  let faultingModule: CrashDumpInspectResult['faultingModule'] = null
  if (exceptionAddress !== null) {
    const hit = modules.find((m) => exceptionAddress! >= m.base && exceptionAddress! < m.base + BigInt(m.size))
    if (hit) {
      const rel = exceptionAddress - hit.base
      let resolvedMapSymbol: string | undefined
      let mapTimestampMismatch = false
      // Only attempt .map resolution for .dll modules with safe basenames
      if (/\.dll$/i.test(hit.name) && !/[\\/:]/.test(hit.name)) {
        const mapName = hit.name.replace(/\.dll$/i, '.map')
        for (const dir of mapSearchDirs) {
          const res = resolveOffsetFromMapFile(dir, mapName, rel, hit.timeDateStamp)
          if (res.symbol) {
            resolvedMapSymbol = res.symbol
            mapTimestampMismatch = false
            break
          }
          if (res.timestampMismatch) {
            mapTimestampMismatch = true
          }
        }
      }
      faultingModule = {
        name: hit.name,
        baseAddressHex: '0x' + hit.base.toString(16),
        sizeOfImage: hit.size,
        timeDateStampHex: '0x' + hit.timeDateStamp.toString(16).padStart(8, '0'),
        relativeOffsetHex: '0x' + rel.toString(16),
        likelyCustomStudyDll: isCustomStudyDllPath(hit.fullPath, hit.name),
        ...(resolvedMapSymbol ? { resolvedMapSymbol } : {}),
        ...(mapTimestampMismatch ? { mapTimestampMismatch: true } : {}),
      }
    }
  }

  return {
    memoryStreamsRead: false,
    streamCount,
    exceptionCodeHex: exceptionCode !== null ? '0x' + exceptionCode.toString(16).toUpperCase().padStart(8, '0') : null,
    exceptionName: exceptionCode !== null ? (EXCEPTION_NAMES[exceptionCode] ?? null) : null,
    exceptionAddressHex: exceptionAddress !== null ? '0x' + exceptionAddress.toString(16) : null,
    threadId,
    faultingModule,
    customStudyModulesLoaded: customStudyModulesLoaded.slice(0, 30),
  }
}

export function inspectCrashDumps(options: {
  sierraRootDir: string
  cacheDir: string
  filePath?: string
}): CrashDumpInspectResult {
  const crDir = path.join(options.sierraRootDir, 'CrashReports')
  if (!fs.existsSync(crDir)) {
    throw new Error(`CrashReports directory not found at ${crDir}`)
  }

  const allDumps: Array<{ name: string; full: string; mtimeMs: number }> = []
  for (const e of fs.readdirSync(crDir, { withFileTypes: true })) {
    if (!e.isFile() || !e.name.toLowerCase().endsWith('.dmp')) continue
    const full = path.join(crDir, e.name)
    try {
      const st = fs.statSync(full)
      allDumps.push({ name: e.name, full, mtimeMs: st.mtimeMs })
    } catch {
      // ignore concurrently rotated dumps
    }
  }
  allDumps.sort((a, b) => b.mtimeMs - a.mtimeMs)

  let targetFull: string
  if (options.filePath?.trim()) {
    const raw = options.filePath.trim()
    targetFull = path.isAbsolute(raw) ? raw : path.join(crDir, raw)
  } else {
    if (!allDumps[0]) {
      throw new Error('No .dmp crash dump files found in CrashReports.')
    }
    targetFull = allDumps[0].full
  }

  const resolved = validateAndResolvePath(targetFull, {
    allowedRoots: [crDir],
    allowedExtensions: ['.dmp'],
  })

  const fd = fs.openSync(resolved, 'r')
  try {
    const stat = fs.fstatSync(fd)
    const parsed = parseMinidumpHeaderStreams(fd, stat.size, [
      path.join(options.cacheDir, 'build'),
      path.join(options.sierraRootDir, 'ACS_Source'),
    ])
    return {
      source: 'crash',
      file: path.basename(resolved),
      modifiedUtc: new Date(stat.mtimeMs).toISOString(),
      availableDumpCount: allDumps.length,
      ...parsed,
    }
  } finally {
    fs.closeSync(fd)
  }
}
