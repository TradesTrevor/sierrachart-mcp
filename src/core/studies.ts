import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { OFFICIAL_HEADERS } from './headers.js'
import { readFileSafe, writeFileAtomic } from './paths.js'

export const OFFICIAL_STUDY_FILES = [
  'Studies.cpp',
  'Studies2.cpp',
  'Studies3.cpp',
  'Studies4.cpp',
  'Studies5.cpp',
  'Studies6.cpp',
  'Studies7.cpp',
  'Studies8.cpp',
  'Studies9.cpp',
  'Studies10.cpp',
  'GDIExample.cpp',
  'TradingSystem.cpp',
  'OrderEntryStudies.cpp',
  'SpreadOrderEntry.cpp',
  'RequestValuesFromServerAndDraw.cpp',
  'ExampleCustomStudies.cpp',
  'ACSILCustomChartBars_Example.cpp',
  'ACSILSpreadsheetInteraction.cpp',
  'AutomatedTradeManagementBySubgraph.cpp',
  'SCStudyFunctions.cpp',
] as const

export interface StudyEntry {
  name: string
  graphName: string
  file: string
  startLine: number
  endLine: number
  lineCount: number
}

export interface StudyIndex {
  schemaVersion: number
  sourceHash: string
  filesIndexed: string[]
  studies: StudyEntry[]
}

const STUDY_INDEX_SCHEMA = 1

