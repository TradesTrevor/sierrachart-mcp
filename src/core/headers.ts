import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomic } from './paths.js'

export const OFFICIAL_HEADERS = [
  'sierrachart.h',
  'scstructures.h',
  'scdatetime.h',
  'scconstants.h',
  'VAPContainer.h',
  'SCString.h',
  'SCStudyFunctions.h',
  'ACSILTypes.h',
  'ACSILDepthBars.h',
  'ACSILCustomChartBars.h',
  'SCSymbolData.h',
  'IntradayRecord.h',
  'sccolors.h',
  'CandleStickPatternNames.h',
] as const

export type SymbolKind =
  | 'method'
  | 'fn_ptr'
  | 'field'
  | 'struct'
  | 'enum'
  | 'enum_value'
  | 'typedef'
  | 'macro'
  | 'constant'

export interface SymbolEntry {
  name: string
  kind: SymbolKind
  signature: string
  parentPath: string
  file: string
  line: number
  endLine?: number
  comment?: string
  deprecated?: string
  condition?: string
}

export interface StructSummary {
  name: string
  qualifiedName: string
  kind: 'struct' | 'class' | 'enum' | 'union'
  file: string
  startLine: number
  endLine: number
  members: SymbolEntry[]
}

export interface ParserSelfCheck {
  degraded: boolean
  rawFnPtrCount: number
  parsedFnPtrCount: number
  rawStructCount: number
  parsedStructCount: number
  notes: string[]
}

export interface HeaderIndex {
  schemaVersion: number
  appVersion: string | null
  scDllVersion: string | null
  chartArrayDataType: string | null
  headerHash: string
  headerFiles: string[]
  symbols: Record<string, SymbolEntry[]>
  structs: Record<string, StructSummary>
  defines: Record<string, { value: string; file: string; line: number }>
  selfCheck: ParserSelfCheck
}

const INDEX_SCHEMA_VERSION = 3

