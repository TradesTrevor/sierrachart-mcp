import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileCheckStudy } from '../src/core/compile.js'
import { loadRuntimeConfig } from '../src/core/config.js'
import { buildHeaderIndex } from '../src/core/headers.js'
import { lintStudySource } from '../src/core/lint.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

interface SeededHazard {
  id: string
  expectedRule: string
  code: string
}

function makeStudy(name: string, setDefaultsBody: string, mainBody: string): string {
  return [
    '#include "sierrachart.h"',
    `SCDLLName("Seed_${name}")`,
    `SCSFExport scsf_Seed_${name}(SCStudyInterfaceRef sc)`,
    '{',
    '  if (sc.SetDefaults) {',
    `    sc.GraphName = "Seed ${name}";`,
    '    sc.AutoLoop = 1;',
    setDefaultsBody,
    '    return;',
    '  }',
    mainBody,
    '}',
  ].join('\n')
}

// 6 proven v0.2.0 runtime-hazard rules x 3 synthetic variants each = 18 seeded studies
const SEEDED_HAZARDS: SeededHazard[] = [
  // 1. future-bar-lookahead (3 variants)
  {
    id: 'lookahead-close-plus-1',
    expectedRule: 'future-bar-lookahead',
    code: makeStudy('L1', '', '  if (sc.Index < sc.ArraySize - 1) { double f = sc.Close[sc.Index + 1]; sc.Subgraph[0][sc.Index] = f; }'),
  },
  {
    id: 'lookahead-basedata-2d',
    expectedRule: 'future-bar-lookahead',
    code: makeStudy('L2', '', '  if (sc.Index + 2 < sc.ArraySize) { sc.Subgraph[0][sc.Index] = sc.BaseData[SC_HIGH][sc.Index + 2]; }'),
  },
  {
    id: 'lookahead-open-plus-n',
    expectedRule: 'future-bar-lookahead',
    code: makeStudy('L3', '', '  int n = 1; if (sc.Index + n < sc.ArraySize) { sc.Subgraph[0][sc.Index] = sc.Open[sc.Index + n]; }'),
  },

  // 2. unguarded-negative-index (3 variants)
  {
    id: 'neg-idx-close-minus-1',
    expectedRule: 'unguarded-negative-index',
    code: makeStudy('N1', '', '  sc.Subgraph[0][sc.Index] = sc.Close[sc.Index] - sc.Close[sc.Index - 1];'),
  },
  {
    id: 'neg-idx-basedata-minus-5',
    expectedRule: 'unguarded-negative-index',
    code: makeStudy('N2', '', '  sc.Subgraph[0][sc.Index] = sc.BaseData[SC_HIGH][sc.Index - 5];'),
  },
  {
    id: 'neg-idx-vol-minus-2',
    expectedRule: 'unguarded-negative-index',
    code: makeStudy('N3', '', '  sc.Subgraph[0][sc.Index] = sc.Volume[sc.Index - 2];'),
  },

  // 3. mutable-static-state (3 variants)
  {
    id: 'static-int-counter',
    expectedRule: 'mutable-static-state',
    code: makeStudy('S1', '', '  static int TradeCount = 0; TradeCount += 1; (void)TradeCount;'),
  },
  {
    id: 'static-double-high',
    expectedRule: 'mutable-static-state',
    code: makeStudy('S2', '', '  static double SessionHigh = 0.0; SessionHigh = sc.High[sc.Index]; (void)SessionHigh;'),
  },
  {
    id: 'static-bool-flag',
    expectedRule: 'mutable-static-state',
    code: makeStudy('S3', '', '  static bool FiredToday = false; FiredToday = true; (void)FiredToday;'),
  },

  // 4. scstring-variadic-format (3 variants)
  {
    id: 'scstr-format-sym',
    expectedRule: 'scstring-variadic-format',
    code: makeStudy('F1', '', '  SCString sym = sc.Symbol; SCString out; out.Format("SYM=%s", sym);'),
  },
  {
    id: 'scstr-append-format',
    expectedRule: 'scstring-variadic-format',
    code: makeStudy('F2', '', '  SCString tag = "TREND"; SCString out; out.AppendFormat("REGIME=%s", tag);'),
  },
  {
    id: 'scstr-format-multi',
    expectedRule: 'scstring-variadic-format',
    code: makeStudy('F3', '', '  SCString lbl = "OK"; SCString out; out.Format("N=%d ST=%s", sc.Index, lbl);'),
  },

  // 5. alert-or-log-without-recalc-guard (3 variants)
  {
    id: 'alert-unguarded',
    expectedRule: 'alert-or-log-without-recalc-guard',
    code: makeStudy('A1', '', '  if (sc.Close[sc.Index] > sc.Open[sc.Index]) sc.SetAlert(1, "Bullish bar");'),
  },
  {
    id: 'log-unguarded',
    expectedRule: 'alert-or-log-without-recalc-guard',
    code: makeStudy('A2', '', '  sc.AddMessageToLog("Bar processed", 0);'),
  },
  {
    id: 'alert-volume-unguarded',
    expectedRule: 'alert-or-log-without-recalc-guard',
    code: makeStudy('A3', '', '  if (sc.Volume[sc.Index] > 1000.0) sc.SetAlert(2, "High vol");'),
  },

  // 6. unthrottled-update-always (3 variants: paired with unthrottled heavy external/cross-chart calls)
  {
    id: 'update-always-http-unthrottled',
    expectedRule: 'unthrottled-update-always',
    code: [
      '#include "sierrachart.h"',
      'SCDLLName("Seed_U1")',
      'SCSFExport scsf_Seed_U1(SCStudyInterfaceRef sc) {',
      '  if (sc.SetDefaults) { sc.GraphName = "U1"; sc.AutoLoop = 0; sc.UpdateAlways = 1; return; }',
      '  sc.MakeHTTPRequest("https://example.com");',
      '}',
    ].join('\n'),
  },
  {
    id: 'update-always-profile-unthrottled',
    expectedRule: 'unthrottled-update-always',
    code: [
      '#include "sierrachart.h"',
      'SCDLLName("Seed_U2")',
      'SCSFExport scsf_Seed_U2(SCStudyInterfaceRef sc) {',
      '  if (sc.SetDefaults) { sc.GraphName = "U2"; sc.AutoLoop = 0; sc.UpdateAlways = 1; return; }',
      '  n_ACSIL::s_StudyProfileInformation info;',
      '  sc.GetStudyProfileInformation(1, 0, info);',
      '}',
    ].join('\n'),
  },
  {
    id: 'update-always-crosschart-unthrottled',
    expectedRule: 'unthrottled-update-always',
    code: [
      '#include "sierrachart.h"',
      'SCDLLName("Seed_U3")',
      'SCSFExport scsf_Seed_U3(SCStudyInterfaceRef sc) {',
      '  if (sc.SetDefaults) { sc.GraphName = "U3"; sc.AutoLoop = 0; sc.UpdateAlways = 1; return; }',
      '  SCGraphData gd;',
      '  sc.GetChartBaseData(1, gd);',
      '}',
    ].join('\n'),
  },
]