function readNormalized(filePath: string): string {
  const buf = fs.readFileSync(filePath)
  let text = buf.toString('utf8')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

/**
 * Compute lightweight fingerprint (filename + size + mtimeMs) across official study files.
 */
function computeStudyFingerprint(acsSourceDir: string): { hash: string; presentFiles: string[] } {
  const h = crypto.createHash('sha256')
  const presentFiles: string[] = []
  for (const name of OFFICIAL_STUDY_FILES) {
    const full = path.join(acsSourceDir, name)
    try {
      const st = fs.statSync(full)
      if (!st.isFile()) continue
      presentFiles.push(name)
      h.update(`${name}:${st.size}:${Math.floor(st.mtimeMs)}\n`)
    } catch {
      // file not present on this Sierra version
    }
  }
  return { hash: h.digest('hex'), presentFiles }
}

/**
 * Strip comments and string/char contents from a C++ line for accurate brace counting,
 * tracking multi-line block comments.
 */
function stripForBraceCount(line: string, state: { inBlock: boolean }): string {
  let out = ''
  let i = 0
  let inStr: '"' | "'" | null = null
  while (i < line.length) {
    const ch = line[i]!
    const next = line[i + 1]
    if (state.inBlock) {
      if (ch === '*' && next === '/') {
        state.inBlock = false
        i += 2
      } else {
        i += 1
      }
      continue
    }
    if (inStr) {
      if (ch === '\\' && i + 1 < line.length) {
        i += 2
        continue
      }
      if (ch === inStr) inStr = null
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      inStr = ch
      i += 1
      continue
    }
    if (ch === '/' && next === '/') break
    if (ch === '/' && next === '*') {
      state.inBlock = true
      i += 2
      continue
    }
    out += ch
    i += 1
  }
  return out
}

export function indexStudiesInText(fileName: string, text: string): StudyEntry[] {
  const lines = text.split('\n')
  const entries: StudyEntry[] = []
  const commentState = { inBlock: false }

  let ifZeroDepth = 0
  let active: { name: string; graphName: string; startLine: number; depth: number; sawOpen: boolean } | null = null

  for (let i = 0; i < lines.length; ++i) {
    const lineNo = i + 1
    const raw = lines[i]!
    const stripped = stripForBraceCount(raw, commentState)
    const trimmed = stripped.trim()

    // Skip #if 0 ... #endif blocks (Sierra's Studies8.cpp contains dead #if 0 code)
    if (trimmed.startsWith('#')) {
      if (/^#\s*if\s+0\b/.test(trimmed)) {
        ifZeroDepth += 1
        continue
      }
      if (ifZeroDepth > 0) {
        if (/^#\s*(?:if|ifdef|ifndef)\b/.test(trimmed)) ifZeroDepth += 1
        else if (/^#\s*else\b/.test(trimmed) && ifZeroDepth === 1) ifZeroDepth = 0
        else if (/^#\s*elif\b/.test(trimmed) && ifZeroDepth === 1 && !/^#\s*elif\s+0\b/.test(trimmed)) ifZeroDepth = 0
        else if (/^#\s*endif\b/.test(trimmed)) ifZeroDepth -= 1
      }
      continue
    }
    if (ifZeroDepth > 0) continue

    if (!active) {
      const m = /\bSCSFExport\s+(scsf_[A-Za-z_]\w*)\s*\(/.exec(stripped)
      if (m && m[1]) {
        // Ignore forward declarations ending with `;` and no `{`
        if (stripped.includes(';') && !stripped.includes('{')) continue
        active = {
          name: m[1],
          graphName: '',
          startLine: lineNo,
          depth: 0,
          sawOpen: false,
        }
      }
    }

    if (active) {
      if (!active.graphName) {
        const gm = /sc\.GraphName\s*=\s*"([^"]+)"/.exec(raw)
        if (gm && gm[1]) active.graphName = gm[1]
      }
      for (let j = 0; j < stripped.length; ++j) {
        const ch = stripped[j]!
        if (ch === '{') {
          active.depth += 1
          active.sawOpen = true
        } else if (ch === '}') {
          active.depth -= 1
          if (active.sawOpen && active.depth <= 0) {
            entries.push({
              name: active.name,
              graphName: active.graphName,
              file: fileName,
              startLine: active.startLine,
              endLine: lineNo,
              lineCount: lineNo - active.startLine + 1,
            })
            active = null
            break
          }
        }
      }
      // Guard against malformed forward decl across two lines
      if (active && !active.sawOpen && stripped.includes(';')) {
        active = null
      }
    }
  }

  if (active && active.sawOpen) {
    entries.push({
      name: active.name,
      graphName: active.graphName,
      file: fileName,
      startLine: active.startLine,
      endLine: lines.length,
      lineCount: lines.length - active.startLine + 1,
    })
  }

  return entries
}

export function buildStudyIndex(acsSourceDir: string, cacheDir?: string): StudyIndex {
  const { hash, presentFiles } = computeStudyFingerprint(acsSourceDir)

  if (cacheDir) {
    const cacheFile = path.join(cacheDir, 'cache', `studies-${hash.slice(0, 12)}.json`)
    try {
      if (fs.existsSync(cacheFile)) {
        const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as StudyIndex
        if (cached.schemaVersion === STUDY_INDEX_SCHEMA && cached.sourceHash === hash) {
          return cached
        }
      }
    } catch {
      // rebuild on corrupt cache
    }
  }

  const studies: StudyEntry[] = []
  for (const fileName of presentFiles) {
    const full = path.join(acsSourceDir, fileName)
    const text = readNormalized(full)
    studies.push(...indexStudiesInText(fileName, text))
  }

  const index: StudyIndex = {
    schemaVersion: STUDY_INDEX_SCHEMA,
    sourceHash: hash,
    filesIndexed: presentFiles,
    studies,
  }

  if (cacheDir) {
    try {
      const dir = path.join(cacheDir, 'cache')
      writeFileAtomic(path.join(dir, `studies-${hash.slice(0, 12)}.json`), JSON.stringify(index))
    } catch {
      // non-fatal
    }
  }

  return index
}

export interface SearchHit {
  file: string
  line: number
  studyName?: string
  graphName?: string
  snippet: string
}

export interface SearchResult {
  query: string
  scope: string
  studyMatches: StudyEntry[]
  codeHits: SearchHit[]
  totalCodeHits: number
  truncated: boolean
}

export function searchSierraSource(
  acsSourceDir: string,
  studyIndex: StudyIndex,
  query: string,
  options?: { scope?: 'all' | 'headers' | 'studies' | 'examples'; limit?: number; regex?: boolean }
): SearchResult {
  const scope = options?.scope ?? 'all'
  const limit = Math.min(Math.max(options?.limit ?? 20, 1), 60)
  const q = query.trim()
  const qLower = q.toLowerCase()

  let matcher: ((line: string) => boolean) | null = null
  if (options?.regex) {
    if (q.length > 120) {
      throw new Error('Regex query exceeds 120-character safety cap.')
    }
    // Reject obvious catastrophic backtracking constructs (nested quantifiers like (.+)+ or (a*)*)
    if (/\([^)]*[+*][^)]*\)[+*{]/.test(q)) {
      throw new Error('Rejected potentially backtracking regex pattern with nested quantifiers.')
    }
    try {
      const re = new RegExp(q, 'i')
      matcher = (line) => re.test(line)
    } catch (err) {
      throw new Error(`Invalid regex pattern "${q}": ${err instanceof Error ? err.message : String(err)}`)
    }
  } else {
    matcher = (line) => line.toLowerCase().includes(qLower)
  }

  // Match study catalog by scsf_ name or GraphName first
  const studyMatches: StudyEntry[] = []
  if (scope === 'all' || scope === 'studies' || scope === 'examples') {
    for (const st of studyIndex.studies) {
      if (scope === 'examples' && /^Studies\d*\.cpp$/i.test(st.file)) continue
      if (st.name.toLowerCase().includes(qLower) || st.graphName.toLowerCase().includes(qLower)) {
        studyMatches.push(st)
        if (studyMatches.length >= 15) break
      }
    }
  }

  // Determine files to scan
  const filesToScan: string[] = []
  if (scope === 'all' || scope === 'headers') {
    for (const h of OFFICIAL_HEADERS) {
      if (fs.existsSync(path.join(acsSourceDir, h))) filesToScan.push(h)
    }
  }
  if (scope === 'all' || scope === 'studies' || scope === 'examples') {
    for (const f of studyIndex.filesIndexed) {
      if (scope === 'examples' && /^Studies\d*\.cpp$/i.test(f)) continue
      filesToScan.push(f)
    }
  }

  // Build per-file study lookup to annotate line hits with enclosing scsf_ study
  const studiesByFile = new Map<string, StudyEntry[]>()
  for (const st of studyIndex.studies) {
    const arr = studiesByFile.get(st.file)
    if (arr) arr.push(st)
    else studiesByFile.set(st.file, [st])
  }

  const findEnclosing = (file: string, lineNo: number): StudyEntry | undefined => {
    const arr = studiesByFile.get(file)
    if (!arr) return undefined
    let lo = 0
    let hi = arr.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const cur = arr[mid]!
      if (lineNo < cur.startLine) hi = mid - 1
      else if (lineNo > cur.endLine) lo = mid + 1
      else return cur
    }
    return undefined
  }

  const codeHits: SearchHit[] = []
  let totalCodeHits = 0

  for (const file of filesToScan) {
    const full = path.join(acsSourceDir, file)
    let text: string
    try {
      text = readNormalized(full)
    } catch {
      continue
    }
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; ++i) {
      const line = lines[i]!
      if (!matcher(line)) continue
      totalCodeHits += 1
      if (codeHits.length < limit) {
        const enc = findEnclosing(file, i + 1)
        codeHits.push({
          file,
          line: i + 1,
          studyName: enc?.name,
          graphName: enc?.graphName || undefined,
          snippet: line.trim().slice(0, 180),
        })
      }
    }
  }

  return {
    query: q,
    scope,
    studyMatches,
    codeHits,
    totalCodeHits,
    truncated: totalCodeHits > codeHits.length,
  }
}

export interface ReadSourceResult {
  file: string
  resolvedPath: string
  startLine: number
  endLine: number
  totalLines: number
  hasMore: boolean
  nextStartLine: number | null
  content: string
}

const MAX_READ_LINES = 200
const MAX_READ_CHARS = 5600

export function readSierraSource(
  acsSourceDir: string,
  extraRoots: string[],
  studyIndex: StudyIndex,
  options: { file?: string; studyName?: string; startLine?: number; endLine?: number }
): ReadSourceResult {
  let targetFile = options.file?.trim()
  let reqStart = options.startLine ?? 1
  let reqEnd = options.endLine

  if (options.studyName) {
    const q = options.studyName.trim().toLowerCase()
    const exact =
      studyIndex.studies.find((s) => s.name.toLowerCase() === q) ??
      studyIndex.studies.find((s) => s.name.toLowerCase() === `scsf_${q}`) ??
      studyIndex.studies.find((s) => s.graphName.toLowerCase() === q) ??
      studyIndex.studies.find((s) => s.name.toLowerCase().includes(q) || s.graphName.toLowerCase().includes(q))
    if (!exact) {
      throw new Error(`Study "${options.studyName}" not found in local ACS_Source study index.`)
    }
    targetFile = exact.file
    if (options.startLine === undefined) reqStart = exact.startLine
    if (options.endLine === undefined) reqEnd = exact.endLine
  }

  if (!targetFile) {
    throw new Error('Provide either "file" or "studyName" to read_sierra_source.')
  }

  // Allow relative filename inside ACS_Source or absolute path within allowed roots
  const candidate = path.isAbsolute(targetFile) ? targetFile : path.join(acsSourceDir, targetFile)
  const { resolvedPath, text } = readFileSafe(candidate, {
    allowedRoots: [acsSourceDir, ...extraRoots],
    allowedExtensions: ['.h', '.hpp', '.cpp', '.c', '.cc', '.cxx', '.txt'],
    maxBytes: 12 * 1024 * 1024,
  })

  const lines = text.split('\n')
  const totalLines = lines.length
  const startLine = Math.min(Math.max(1, Math.floor(reqStart)), Math.max(1, totalLines))
  const desiredEnd = reqEnd !== undefined ? Math.min(totalLines, Math.max(startLine, Math.floor(reqEnd))) : Math.min(totalLines, startLine + MAX_READ_LINES - 1)
  const cappedEnd = Math.min(desiredEnd, startLine + MAX_READ_LINES - 1)

  const outLines: string[] = []
  let chars = 0
  let actualEnd = startLine - 1
  for (let ln = startLine; ln <= cappedEnd; ++ln) {
    const formatted = `${ln}: ${lines[ln - 1]!}`
    if (outLines.length > 0 && chars + formatted.length + 1 > MAX_READ_CHARS) {
      break
    }
    outLines.push(formatted)
    chars += formatted.length + 1
    actualEnd = ln
  }

  const hasMore = actualEnd < (reqEnd !== undefined ? Math.min(totalLines, reqEnd) : totalLines)
  return {
    file: path.basename(resolvedPath),
    resolvedPath,
    startLine,
    endLine: actualEnd,
    totalLines,
    hasMore,
    nextStartLine: hasMore ? actualEnd + 1 : null,
    content: outLines.join('\n'),
  }
}
