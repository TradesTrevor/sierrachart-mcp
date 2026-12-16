import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileCheckStudy } from '../src/core/compile.js'
import { loadRuntimeConfig } from '../src/core/config.js'
import { buildHeaderIndex } from '../src/core/headers.js'
import { lintStudySource } from '../src/core/lint.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

interface PatternCheck {
  label: string
  regex: string
}

interface BenchTask {
  id: string
  title: string
  prompt: string
  requiredPatterns: PatternCheck[]
  forbiddenPatterns: PatternCheck[]
}

interface TaskGrade {
  taskId: string
  arm: string
  fileExists: boolean
  compileOk: boolean
  compileErrors: number
  compileWarnings: number
  compileDurationMs: number
  lintErrors: number
  lintWarnings: number
  lintRules: string[]
  semanticPassed: number
  semanticTotal: number
  semanticMissing: string[]
  forbiddenHits: string[]
  fullPass: boolean
  firstError?: string
}

function logFactorial(n: number): number {
  let s = 0
  for (let i = 2; i <= n; ++i) s += Math.log(i)
  return s
}

function hypergeomP(a: number, b: number, c: number, d: number): number {
  const n = a + b + c + d
  return Math.exp(
    logFactorial(a + b) +
      logFactorial(c + d) +
      logFactorial(a + c) +
      logFactorial(b + d) -
      logFactorial(n) -
      logFactorial(a) -
      logFactorial(b) -
      logFactorial(c) -
      logFactorial(d)
  )
}

/**
 * Exact two-sided Fisher's exact test p-value for a 2x2 pass/fail contingency table.
 */
function fisherExactTwoSided(passA: number, failA: number, passB: number, failB: number): number {
  const r1 = passA + failA
  const c1 = passA + passB
  const n = r1 + passB + failB
  const pObs = hypergeomP(passA, failA, passB, failB)
  const minA = Math.max(0, c1 - (passB + failB))
  const maxA = Math.min(r1, c1)
  let p = 0
  for (let a = minA; a <= maxA; ++a) {
    const b = r1 - a
    const c = c1 - a
    const d = n - r1 - c
    const pa = hypergeomP(a, b, c, d)
    if (pa <= pObs + 1e-12) p += pa
  }
  return Number(Math.min(1, p).toFixed(6))
}

async function gradeArm(
  arm: string,
  armDir: string,
  tasks: BenchTask[],
  sierraDir: string,
  cacheDir: string
): Promise<TaskGrade[]> {
  const acsSourceDir = path.join(sierraDir, 'ACS_Source')
  const dataDir = path.join(sierraDir, 'Data')
  const verFile = path.join(sierraDir, 'VersionNumber.txt')
  const appVer = fs.existsSync(verFile) ? fs.readFileSync(verFile, 'utf8').trim() : null
  const headerIndex = buildHeaderIndex(acsSourceDir, appVer, cacheDir)

  const results: TaskGrade[] = []

  for (const task of tasks) {
    const filePath = path.join(armDir, `${task.id}.cpp`)
    if (!fs.existsSync(filePath)) {
      results.push({
        taskId: task.id,
        arm,
        fileExists: false,
        compileOk: false,
        compileErrors: 1,
        compileWarnings: 0,
        compileDurationMs: 0,
        lintErrors: 0,
        lintWarnings: 0,
        lintRules: [],
        semanticPassed: 0,
        semanticTotal: task.requiredPatterns.length,
        semanticMissing: task.requiredPatterns.map((p) => p.label),
        forbiddenHits: [],
        fullPass: false,
        firstError: 'File not generated',
      })
      continue
    }

    const src = fs.readFileSync(filePath, 'utf8')
    const lint = lintStudySource(`${task.id}.cpp`, src, headerIndex)
    const compile = await compileCheckStudy({
      filePath,
      acsSourceDir,
      dataDir,
      extraRoots: [armDir],
      cacheDir,
      mode: 'syntax',
      warningLevel: 3,
    })

    const missing: string[] = []
    for (const req of task.requiredPatterns) {
      if (!new RegExp(req.regex, 'm').test(src)) missing.push(req.label)
    }
    const forbiddenHits: string[] = []
    for (const forb of task.forbiddenPatterns) {
      if (new RegExp(forb.regex, 'm').test(src)) forbiddenHits.push(forb.label)
    }

    const semanticPassed = task.requiredPatterns.length - missing.length
    const fullPass =
      compile.ok &&
      lint.errorCount === 0 &&
      missing.length === 0 &&
      forbiddenHits.length === 0

    const firstErrDiag = compile.diagnostics.find((d) => d.severity === 'error' || d.severity === 'fatal')

    results.push({
      taskId: task.id,
      arm,
      fileExists: true,
      compileOk: compile.ok,
      compileErrors: compile.errorCount,
      compileWarnings: compile.warningCount,
      compileDurationMs: compile.durationMs,
      lintErrors: lint.errorCount,
      lintWarnings: lint.warningCount,
      lintRules: Array.from(new Set(lint.findings.map((f) => f.rule))),
      semanticPassed,
      semanticTotal: task.requiredPatterns.length,
      semanticMissing: missing,
      forbiddenHits,
      fullPass,
      firstError: firstErrDiag ? `L${firstErrDiag.line} ${firstErrDiag.code}: ${firstErrDiag.message}` : undefined,
    })
  }

  return results
}