const V020_HAZARD_RULES = new Set([
  'future-bar-lookahead',
  'unguarded-negative-index',
  'mutable-static-state',
  'scstring-variadic-format',
  'alert-or-log-without-recalc-guard',
  'unthrottled-update-always',
])

const OFFICIAL_SIERRA_FILE_RE = /^(?:Studies\d*|SCStudyFunctions|OrderEntryStudies|TradingSystem|ExampleCustomStudies|GDIExample|ACSIL.*|Spreadsheet.*|TickIndex|CustomChart.*)\.cpp$/i

async function main() {
  const cfg = loadRuntimeConfig()
  if (!cfg.sierraDir) throw new Error('Sierra Chart not found locally.')
  const acsSourceDir = path.join(cfg.sierraDir, 'ACS_Source')
  const dataDir = path.join(cfg.sierraDir, 'Data')
  const verFile = path.join(cfg.sierraDir, 'VersionNumber.txt')
  const appVer = fs.existsSync(verFile) ? fs.readFileSync(verFile, 'utf8').trim() : null
  const idx = buildHeaderIndex(acsSourceDir, appVer, cfg.cacheDir)

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-hazard-bench-'))
  try {
    let seededCompiledZeroErrors = 0
    let seededCompiledZeroWarnings = 0
    let msvcErrorsFlagged = 0
    let msvcWarningsFlagged = 0
    let truePositives = 0
    const missed: string[] = []

    for (const h of SEEDED_HAZARDS) {
      const fp = path.join(tmpDir, `${h.id}.cpp`)
      fs.writeFileSync(fp, h.code + '\n', 'utf8')
      const comp = await compileCheckStudy({
        filePath: fp,
        acsSourceDir,
        dataDir,
        extraRoots: [tmpDir],
        cacheDir: cfg.cacheDir,
        mode: 'syntax',
        warningLevel: 3,
      })
      if (comp.ok && comp.errorCount === 0) seededCompiledZeroErrors += 1
      else msvcErrorsFlagged += 1
      if (comp.ok && comp.errorCount === 0 && comp.warningCount === 0) seededCompiledZeroWarnings += 1
      if (comp.warningCount > 0) msvcWarningsFlagged += 1

      const lint = lintStudySource(`${h.id}.cpp`, h.code, idx)
      if (lint.findings.some((f) => f.rule === h.expectedRule)) truePositives += 1
      else missed.push(`${h.id} (expected ${h.expectedRule})`)
    }

    // Negative set 1: all 15 clean Arm C studies from v2 benchmark
    const cleanDir = path.join(ROOT, 'benchmarks', 'runs', '2026-12-15-v2', 'mcp')
    const cleanFiles = fs.readdirSync(cleanDir).filter((f) => f.endsWith('.cpp')).sort()
    let cleanFpStudies = 0
    const fpDetails: Array<{ file: string; rules: string[] }> = []
    for (const f of cleanFiles) {
      const text = fs.readFileSync(path.join(cleanDir, f), 'utf8')
      const lint = lintStudySource(f, text, idx)
      if (lint.findings.length > 0) {
        cleanFpStudies += 1
        fpDetails.push({ file: f, rules: lint.findings.map((x) => `${x.rule}@L${x.line}`) })
      }
    }

    // Real-world check: scan official Sierra Chart ACS_Source/*.cpp files for noise across the 6 new rules
    const officialFiles = fs.readdirSync(acsSourceDir).filter((f) => OFFICIAL_SIERRA_FILE_RE.test(f)).sort()
    let officialTotalLines = 0
    const officialRuleHits: Record<string, number> = {}
    let officialErrorHits = 0
    let officialWarningHits = 0
    for (const f of officialFiles) {
      const text = fs.readFileSync(path.join(acsSourceDir, f), 'utf8')
      officialTotalLines += text.split('\n').length
      const lint = lintStudySource(f, text, idx)
      for (const finding of lint.findings) {
        if (!V020_HAZARD_RULES.has(finding.rule)) continue
        officialRuleHits[finding.rule] = (officialRuleHits[finding.rule] ?? 0) + 1
        if (finding.severity === 'error') officialErrorHits += 1
        else officialWarningHits += 1
      }
    }

    const recall = Number(((truePositives / SEEDED_HAZARDS.length) * 100).toFixed(1))
    const msvcErrorCatchPct = Number(((msvcErrorsFlagged / SEEDED_HAZARDS.length) * 100).toFixed(1))
    const msvcWarnCatchPct = Number(((msvcWarningsFlagged / SEEDED_HAZARDS.length) * 100).toFixed(1))

    console.log(
      JSON.stringify(
        {
          seededCount: SEEDED_HAZARDS.length,
          seededCompiledWithZeroMsvcErrors: seededCompiledZeroErrors,
          seededCompiledWithZeroMsvcWarnings: seededCompiledZeroWarnings,
          msvcErrorCatchRatePct: msvcErrorCatchPct,
          msvcWarningCatchRatePct: msvcWarnCatchPct,
          v020TruePositives: truePositives,
          v020RecallPct: recall,
          cleanBenchmarkStudiesTested: cleanFiles.length,
          cleanBenchmarkFalsePositiveStudies: cleanFpStudies,
          officialSierraFilesScanned: officialFiles.length,
          officialSierraTotalLines: officialTotalLines,
          officialSierraNewRuleErrorHits: officialErrorHits,
          officialSierraNewRuleWarningHits: officialWarningHits,
          officialSierraNewRuleBreakdown: officialRuleHits,
          missed,
          fpDetails,
        },
        null,
        2
      )
    )
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
