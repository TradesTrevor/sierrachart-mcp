import { stripCommentsLine, type HeaderIndex } from './headers.js'

export type LintSeverity = 'error' | 'warning' | 'info'

export interface LintFinding {
  rule: string
  severity: LintSeverity
  line: number
  message: string
  fix: string
  headerEvidence?: string
}

export interface LintResult {
  file: string
  sierraAppVersion: string | null
  scDllVersion: string | null
  chartArrayDataType: string | null
  findingCount: number
  errorCount: number
  warningCount: number
  findings: LintFinding[]
}

function inRange(lineNo: number, startLine?: number, endLine?: number): boolean {
  if (startLine !== undefined && lineNo < startLine) return false
  if (endLine !== undefined && lineNo > endLine) return false
  return true
}

/**
 * Parse inline suppression directives:
 *   // sclint-disable rule-a, rule-b -- reason        (suppresses on the same line)
 *   // sclint-disable-line rule-a -- reason           (alias for same line)
 *   // sclint-disable-next-line rule-a -- reason      (suppresses on the next line)
 * Omitting rule names suppresses all rules on that line.
 */
function buildDisableMap(rawLines: string[]): Map<number, Set<string>> {
  const disabled = new Map<number, Set<string>>()
  const add = (lineNo: number, rulesRaw: string) => {
    let set = disabled.get(lineNo)
    if (!set) {
      set = new Set<string>()
      disabled.set(lineNo, set)
    }
    const withoutReason = rulesRaw.replace(/(?:^|\s)--.*$/, '').trim()
    const items = withoutReason
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (items.length === 0) set.add('*')
    else for (const r of items) set.add(r)
  }

  for (let i = 0; i < rawLines.length; ++i) {
    const lineNo = i + 1
    const raw = rawLines[i]!
    const nextM = /\/\/\s*sclint-disable-next-line(?:\s+(.*))?$/i.exec(raw)
    if (nextM) {
      add(lineNo + 1, nextM[1] ?? '')
      continue
    }
    const sameM = /\/\/\s*sclint-disable(?:-line)?(?:\s+(.*))?$/i.exec(raw)
    if (sameM) {
      add(lineNo, sameM[1] ?? '')
    }
  }
  return disabled
}

/**
 * Replace string and char literal contents with spaces so brace counting is never
 * skewed by `"{"` or `'}'` inside literals.
 */
function stripStringAndCharLiterals(code: string): string {
  let out = ''
  let inDouble = false
  let inSingle = false
  for (let i = 0; i < code.length; ++i) {
    const ch = code[i]!
    if (inDouble) {
      if (ch === '\\' && i + 1 < code.length) {
        out += '  '
        i += 1
      } else if (ch === '"') {
        inDouble = false
        out += '"'
      } else {
        out += ' '
      }
      continue
    }
    if (inSingle) {
      if (ch === '\\' && i + 1 < code.length) {
        out += '  '
        i += 1
      } else if (ch === '\'') {
        inSingle = false
        out += '\''
      } else {
        out += ' '
      }
      continue
    }
    if (ch === '"') {
      inDouble = true
      out += '"'
    } else if (ch === '\'') {
      inSingle = true
      out += '\''
    } else {
      out += ch
    }
  }
  return out
}

/**
 * Header-adaptive & runtime-hazard static linter for Sierra Chart ACSIL C++ files (23 rules).
 * Version-sensitive rules query local HeaderIndex rather than hardcoded build tables.
 * Runtime-hazard rules catch silent runtime bugs that compile cleanly with 0 MSVC errors.
 */