function summarize(grades: TaskGrade[]) {
  const n = grades.length
  const compilePass = grades.filter((g) => g.compileOk).length
  const zeroWarningCompile = grades.filter((g) => g.compileOk && g.compileWarnings === 0).length
  const lintClean = grades.filter((g) => g.lintErrors === 0 && g.lintWarnings === 0).length
  const fullPass = grades.filter((g) => g.fullPass).length
  const totalCompileErrors = grades.reduce((a, g) => a + g.compileErrors, 0)
  const totalCompileWarnings = grades.reduce((a, g) => a + g.compileWarnings, 0)
  const totalLintErrors = grades.reduce((a, g) => a + g.lintErrors, 0)
  const totalLintWarnings = grades.reduce((a, g) => a + g.lintWarnings, 0)
  const avgCompileMs = n ? Math.round(grades.reduce((a, g) => a + g.compileDurationMs, 0) / n) : 0
  return {
    tasks: n,
    compilePass,
    compilePassPct: n ? Math.round((compilePass / n) * 100) : 0,
    zeroWarningCompile,
    lintClean,
    fullPass,
    fullPassPct: n ? Math.round((fullPass / n) * 100) : 0,
    totalCompileErrors,
    totalCompileWarnings,
    totalLintErrors,
    totalLintWarnings,
    avgCompileMs,
  }
}

async function main() {
  const cfg = loadRuntimeConfig()
  if (!cfg.sierraDir) throw new Error('Sierra Chart not found locally; set SIERRACHART_DIR.')

  const runDir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, 'benchmarks', 'runs', 'latest')
  const tasksPath = process.argv[3]
    ? path.resolve(process.argv[3])
    : path.join(ROOT, 'benchmarks', 'tasks.json')

  const tasksFile = JSON.parse(fs.readFileSync(tasksPath, 'utf8')) as {
    benchmarkVersion?: string
    tasks: BenchTask[]
  }

  // Detect arms present under runDir (supports 2-arm [baseline, mcp] or 3-arm [baseline, raw-acs, mcp])
  const candidateArms = ['baseline', 'raw-acs', 'mcp']
  const activeArms = candidateArms.filter((arm) => fs.existsSync(path.join(runDir, arm)))
  if (activeArms.length === 0) {
    throw new Error(`No arm directories (${candidateArms.join(', ')}) found under ${runDir}`)
  }

  const armGrades: Record<string, TaskGrade[]> = {}
  const summary: Record<string, ReturnType<typeof summarize>> = {}

  for (const arm of activeArms) {
    const grades = await gradeArm(arm, path.join(runDir, arm), tasksFile.tasks, cfg.sierraDir, cfg.cacheDir)
    armGrades[arm] = grades
    summary[arm] = summarize(grades)
  }

  const stats: Record<string, unknown> = {}
  if (summary['baseline'] && summary['mcp']) {
    const b = summary['baseline']
    const m = summary['mcp']
    stats['fisherCompileBaselineVsMcp'] = fisherExactTwoSided(
      b.compilePass,
      b.tasks - b.compilePass,
      m.compilePass,
      m.tasks - m.compilePass
    )
    stats['fisherFullPassBaselineVsMcp'] = fisherExactTwoSided(
      b.fullPass,
      b.tasks - b.fullPass,
      m.fullPass,
      m.tasks - m.fullPass
    )
  }
  if (summary['raw-acs'] && summary['mcp']) {
    const r = summary['raw-acs']
    const m = summary['mcp']
    stats['fisherFullPassRawAcsVsMcp'] = fisherExactTwoSided(
      r.fullPass,
      r.tasks - r.fullPass,
      m.fullPass,
      m.tasks - m.fullPass
    )
  }

  const report = {
    gradedAt: new Date().toISOString(),
    benchmarkVersion: tasksFile.benchmarkVersion ?? '1.0.0',
    tasksFile: path.basename(tasksPath),
    sierraDir: cfg.sierraDir,
    arms: activeArms,
    summary,
    stats,
    ...armGrades,
  }

  console.log(JSON.stringify(report, null, 2))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