function readNormalized(filePath: string): string {
  const buf = fs.readFileSync(filePath)
  let text = buf.toString('utf8')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

export function computeHeaderSetHash(acsSourceDir: string): { hash: string; presentFiles: string[] } {
  const h = crypto.createHash('sha256')
  const presentFiles: string[] = []
  for (const name of OFFICIAL_HEADERS) {
    const full = path.join(acsSourceDir, name)
    if (!fs.existsSync(full)) continue
    presentFiles.push(name)
    h.update(name + '\n')
    h.update(fs.readFileSync(full))
  }
  return { hash: h.digest('hex'), presentFiles }
}

/**
 * Strip C/C++ comments from a single line while preserving string literals,
 * updating block-comment state across lines.
 */
export function stripCommentsLine(line: string, state: { inBlock: boolean }): string {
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
      out += ch
      if (ch === '\\' && i + 1 < line.length) {
        out += line[i + 1]!
        i += 2
        continue
      }
      if (ch === inStr) inStr = null
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      inStr = ch
      out += ch
      i += 1
      continue
    }
    if (ch === '/' && next === '/') {
      break
    }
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

interface ScopeFrame {
  kind: 'namespace' | 'struct' | 'class' | 'union' | 'enum' | 'block'
  name: string
  qualifiedName: string
  startLine: number
  braceDepth: number
  structKey?: string
}

function addSymbol(map: Record<string, SymbolEntry[]>, entry: SymbolEntry): void {
  const list = Object.prototype.hasOwnProperty.call(map, entry.name) ? map[entry.name] : undefined
  if (list) {
    // Avoid exact duplicate at same file+line
    if (!list.some((e) => e.file === entry.file && e.line === entry.line && e.kind === entry.kind)) {
      list.push(entry)
    }
  } else {
    map[entry.name] = [entry]
  }
}

function cleanSig(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

function extractDeprecated(stmt: string): string | undefined {
  const m = /DEPRECATED\s*\(\s*"([^"]*)"\s*\)/.exec(stmt)
  if (m) return m[1] || 'deprecated'
  if (/\bDEPRECATED\b/.test(stmt)) return 'deprecated'
  return undefined
}

function parseSingleHeader(
  fileName: string,
  text: string,
  symbols: Record<string, SymbolEntry[]>,
  structs: Record<string, StructSummary>,
  defines: Record<string, { value: string; file: string; line: number }>
): { rawFnPtrs: number; parsedFnPtrs: number; rawStructs: number; parsedStructs: number } {
  const lines = text.split('\n')
  const rawFnPtrs = (text.match(/\(\s*SCDLLCALL\s*\*\s*[A-Za-z_]\w*\s*\)/g) ?? []).length
  const rawStructs = (text.match(/^\s*(?:struct|class)\s+[A-Za-z_]\w*\b(?!\s*;)/gm) ?? []).length

  let parsedFnPtrs = 0
  let parsedStructs = 0

  const commentState = { inBlock: false }
  const scopes: ScopeFrame[] = []
  let braceDepth = 0

  // Track #if 0 skip depth + current active #ifdef condition label
  let ifZeroDepth = 0
  const condStack: string[] = []

  // Multi-line statement accumulator at current struct/namespace declaration level
  let stmtBuf = ''
  let stmtStartLine = 0
  let pendingComment: string[] = []
  let pendingContainer: { kind: 'namespace' | 'struct' | 'class' | 'union' | 'enum'; name: string; line: number } | null = null

  const currentParentPath = (): string => {
    const parts: string[] = []
    for (const sc of scopes) {
      if (sc.kind !== 'block' && sc.name) parts.push(sc.name)
    }
    return parts.join('::')
  }

  const currentStructFrame = (): ScopeFrame | undefined => {
    for (let i = scopes.length - 1; i >= 0; --i) {
      const f = scopes[i]!
      if (f.kind === 'struct' || f.kind === 'class' || f.kind === 'union' || f.kind === 'enum') {
        return f
      }
      if (f.kind === 'block') return undefined
    }
    return undefined
  }

  const inFunctionBody = (): boolean => scopes.some((s) => s.kind === 'block')

  const activeCondition = (): string | undefined => {
    for (let i = condStack.length - 1; i >= 0; --i) {
      const c = condStack[i]!
      // Ignore standard header include guards (e.g. _SCSTRUCTURES_H_, _SIERRACHART_H_)
      if (/^_?[A-Z0-9_]+_H_?$/.test(c)) continue
      return c
    }
    return undefined
  }

  const flushStatement = (rawStmt: string, lineNo: number) => {
    const stmt = cleanSig(rawStmt)
    if (!stmt || stmt === ';') return
    if (inFunctionBody()) return

    const parent = currentParentPath()
    const activeCond = activeCondition()
    const comment = pendingComment.length > 0 ? pendingComment.slice(-3).join(' ').slice(0, 240) : undefined
    const deprecated = extractDeprecated(stmt)
    const owner = currentStructFrame()

    // 1. typedef
    const tdMatch = /^typedef\s+.+?\b([A-Za-z_]\w*)\s*;?$/.exec(stmt)
    if (tdMatch && tdMatch[1]) {
      const entry: SymbolEntry = {
        name: tdMatch[1],
        kind: 'typedef',
        signature: stmt,
        parentPath: parent,
        file: fileName,
        line: lineNo,
        comment,
        deprecated,
        condition: activeCond,
      }
      addSymbol(symbols, entry)
      if (owner?.structKey && structs[owner.structKey]) structs[owner.structKey]!.members.push(entry)
      return
    }

    // 2. Function pointer member: RetType (SCDLLCALL* Name)(Args);
    const fpMatch = /\(\s*SCDLLCALL\s*\*\s*([A-Za-z_]\w*)\s*\)\s*\(/.exec(stmt)
    if (fpMatch && fpMatch[1]) {
      parsedFnPtrs += 1
      const entry: SymbolEntry = {
        name: fpMatch[1],
        kind: 'fn_ptr',
        signature: stmt,
        parentPath: parent,
        file: fileName,
        line: lineNo,
        comment,
        deprecated,
        condition: activeCond,
      }
      addSymbol(symbols, entry)
      if (owner?.structKey && structs[owner.structKey]) structs[owner.structKey]!.members.push(entry)
      return
    }

    // 3. Method / function declaration (ending in ;)
    const fnMatch = /(?:^|[\s*&])([A-Za-z_]\w*|operator\s*[^\s(]+)\s*\([^)]*\)\s*(?:const)?\s*(?:=\s*0)?\s*;$/.exec(stmt)
    if (fnMatch && fnMatch[1] && !/^(?:return|if|while|for|switch|typedef|using)\b/.test(stmt)) {
      const name = fnMatch[1].replace(/\s+/g, '')
      const entry: SymbolEntry = {
        name,
        kind: 'method',
        signature: stmt,
        parentPath: parent,
        file: fileName,
        line: lineNo,
        comment,
        deprecated,
        condition: activeCond,
      }
      addSymbol(symbols, entry)
      if (owner?.structKey && structs[owner.structKey]) structs[owner.structKey]!.members.push(entry)
      return
    }

    // 4. Constexpr / static const / member field inside struct/namespace
    const fieldClean = stmt.replace(/=[^;]+;/, ';').replace(/\[[^\]]*\]/g, '')
    const fieldMatch = /\b([A-Za-z_]\w*)\s*;$/.exec(fieldClean)
    if (fieldMatch && fieldMatch[1] && !/^(?:friend|using|public|private|protected|struct|class|enum|union)\b/.test(stmt)) {
      const isConst = /\b(?:constexpr|const)\b/.test(stmt) && !owner
      const entry: SymbolEntry = {
        name: fieldMatch[1],
        kind: isConst ? 'constant' : 'field',
        signature: stmt,
        parentPath: parent,
        file: fileName,
        line: lineNo,
        comment,
        deprecated,
        condition: activeCond,
      }
      addSymbol(symbols, entry)
      if (owner?.structKey && structs[owner.structKey]) structs[owner.structKey]!.members.push(entry)
    }
  }

  for (let idx = 0; idx < lines.length; ++idx) {
    const lineNo = idx + 1
    const rawLine = lines[idx]!
    const trimmedRaw = rawLine.trim()

    // Capture doc comments right before declarations
    if (!commentState.inBlock && trimmedRaw.startsWith('//')) {
      const cText = trimmedRaw.replace(/^\/\/+\s*/, '').trim()
      if (cText && !/^[-=*]{4,}$/.test(cText)) {
        pendingComment.push(cText)
        if (pendingComment.length > 4) pendingComment.shift()
      }
      continue
    }

    const code = stripCommentsLine(rawLine, commentState).trim()

    // Handle preprocessor directives
    if (code.startsWith('#')) {
      if (/^#\s*if\s+0\b/.test(code)) {
        ifZeroDepth += 1
        continue
      }
      if (ifZeroDepth > 0) {
        if (/^#\s*(?:if|ifdef|ifndef)\b/.test(code)) ifZeroDepth += 1
        else if (/^#\s*else\b/.test(code) && ifZeroDepth === 1) ifZeroDepth = 0
        else if (/^#\s*elif\b/.test(code) && ifZeroDepth === 1 && !/^#\s*elif\s+0\b/.test(code)) ifZeroDepth = 0
        else if (/^#\s*endif\b/.test(code)) ifZeroDepth -= 1
        continue
      }
      const ifm = /^#\s*(?:ifdef|ifndef|if)\s+(.+)$/.exec(code)
      if (ifm && ifm[1]) {
        condStack.push(ifm[1].trim())
        continue
      }
      if (/^#\s*(?:else|elif)\b/.test(code)) {
        continue
      }
      if (/^#\s*endif\b/.test(code)) {
        condStack.pop()
        continue
      }
      const defm = /^#\s*define\s+([A-Za-z_]\w*(?:\([^)]*\))?)(?:\s+(.*))?$/.exec(code)
      if (defm && defm[1]) {
        const rawMacro = defm[1]
        const macroName = rawMacro.split('(')[0]!
        const val = (defm[2] ?? '').trim()
        defines[macroName] = { value: val, file: fileName, line: lineNo }
        addSymbol(symbols, {
          name: macroName,
          kind: 'macro',
          signature: `#define ${rawMacro}${val ? ' ' + val : ''}`,
          parentPath: currentParentPath(),
          file: fileName,
          line: lineNo,
          comment: pendingComment.length > 0 ? pendingComment.slice(-2).join(' ').slice(0, 200) : undefined,
          condition: activeCondition(),
        })
        pendingComment = []
      }
      continue
    }

    if (ifZeroDepth > 0) continue
    if (!code) {
      if (!stmtBuf) pendingComment = []
      continue
    }

    // Enum body value parsing when inside an enum scope
    const topScope = scopes[scopes.length - 1]
    if (topScope && topScope.kind === 'enum' && !code.includes('{') && !code.includes('}')) {
      const cleaned = code.replace(/^,\s*/, '')
      const parts = cleaned.split(',')
      for (const part of parts) {
        const p = part.trim()
        const em = /^([A-Za-z_]\w*)(?:\s*=\s*(.+))?$/.exec(p)
        if (em && em[1]) {
          const entry: SymbolEntry = {
            name: em[1],
            kind: 'enum_value',
            signature: em[2] ? `${em[1]} = ${em[2].trim()}` : em[1],
            parentPath: currentParentPath(),
            file: fileName,
            line: lineNo,
          }
          addSymbol(symbols, entry)
          if (topScope.structKey && structs[topScope.structKey]) {
            structs[topScope.structKey]!.members.push(entry)
          }
        }
      }
      continue
    }

    // Handle enum values on the same line as `{` (Sierra style: `{ BHCS_BAR_HAS_CLOSED = 2`)
    if (topScope && topScope.kind === 'enum' && code.includes('}')) {
      const beforeBrace = code.split('}')[0]!.trim()
      if (beforeBrace) {
        const em = /^,?\s*([A-Za-z_]\w*)(?:\s*=\s*(.+))?$/.exec(beforeBrace)
        if (em && em[1]) {
          const entry: SymbolEntry = {
            name: em[1],
            kind: 'enum_value',
            signature: em[2] ? `${em[1]} = ${em[2].trim()}` : em[1],
            parentPath: currentParentPath(),
            file: fileName,
            line: lineNo,
          }
          addSymbol(symbols, entry)
          if (topScope.structKey && structs[topScope.structKey]) {
            structs[topScope.structKey]!.members.push(entry)
          }
        }
      }
    }

    // Detect namespace / struct / class / union / enum headers when not inside function body
    if (!inFunctionBody() && !stmtBuf) {
      const nsMatch = /^namespace\s+([A-Za-z_]\w*)\b/.exec(code)
      const stMatch = /^(struct|class|union)\s+([A-Za-z_]\w*)?(?:\s*:\s*[^{;]+)?(?=\s*\{|$)/.exec(code)
      const enMatch = /^enum(?:\s+class)?\s+([A-Za-z_]\w*)?(?:\s*:\s*[A-Za-z0-9_:\s]+)?(?=\s*\{|$)/.exec(code)
      if (nsMatch && nsMatch[1]) {
        pendingContainer = { kind: 'namespace', name: nsMatch[1], line: lineNo }
      } else if (stMatch && !code.endsWith(';')) {
        pendingContainer = { kind: stMatch[1] as 'struct' | 'class' | 'union', name: stMatch[2] ?? '', line: lineNo }
      } else if (enMatch && !code.endsWith(';')) {
        pendingContainer = { kind: 'enum', name: enMatch[1] ?? '', line: lineNo }
      }
    }

    // Inline method header before opening `{` inside a struct/namespace (e.g., `int GetBarHasClosedStatus(int BarIndex) {`)
    if (!inFunctionBody() && !pendingContainer && code.includes('{')) {
      const before = cleanSig((stmtBuf + ' ' + code.slice(0, code.indexOf('{'))).trim())
      const inlineFn = /(?:^|[\s*&])([A-Za-z_]\w*|operator\s*[^\s(]+)\s*\([^)]*\)\s*(?:const)?$/.exec(before)
      if (inlineFn && inlineFn[1] && !/^(?:if|while|for|switch|catch|namespace|struct|class|union|enum)\b/.test(before)) {
        const name = inlineFn[1].replace(/\s+/g, '')
        const owner = currentStructFrame()
        const entry: SymbolEntry = {
          name,
          kind: 'method',
          signature: before,
          parentPath: currentParentPath(),
          file: fileName,
          line: stmtStartLine || lineNo,
          comment: pendingComment.length > 0 ? pendingComment.slice(-3).join(' ').slice(0, 240) : undefined,
          deprecated: extractDeprecated(before),
          condition: activeCondition(),
        }
        addSymbol(symbols, entry)
        if (owner?.structKey && structs[owner.structKey]) structs[owner.structKey]!.members.push(entry)
        stmtBuf = ''
        stmtStartLine = 0
        pendingComment = []
      }
    }

    // Track braces char-by-char (ignoring strings/char literals)
    let inStr: '"' | "'" | null = null
    let sawBrace = false
    for (let i = 0; i < code.length; ++i) {
      const ch = code[i]!
      if (inStr) {
        if (ch === '\\') {
          i += 1
          continue
        }
        if (ch === inStr) inStr = null
        continue
      }
      if (ch === '"' || ch === "'") {
        inStr = ch
        continue
      }
      if (ch === '{') {
        sawBrace = true
        braceDepth += 1
        if (pendingContainer) {
          const parent = currentParentPath()
          const qName = pendingContainer.name
            ? parent
              ? `${parent}::${pendingContainer.name}`
              : pendingContainer.name
            : parent
          let structKey: string | undefined
          if (pendingContainer.kind !== 'namespace' && pendingContainer.name) {
            if (pendingContainer.kind === 'struct' || pendingContainer.kind === 'class') parsedStructs += 1
            structKey = qName
            structs[structKey] = {
              name: pendingContainer.name,
              qualifiedName: qName,
              kind: pendingContainer.kind,
              file: fileName,
              startLine: pendingContainer.line,
              endLine: pendingContainer.line,
              members: [],
            }
            addSymbol(symbols, {
              name: pendingContainer.name,
              kind: pendingContainer.kind === 'enum' ? 'enum' : 'struct',
              signature: `${pendingContainer.kind} ${pendingContainer.name}`,
              parentPath: parent,
              file: fileName,
              line: pendingContainer.line,
              comment: pendingComment.length > 0 ? pendingComment.slice(-3).join(' ').slice(0, 240) : undefined,
            })
            // Handle enum value(s) right after `{` on same line (e.g. `enum Foo { A = 1, B = 2 };`)
            if (pendingContainer.kind === 'enum') {
              const afterOpen = code.slice(i + 1).replace(/}.*$/, '').trim()
              for (const part of afterOpen.split(',')) {
                const em = /^([A-Za-z_]\w*)(?:\s*=\s*(.+))?$/.exec(part.trim())
                if (em && em[1]) {
                  const entry: SymbolEntry = {
                    name: em[1],
                    kind: 'enum_value',
                    signature: em[2] ? `${em[1]} = ${em[2].trim()}` : em[1],
                    parentPath: qName,
                    file: fileName,
                    line: lineNo,
                  }
                  addSymbol(symbols, entry)
                  structs[structKey]!.members.push(entry)
                }
              }
            }
          }
          scopes.push({
            kind: pendingContainer.kind,
            name: pendingContainer.name,
            qualifiedName: qName,
            startLine: pendingContainer.line,
            braceDepth,
            structKey,
          })
          pendingContainer = null
          pendingComment = []
          stmtBuf = ''
          stmtStartLine = 0
        } else {
          scopes.push({
            kind: 'block',
            name: '',
            qualifiedName: currentParentPath(),
            startLine: lineNo,
            braceDepth,
          })
          stmtBuf = ''
          stmtStartLine = 0
        }
      } else if (ch === '}') {
        sawBrace = true
        const top = scopes[scopes.length - 1]
        if (top && top.braceDepth === braceDepth) {
          scopes.pop()
          if (top.structKey && structs[top.structKey]) {
            structs[top.structKey]!.endLine = lineNo
            // Update endLine on matching struct/enum symbol
            const list = symbols[top.name]
            const sym = list?.find((s) => s.file === fileName && s.line === top.startLine)
            if (sym) sym.endLine = lineNo
          }
        }
        braceDepth = Math.max(0, braceDepth - 1)
        stmtBuf = ''
        stmtStartLine = 0
        pendingComment = []
      }
    }

    if (sawBrace) continue
    if (inFunctionBody()) continue
    if (pendingContainer) continue
    if (/^(?:public|private|protected)\s*:/.test(code)) continue

    // Accumulate multi-line declaration until `;`
    if (!stmtBuf) stmtStartLine = lineNo
    stmtBuf += (stmtBuf ? ' ' : '') + code
    if (code.includes(';')) {
      // Split if multiple `;`-terminated statements on one line
      const parts = stmtBuf.split(';')
      for (let p = 0; p < parts.length - 1; ++p) {
        flushStatement(parts[p]! + ';', stmtStartLine)
      }
      stmtBuf = parts[parts.length - 1]!.trim()
      stmtStartLine = stmtBuf ? lineNo : 0
      pendingComment = []
    }
  }

  return { rawFnPtrs, parsedFnPtrs, rawStructs, parsedStructs }
}

export function buildHeaderIndex(acsSourceDir: string, appVersion: string | null, cacheDir?: string): HeaderIndex {
  const { hash, presentFiles } = computeHeaderSetHash(acsSourceDir)

  if (cacheDir) {
    const cacheFile = path.join(cacheDir, 'cache', `headers-${hash.slice(0, 12)}.json`)
    try {
      if (fs.existsSync(cacheFile)) {
        const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as HeaderIndex
        if (cached.schemaVersion === INDEX_SCHEMA_VERSION && cached.headerHash === hash) {
          cached.appVersion = appVersion
          return cached
        }
      }
    } catch {
      // rebuild cache on parse error
    }
  }

  const symbols: Record<string, SymbolEntry[]> = Object.create(null) as Record<string, SymbolEntry[]>
  const structs: Record<string, StructSummary> = Object.create(null) as Record<string, StructSummary>
  const defines: Record<string, { value: string; file: string; line: number }> = Object.create(null) as Record<
    string,
    { value: string; file: string; line: number }
  >

  let totalRawFnPtr = 0
  let totalParsedFnPtr = 0
  let totalRawStruct = 0
  let totalParsedStruct = 0

  for (const fileName of presentFiles) {
    const full = path.join(acsSourceDir, fileName)
    const text = readNormalized(full)
    const stats = parseSingleHeader(fileName, text, symbols, structs, defines)
    totalRawFnPtr += stats.rawFnPtrs
    totalParsedFnPtr += stats.parsedFnPtrs
    totalRawStruct += stats.rawStructs
    totalParsedStruct += stats.parsedStructs
  }

  const scDllVersion = defines['SC_DLL_VERSION']?.value ?? null
  let chartArrayDataType: string | null = null
  const tdList = symbols['t_ChartArrayDataType']
  if (tdList && tdList[0]) {
    const m = /typedef\s+(.+?)\s+t_ChartArrayDataType\b/.exec(tdList[0].signature)
    chartArrayDataType = m?.[1]?.trim() ?? tdList[0].signature
  }

  const notes: string[] = []
  const fnPtrRatio = totalRawFnPtr > 0 ? totalParsedFnPtr / totalRawFnPtr : 1
  const structRatio = totalRawStruct > 0 ? totalParsedStruct / totalRawStruct : 1
  if (totalRawFnPtr >= 10 && fnPtrRatio < 0.9) {
    notes.push(`Parsed ${totalParsedFnPtr}/${totalRawFnPtr} (SCDLLCALL*) declarations - Sierra may have changed header syntax.`)
  }
  if (totalRawStruct >= 10 && structRatio < 0.85) {
    notes.push(`Parsed ${totalParsedStruct}/${totalRawStruct} struct/class declarations.`)
  }

  const index: HeaderIndex = {
    schemaVersion: INDEX_SCHEMA_VERSION,
    appVersion,
    scDllVersion,
    chartArrayDataType,
    headerHash: hash,
    headerFiles: presentFiles,
    symbols,
    structs,
    defines,
    selfCheck: {
      degraded: notes.length > 0,
      rawFnPtrCount: totalRawFnPtr,
      parsedFnPtrCount: totalParsedFnPtr,
      rawStructCount: totalRawStruct,
      parsedStructCount: totalParsedStruct,
      notes,
    },
  }

  if (cacheDir) {
    try {
      const dir = path.join(cacheDir, 'cache')
      writeFileAtomic(path.join(dir, `headers-${hash.slice(0, 12)}.json`), JSON.stringify(index))
    } catch {
      // non-fatal cache write failure
    }
  }

  return index
}

export interface LookupResult {
  matches: Array<SymbolEntry & { members?: SymbolEntry[] }>
  totalMatches: number
  degraded: boolean
}

export function lookupAcsil(
  index: HeaderIndex,
  query: string,
  options?: { kind?: string; header?: string; detail?: 'summary' | 'full'; limit?: number }
): LookupResult {
  // Normalize common caller prefixes like `sc.MethodName` or `sc->MethodName`
  const q = query.trim().replace(/^sc(?:\.|->)/, '')
  const qLower = q.toLowerCase()
  const limit = Math.min(Math.max(options?.limit ?? 12, 1), 50)
  const detail = options?.detail ?? 'summary'

  const scored: Array<{ score: number; entry: SymbolEntry }> = []

  for (const [name, list] of Object.entries(index.symbols)) {
    const nLower = name.toLowerCase()
    for (const entry of list) {
      if (options?.kind && options.kind !== 'any' && entry.kind !== options.kind) continue
      if (options?.header && entry.file.toLowerCase() !== options.header.toLowerCase()) continue

      let score = 0
      const fullName = entry.parentPath ? `${entry.parentPath}::${name}` : name
      const fLower = fullName.toLowerCase()

      if (nLower === qLower || fLower === qLower) score = 100
      else if (nLower.startsWith(qLower)) score = 80
      else if (nLower.includes(qLower)) score = 60
      else if (fLower.includes(qLower)) score = 45
      else if (entry.signature.toLowerCase().includes(qLower)) score = 25
      else continue

      // Prefer structs/methods/fn_ptrs over incidental macro hits on exact match
      if (entry.kind === 'struct' || entry.kind === 'fn_ptr' || entry.kind === 'method') score += 5
      scored.push({ score, entry })
    }
  }

  scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name) || a.entry.line - b.entry.line)

  const sliced = scored.slice(0, limit).map(({ entry }) => {
    if (entry.kind === 'struct' || entry.kind === 'enum') {
      const qKey = entry.parentPath ? `${entry.parentPath}::${entry.name}` : entry.name
      const st = index.structs[qKey] ?? Object.values(index.structs).find((s) => s.name === entry.name && s.file === entry.file)
      if (st) {
        const cap = detail === 'full' ? 200 : 30
        return { ...entry, members: st.members.slice(0, cap) }
      }
    }
    return { ...entry }
  })

  return {
    matches: sliced,
    totalMatches: scored.length,
    degraded: index.selfCheck.degraded,
  }
}

export interface BatchLookupResult {
  appVersion: string | null
  scDllVersion: string | null
  chartArrayDataType: string | null
  degraded: boolean
  results: Record<string, { matches: Array<SymbolEntry & { members?: SymbolEntry[] }>; totalMatches: number }>
}

/**
 * Batch lookup up to 12 ACSIL symbols in one call with a single shared header metadata envelope.
 */
export function lookupAcsilBatch(
  index: HeaderIndex,
  rawQueries: string[],
  options?: { kind?: string; header?: string; detail?: 'summary' | 'full'; limitPerQuery?: number }
): BatchLookupResult {
  const unique = Array.from(new Set(rawQueries.map((q) => q.trim()).filter(Boolean))).slice(0, 12)
  const perLimit = Math.min(Math.max(options?.limitPerQuery ?? 3, 1), 10)
  const results: Record<string, { matches: Array<SymbolEntry & { members?: SymbolEntry[] }>; totalMatches: number }> = {}
  for (const q of unique) {
    const r = lookupAcsil(index, q, {
      kind: options?.kind,
      header: options?.header,
      detail: options?.detail ?? 'summary',
      limit: perLimit,
    })
    const compactMatches =
      (options?.detail ?? 'summary') === 'summary'
        ? r.matches.map((m) => (m.members && m.members.length > 12 ? { ...m, members: m.members.slice(0, 12) } : m))
        : r.matches
    results[q] = { matches: compactMatches, totalMatches: r.totalMatches }
  }
  return {
    appVersion: index.appVersion,
    scDllVersion: index.scDllVersion,
    chartArrayDataType: index.chartArrayDataType,
    degraded: index.selfCheck.degraded,
    results,
  }
}