export function lintStudySource(
  fileName: string,
  sourceText: string,
  index: HeaderIndex,
  options?: { startLine?: number; endLine?: number }
): LintResult {
  const rawLines = sourceText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const startLine = options?.startLine
  const endLine = options?.endLine
  const findings: LintFinding[] = []
  const disableMap = buildDisableMap(rawLines)

  // Strip comments string-safely across the entire file first so // /* or "/*" never corrupt scanning
  const commentState = { inBlock: false }
  const codeLines = rawLines.map((ln) => stripCommentsLine(ln, commentState))
  const strippedAll = codeLines.join('\n')

  const push = (f: LintFinding) => {
    if (!inRange(f.line, startLine, endLine)) return
    const sup = disableMap.get(f.line)
    if (sup && (sup.has('*') || sup.has(f.rule))) return
    findings.push(f)
  }

  // Track whether NOMINMAX is defined before #include "sierrachart.h"
  let hasNoMinMax = false
  let sierraIncludeLine = Infinity
  for (let i = 0; i < codeLines.length; ++i) {
    const t = codeLines[i]!.trim()
    if (/^#\s*define\s+NOMINMAX\b/.test(t) && i + 1 < sierraIncludeLine) hasNoMinMax = true
    if (/^#\s*include\s+[<"]sierrachart\.h[>"]/.test(t) && sierraIncludeLine === Infinity) {
      sierraIncludeLine = i + 1
    }
  }

  // Header-adaptive facts
  const hmsTimeDefined = Boolean(index.defines['HMS_TIME'])
  const sScStruct = index.structs['s_sc']
  const hasFreeDllField = sScStruct ? sScStruct.members.some((m) => m.name === 'FreeDLL') : true
  const v2StatsStruct =
    index.structs['n_ACSIL::s_TradeStatistics'] ??
    Object.values(index.structs).find((s) => s.name === 's_TradeStatistics')
  const v2HasTotalWinning = v2StatsStruct
    ? v2StatsStruct.members.some((m) => m.name === 'TotalWinningTrades')
    : false
  const isDoubleArrays = (index.chartArrayDataType ?? '').toLowerCase().includes('double')

  // Whole-file signals on comment-stripped text so commented-out lines cannot silence rules
  const hasMaintainTradeStats = /\bMaintainTradeStatisticsAndTradesData\s*=\s*(?:1|true)\b/.test(strippedAll)
  const hasLastCallCleanup = /\bLastCallToFunction\b/.test(strippedAll)
  const hasGdiReset = /p_GDIFunction\s*=\s*(?:nullptr|NULL|0)\b/.test(strippedAll)
  const hasDeleteCall = /\bdelete\b/.test(strippedAll)
  const usesV2TradeStats = /\bGetTradeStatisticsForSymbolV2\b|\bn_ACSIL::s_TradeStatistics\b/.test(strippedAll)
  const usesLegacyTradeStats = /\bs_ACSTradeStatistics\b/.test(strippedAll)
  const hasRecalcGuard = /\bIsFullRecalculation\b|\bDownloadingHistoricalData\b/.test(strippedAll)
  const hasLiveBarGuard =
    hasRecalcGuard ||
    /\bGetBarHasClosedStatus\b|\bsc\.Index\s*==\s*sc\.ArraySize\s*-\s*1\b|\bUpdateStartIndex\b/.test(strippedAll)
  const hasIndexWarmupGuard =
    /\bsc\.Index\s*(?:<|<=|>=|>|==)\s*(?:\d+|[A-Za-z_]\w*)\b|\bstd::max\s*\)\s*\(\s*0\s*,\s*sc\.Index\b/.test(
      strippedAll
    )
  const hasTimeThrottle =
    /\bGetCurrentDateTime\b|\bCurrentSystemDateTime\b|\bGetPersistentInt\b|\bGetPersistentDouble\b|\bSeconds\b|\bElapsed\b/.test(
      strippedAll
    )

  // Per-function SCString variable tracking (prevents cross-function false positives for scstring-variadic-format)
  const fnScStringVars = new Set<string>()
  let fileBraceDepth = 0

  // Track SCSFExport function brace scope (for mutable-static-state)
  let inStudyFn = false
  let studyBraceDepth = 0
  let pendingStudyFn = false

  // Track SetDefaults / LastCallToFunction one-shot blocks (for alert-or-log-without-recalc-guard)
  let pendingOneShotBlock = false
  let inOneShotBlock = false
  let oneShotBraceDepth = 0

  // Track brace-scoped for/while loops cleanly (avoid sticking true on braceless single-line loops)
  let pendingLoopHeader = false
  let loopBraceDepth = 0
  let inBraceLoop = false
  let sawSetTextFontInFile = false
  const measuredBeforeSetFontLines: number[] = []

  for (let i = 0; i < codeLines.length; ++i) {
    const lineNo = i + 1
    const code = codeLines[i]!
    const trimmed = code.trim()
    if (!trimmed) continue

    const braceSafeCode = stripStringAndCharLiterals(code)

    // Track overall file brace depth to scope SCString declarations per function
    const prevFileDepth = fileBraceDepth
    for (const ch of braceSafeCode) {
      if (ch === '{') fileBraceDepth += 1
      else if (ch === '}') fileBraceDepth = Math.max(0, fileBraceDepth - 1)
    }
    if (prevFileDepth === 0 && fileBraceDepth > 0) {
      fnScStringVars.clear()
    }
    // Collect SCString declarations inside the current function (excluding function prototypes & const char* vars)
    const scStrDeclRe = /\b(?:const\s+)?SCString\s*(?:&\s*)?([A-Za-z_]\w*)\b(?![\s*&]*\()/g
    for (const sm of braceSafeCode.matchAll(scStrDeclRe)) {
      if (sm[1]) fnScStringVars.add(sm[1])
    }
    // If a variable of another type shadows the name inside the same function, remove it from fnScStringVars
    const otherTypeDeclRe = /\b(?:const\s+)?(?:char\s*\*|std::string|int|double|float|bool)\s+([A-Za-z_]\w*)\b/g
    for (const om of braceSafeCode.matchAll(otherTypeDeclRe)) {
      if (om[1]) fnScStringVars.delete(om[1])
    }

    // Track whether we are inside an SCSFExport study function body
    if (/\bSCSFExport\s+scsf_[A-Za-z_]\w*\s*\(/.test(braceSafeCode) && !trimmed.endsWith(';')) {
      pendingStudyFn = true
    }
    if (pendingStudyFn || inStudyFn) {
      for (const ch of braceSafeCode) {
        if (ch === '{') {
          if (pendingStudyFn) {
            inStudyFn = true
            pendingStudyFn = false
          }
          studyBraceDepth += 1
        } else if (ch === '}' && inStudyFn) {
          studyBraceDepth -= 1
          if (studyBraceDepth <= 0) {
            inStudyFn = false
            studyBraceDepth = 0
          }
        }
      }
    }

    // Track if (sc.SetDefaults) / if (sc.LastCallToFunction) one-shot blocks
    const isOneShotCond = /\bif\s*\([^)]*\b(?:sc\.SetDefaults|sc\.LastCallToFunction)\b/.test(braceSafeCode)
    if (isOneShotCond && !inOneShotBlock) {
      pendingOneShotBlock = true
    }
    let sawOneShotOpenBrace = false
    if (pendingOneShotBlock || inOneShotBlock) {
      for (const ch of braceSafeCode) {
        if (ch === '{') {
          sawOneShotOpenBrace = true
          inOneShotBlock = true
          pendingOneShotBlock = false
          oneShotBraceDepth += 1
        } else if (ch === '}' && inOneShotBlock) {
          oneShotBraceDepth -= 1
          if (oneShotBraceDepth <= 0) {
            inOneShotBlock = false
            oneShotBraceDepth = 0
          }
        }
      }
    }

    // Rule 1: Bare std::max( / std::min( collides with Windows.h min/max macros from scstructures.h
    if (!hasNoMinMax) {
      const withoutSafeCalls = code.replace(/\(\s*std::(?:max|min)\s*\)/g, '')
      if (/\bstd::(?:max|min)\s*\(/.test(withoutSafeCalls)) {
        push({
          rule: 'bare-minmax-macro',
          severity: 'error',
          line: lineNo,
          message: 'Bare std::max(...) or std::min(...) breaks under Sierra headers because scstructures.h pulls in <windows.h> min/max macros.',
          fix: 'Wrap the function name in parentheses: (std::max)(a, b) or (std::min)(a, b).',
          headerEvidence: 'scstructures.h defines max/min macros when NOMINMAX is unset.',
        })
      }
    }

    // Rule 2: HMS_TIME removed in local headers
    if (!hmsTimeDefined && /\bHMS_TIME\s*\(/.test(code)) {
      push({
        rule: 'removed-macro-hms-time',
        severity: 'error',
        line: lineNo,
        message: 'HMS_TIME(...) is not defined in your local Sierra Chart headers (removed in 2980+).',
        fix: 'Replace HMS_TIME(h, m, s) with SCDateTime::HMSToTime(h, m, s).',
        headerEvidence: `HMS_TIME absent from local headers (appVersion=${index.appVersion ?? 'unknown'}, scDllVersion=${index.scDllVersion ?? 'unknown'}).`,
      })
    }

    // Rule 3: Unqualified HMSToTime(...) (C3861: must be SCDateTime::HMSToTime)
    if (/(?<![A-Za-z0-9_:.>])HMSToTime\s*\(/.test(code) && !/\bSCDateTime::HMSToTime\s*\(/.test(code)) {
      push({
        rule: 'unqualified-hms-to-time',
        severity: 'error',
        line: lineNo,
        message: 'HMSToTime(...) is a static member of SCDateTime and fails with C3861 when called unqualified.',
        fix: 'Qualify the call as SCDateTime::HMSToTime(h, m, s).',
        headerEvidence: 'scdatetime.h declares static int SCDateTime::HMSToTime(int Hour, int Minute, int Second).',
      })
    }

    // Rule 4: Removed sc.FreeDLL member in modern Sierra headers
    if (!hasFreeDllField && /\bsc\.FreeDLL\b/.test(code)) {
      push({
        rule: 'removed-freedll-member',
        severity: 'error',
        line: lineNo,
        message: 'sc.FreeDLL is not a member of s_sc in your local Sierra Chart headers (removed in modern builds).',
        fix: 'Remove `sc.FreeDLL = ...;` from sc.SetDefaults.',
        headerEvidence: `FreeDLL absent from s_sc in local headers (appVersion=${index.appVersion ?? 'unknown'}).`,
      })
    }

    // Rule 5: Legacy s_ACSTradeStatistics fields used with V2 s_TradeStatistics
    if (usesV2TradeStats && !usesLegacyTradeStats && !v2HasTotalWinning && /\.(?:TotalWinningTrades|TotalLosingTrades)\b/.test(code)) {
      push({
        rule: 'legacy-trade-stats-fields',
        severity: 'error',
        line: lineNo,
        message: 'TotalWinningTrades / TotalLosingTrades belong to legacy s_ACSTradeStatistics, not n_ACSIL::s_TradeStatistics (V2).',
        fix: 'Use TotalFlatToFlatTrades, TotalTrades, WinningTrades, or LosingTrades on n_ACSIL::s_TradeStatistics.',
        headerEvidence: v2StatsStruct
          ? `n_ACSIL::s_TradeStatistics verified in ${v2StatsStruct.file}:${v2StatsStruct.startLine}-${v2StatsStruct.endLine}.`
          : undefined,
      })
    }

    // Rule 6: GetTradeStatisticsForSymbolV2 without MaintainTradeStatisticsAndTradesData = 1
    if (/\bGetTradeStatisticsForSymbolV2\s*\(/.test(code) && !hasMaintainTradeStats) {
      push({
        rule: 'missing-maintain-trade-stats',
        severity: 'error',
        line: lineNo,
        message: 'GetTradeStatisticsForSymbolV2 returns zeros unless sc.MaintainTradeStatisticsAndTradesData = 1 is set in sc.SetDefaults.',
        fix: 'Add `sc.MaintainTradeStatisticsAndTradesData = 1;` inside `if (sc.SetDefaults)`.',
        headerEvidence: 'sierrachart.h defaults MaintainTradeStatisticsAndTradesData to 0.',
      })
    }

    // Rule 7: GDI callback assigned without teardown on HideStudy / LastCallToFunction
    if (/sc\.p_GDIFunction\s*=\s*(?!nullptr|NULL|0\b)[A-Za-z_]\w*/.test(code) && (!hasLastCallCleanup || !hasGdiReset)) {
      push({
        rule: 'missing-gdi-teardown',
        severity: 'warning',
        line: lineNo,
        message: 'sc.p_GDIFunction is registered without clearing it to nullptr on sc.LastCallToFunction / sc.HideStudy.',
        fix: 'Set `sc.p_GDIFunction = nullptr;` when `sc.LastCallToFunction || sc.HideStudy` to avoid ghost overlays or dangling callbacks.',
      })
    }

    // Rule 8: GDI SetTextFont inside a loop / GetTextSizeWithFont mismatch
    const isLoopStart = /\b(?:for|while)\s*\(/.test(braceSafeCode)
    if (isLoopStart && !inBraceLoop) {
      pendingLoopHeader = true
    }
    let sawOpenBrace = false
    if (pendingLoopHeader || inBraceLoop) {
      for (const ch of braceSafeCode) {
        if (ch === '{') {
          sawOpenBrace = true
          inBraceLoop = true
          pendingLoopHeader = false
          loopBraceDepth += 1
        } else if (ch === '}' && inBraceLoop) {
          loopBraceDepth -= 1
          if (loopBraceDepth <= 0) {
            inBraceLoop = false
            loopBraceDepth = 0
          }
        }
      }
      if ((inBraceLoop || pendingLoopHeader) && /\bSetTextFont\s*\(/.test(code)) {
        push({
          rule: 'gdi-set-font-in-loop',
          severity: 'warning',
          line: lineNo,
          message: 'Calling SetTextFont inside a GDI draw loop creates/reselects HFONT objects repeatedly and can cause DPI/height mismatches.',
          fix: 'Set a single font once before measuring/drawing, or use one consistent font per pass and measure with GetTextSize/GetTextHeight on the live HDC.',
        })
      }
      if (pendingLoopHeader && !sawOpenBrace && !isLoopStart && trimmed.endsWith(';')) {
        pendingLoopHeader = false
      }
    }

    if (/\bSetTextFont\s*\(/.test(code)) sawSetTextFontInFile = true
    if (/\bGetTextSizeWithFont\s*\(/.test(code)) {
      measuredBeforeSetFontLines.push(lineNo)
    }

    // Rule 9: Non-ASCII characters inside string literals passed to GDI/UseTool text (comment-stripped)
    if (/(?:\.Text\s*[.=]|DrawTextAt\s*\(|Format\s*\()/.test(code) && /"[^"]*[^\x20-\x7E][^"]*"/.test(code)) {
      push({
        rule: 'non-ascii-gdi-text',
        severity: 'warning',
        line: lineNo,
        message: 'Non-ASCII UTF-8 characters inside GDI / s_UseTool text can render as mojibake under Windows ANSI DrawTextA.',
        fix: 'Use pure ASCII characters (e.g., UP/DN, ->, |, +/-) for Sierra Chart on-chart text labels.',
      })
    }

    // Rule 10: GetBarHasClosedStatus(sc.ArraySize - 1) == BHCS_BAR_HAS_CLOSED (always false!)
    if (/GetBarHasClosedStatus\s*\([^)]*(?:ArraySize\s*-\s*1|LastIndex|LastIdx)\s*\)\s*==\s*BHCS_BAR_HAS_CLOSED/.test(code)) {
      push({
        rule: 'bhcs-closed-on-last-bar',
        severity: 'error',
        line: lineNo,
        message: 'sc.GetBarHasClosedStatus(sc.ArraySize - 1) == BHCS_BAR_HAS_CLOSED is always false in Sierra headers.',
        fix: 'Compare bar end timestamp against sc.GetCurrentDateTime() or check BarIndex < sc.ArraySize - 1 instead.',
        headerEvidence: 'sierrachart.h implements GetBarHasClosedStatus(i) as (i != ArraySize - 1 ? BHCS_BAR_HAS_CLOSED : BHCS_BAR_HAS_NOT_CLOSED).',
      })
    }

    // Rule 11: SetPersistentPointer with `new` without delete / LastCallToFunction cleanup
    if (/SetPersistentPointer\s*\([^)]*\bnew\b/.test(code) && (!hasLastCallCleanup || !hasDeleteCall)) {
      push({
        rule: 'persistent-pointer-leak',
        severity: 'warning',
        line: lineNo,
        message: 'Heap allocation stored in SetPersistentPointer without a matching delete inside `if (sc.LastCallToFunction)`.',
        fix: 'Delete the allocated pointer and call `sc.SetPersistentPointer(idx, nullptr)` when `sc.LastCallToFunction` is true.',
      })
    }

    // Rule 12: GetVolumeAtPriceDataForStudyProfile conflated with TPO letter counts
    if (/GetVolumeAtPriceDataForStudyProfile\s*\(/.test(code) && /\b(?:tpo|singleprint|single_print)\b/i.test(strippedAll)) {
      push({
        rule: 'vap-no-tpo',
        severity: 'warning',
        line: lineNo,
        message: 's_VolumeAtPriceV2 only contains Volume/Bid/Ask/Trades - it has NO per-price TPO letter count.',
        fix: 'Reconstruct per-price TPO counts from chart bars within [m_BeginIndex..m_EndIndex] instead of reading VAP data.',
        headerEvidence: 'VAPContainer.h s_VolumeAtPriceV2 fields: PriceInTicks, Volume, BidVolume, AskVolume, NumberOfTrades.',
      })
    }

    // Rule 13: Header-adaptive float narrowing on 2980+ double chart arrays
    if (isDoubleArrays) {
      if (/\b(?:const\s+)?float\s*\*\s*[A-Za-z_]\w*\s*=\s*&?sc\.(?:BaseData|Subgraph|Close|Open|High|Low)\b/.test(code)) {
        push({
          rule: 'float-chart-array-narrowing',
          severity: 'error',
          line: lineNo,
          message: 'Pointer-to-float bound to Sierra chart arrays, but your local headers define t_ChartArrayDataType as double.',
          fix: 'Use `t_ChartArrayDataType` or `double` (and `SCFloatArrayRef` / `SCSubgraphRef`) instead of raw `float*`.',
          headerEvidence: `ACSILTypes.h defines t_ChartArrayDataType = ${index.chartArrayDataType}.`,
        })
      } else if (/\bfloat\s+[A-Za-z_]\w*\s*=\s*sc\.(?:Close|Open|High|Low|BaseData|Subgraph)\[/.test(code)) {
        push({
          rule: 'float-chart-array-narrowing',
          severity: 'warning',
          line: lineNo,
          message: 'Implicit double-to-float narrowing from Sierra chart array (t_ChartArrayDataType is double in your local headers).',
          fix: 'Store price values in `double` or `t_ChartArrayDataType` to avoid C4244 truncation warnings and tick rounding drift.',
          headerEvidence: `ACSILTypes.h defines t_ChartArrayDataType = ${index.chartArrayDataType}.`,
        })
      }
    }

    // Rule 14: RTTI (dynamic_cast / typeid) fails under Sierra's /GR- compiler flag
    if (/\b(?:dynamic_cast\s*<|typeid\s*\()/.test(code)) {
      push({
        rule: 'rtti-banned-by-gr-minus',
        severity: 'error',
        line: lineNo,
        message: 'dynamic_cast and typeid require RTTI, which Sierra Chart disables with /GR-.',
        fix: 'Use static_cast, tagged unions, or virtual dispatch instead of RTTI.',
      })
    }

    // Rule 15: GetChartArray / GetChartBaseData called with literal 0
    if (/\bGetChart(?:BaseData|Array|DateTimeArray)\s*\(\s*0\s*,/.test(code)) {
      push({
        rule: 'invalid-chart-number-ref',
        severity: 'error',
        line: lineNo,
        message: 'Cross-chart API called with literal chart number 0; Sierra Chart numbers start at 1.',
        fix: 'Guard `if (ChartNumber != 0)` (or `ChartNumber > 0`) before calling cross-chart data retrieval functions.',
      })
    }

    // Rule 16: Blocking sleep or synchronous network call inside study
    if (/\b(?:Sleep\s*\(|std::this_thread::sleep_for|WinHttpSendRequest|URLDownloadToFile)\b/.test(code)) {
      push({
        rule: 'blocking-call-on-ui-thread',
        severity: 'warning',
        line: lineNo,
        message: 'Blocking sleep or synchronous network call inside an ACSIL study freezes the Sierra Chart UI thread.',
        fix: 'Use Sierra async `sc.MakeHTTPRequest` + `sc.HTTPResponse` state machine instead of blocking calls.',
      })
    }

    // --- Runtime & Trading-Safety Linter v2 Rules (18-23): silent runtime bugs that compile with 0 MSVC errors ---

    // Rule 18: Future-bar lookahead reads (`[sc.Index + N]`, including 2D `sc.BaseData[SC_LAST][sc.Index + N]`; ignores intentional LHS writes)
    const lookaheadRe =
      /\b(?:sc\.(?:Close|Open|High|Low|Volume|BaseDateTimeIn)|sc\.(?:BaseData|BaseDataIn|Subgraph)\[[^\]]+\]|Subgraph_[A-Za-z0-9_]+)\s*\[\s*sc\.Index\s*\+\s*(?:[1-9]\d*|[A-Za-z_]\w*)\s*\](?!\s*(?:=(?!=)|[+\-*/]=))/
    if (lookaheadRe.test(code)) {
      push({
        rule: 'future-bar-lookahead',
        severity: 'warning',
        line: lineNo,
        message: 'Reading `[sc.Index + k]` accesses future bars, causing backtest/Replay lookahead bias or silent clamped reads on the live bar.',
        fix: 'Compute signals strictly from `sc.Index` and prior bars (`sc.Index - k`), never future bars.',
      })
    }

    // Rule 19: Unguarded negative bar index (`[sc.Index - N]` with no warm-up guard)
    if (
      !hasIndexWarmupGuard &&
      /\b(?:sc\.(?:Close|Open|High|Low|Volume|BaseDateTimeIn)|sc\.(?:BaseData|BaseDataIn|Subgraph)\[[^\]]+\]|Subgraph_[A-Za-z0-9_]+)\s*\[\s*sc\.Index\s*-\s*[1-9]\d*\s*\]/.test(
        code
      )
    ) {
      push({
        rule: 'unguarded-negative-index',
        severity: 'warning',
        line: lineNo,
        message: 'Indexing `[sc.Index - N]` without a warm-up guard (e.g. `if (sc.Index < N) return;`) reads clamped index-0 values silently on initial bars.',
        fix: 'Add `if (sc.Index < N) return;` before accessing `[sc.Index - N]` (note: `sc.DataStartIndex` only affects drawing, not array reads).',
      })
    }

    // Rule 20: Mutable `static` local inside SCSFExport function (corrupts state across charts sharing the DLL)
    if (
      inStudyFn &&
      /^\s*static\s+(?!const\b|constexpr\b)(?:int|int32_t|int64_t|uint32_t|uint64_t|long|short|float|double|bool|char|SCString|SCDateTime|std::[A-Za-z_]\w*)\b/.test(
        code
      )
    ) {
      push({
        rule: 'mutable-static-state',
        severity: 'warning',
        line: lineNo,
        message: 'Mutable `static` variable inside an SCSFExport study is shared across EVERY chart instance using this DLL, silently corrupting multi-chart and Replay state.',
        fix: 'Store per-instance state in `sc.GetPersistentInt/Double/Int64/SCDateTime/Pointer(...)` instead of `static` locals.',
      })
    }

    // Rule 21: Passing SCString directly to variadic Format("%s", str) / snprintf without .GetChars() (per-function scoped)
    if (fnScStringVars.size > 0 && /\b(?:Format|AppendFormat|snprintf|_snprintf|sprintf_s)\s*\(/.test(code)) {
      const callM = /\b(?:Format|AppendFormat|snprintf|_snprintf|sprintf_s)\s*\(([^;]+)\)/.exec(code)
      if (callM && callM[1] && callM[1].includes('%s')) {
        const argsPart = callM[1].replace(/^[^,]+,/, '')
        for (const varName of fnScStringVars) {
          const bareVarRe = new RegExp(`(?:^|[,\\s(])${varName}(?=[,\\s)]|$)`)
          const safeCallRe = new RegExp(`\\b${varName}\\.(?:GetChars|c_str)\\s*\\(`)
          if (bareVarRe.test(argsPart) && !safeCallRe.test(argsPart)) {
            push({
              rule: 'scstring-variadic-format',
              severity: 'error',
              line: lineNo,
              message: `SCString variable "${varName}" passed directly to variadic Format/snprintf "%s" without .GetChars() (compiles cleanly under MSVC but causes garbage text or crashes at runtime).`,
              fix: `Pass \`${varName}.GetChars()\` instead of \`${varName}\`.`,
            })
            break
          }
        }
      }
    }

    // Rule 22: SetAlert / AddMessageToLog without recalculation/live-bar guard (excluding one-shot SetDefaults/LastCallToFunction blocks)
    if (!hasLiveBarGuard && !inOneShotBlock && !pendingOneShotBlock && /\bsc\.(?:SetAlert|AddMessageToLog)\s*\(/.test(code)) {
      push({
        rule: 'alert-or-log-without-recalc-guard',
        severity: 'warning',
        line: lineNo,
        message: 'sc.SetAlert / sc.AddMessageToLog called without a recalculation or live-bar guard, flooding alerts/logs on every chart reload.',
        fix: 'Guard with `if (!sc.IsFullRecalculation)` (or check live bar) before firing alerts or logging.',
      })
    }

    // Rule 23: sc.UpdateAlways = 1 combined with unthrottled heavy external/cross-chart calls
    if (
      /\bsc\.UpdateAlways\s*=\s*(?:1|true)\b/.test(code) &&
      !hasTimeThrottle &&
      /\b(?:MakeHTTPRequest|GetStudyProfileInformation|GetChartBaseData)\s*\(/.test(strippedAll)
    ) {
      push({
        rule: 'unthrottled-update-always',
        severity: 'warning',
        line: lineNo,
        message: 'sc.UpdateAlways = 1 paired with unthrottled heavy API calls (MakeHTTPRequest / GetStudyProfileInformation / GetChartBaseData) can hammer the UI thread every ~100ms.',
        fix: 'Throttle heavy calls using elapsed clock time (`sc.GetCurrentDateTime()` + `sc.GetPersistentInt/Double`).',
      })
    }

    // Close single-line braceless one-shot if (sc.SetDefaults) / if (sc.LastCallToFunction)
    if (pendingOneShotBlock && !sawOneShotOpenBrace && trimmed.endsWith(';')) {
      pendingOneShotBlock = false
    }
    if (fileBraceDepth === 0) {
      fnScStringVars.clear()
    }
  }

  if (!sawSetTextFontInFile) {
    for (const ln of measuredBeforeSetFontLines) {
      push({
        rule: 'gdi-measure-without-set-font',
        severity: 'info',
        line: ln,
        message: 'GetTextSizeWithFont used without a matching SetTextFont call in this file; on mixed-DPI displays it can differ slightly from live HDC DrawTextAt metrics.',
        fix: 'Verify text height/width against the live selected font via `GDI.SetTextFont(...)` + `GDI.GetTextSize(...)` / `GDI.GetTextHeight()`.',
      })
    }
  }

  const errorCount = findings.filter((f) => f.severity === 'error').length
  const warningCount = findings.filter((f) => f.severity === 'warning').length

  return {
    file: fileName,
    sierraAppVersion: index.appVersion,
    scDllVersion: index.scDllVersion,
    chartArrayDataType: index.chartArrayDataType,
    findingCount: findings.length,
    errorCount,
    warningCount,
    findings,
  }
}
