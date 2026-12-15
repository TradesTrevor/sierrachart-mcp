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
  arm: 'baseline' | 'mcp'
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

async function gradeArm(
  arm: 'baseline' | 'mcp',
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
  const fullPass = grades.filter((g) => g.fullPass).length
  const totalCompileErrors = grades.reduce((a, g) => a + g.compileErrors, 0)
  const totalCompileWarnings = grades.reduce((a, g) => a + g.compileWarnings, 0)
  const totalLintErrors = grades.reduce((a, g) => a + g.lintErrors, 0)
  const totalLintWarnings = grades.reduce((a, g) => a + g.lintWarnings, 0)
  return {
    tasks: n,
    compilePass,
    compilePassPct: n ? Math.round((compilePass / n) * 100) : 0,
    fullPass,
    fullPassPct: n ? Math.round((fullPass / n) * 100) : 0,
    totalCompileErrors,
    totalCompileWarnings,
    totalLintErrors,
    totalLintWarnings,
  }
}

async function main() {
  const cfg = loadRuntimeConfig()
  if (!cfg.sierraDir) throw new Error('Sierra Chart not found locally; set SIERRACHART_DIR.')

  const tasksFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'benchmarks', 'tasks.json'), 'utf8')) as {
    tasks: BenchTask[]
  }
  const runDir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, 'benchmarks', 'runs', 'latest')
  const baselineDir = path.join(runDir, 'baseline')
  const mcpDir = path.join(runDir, 'mcp')

  const baseline = await gradeArm('baseline', baselineDir, tasksFile.tasks, cfg.sierraDir, cfg.cacheDir)
  const mcp = await gradeArm('mcp', mcpDir, tasksFile.tasks, cfg.sierraDir, cfg.cacheDir)

  const report = {
    gradedAt: new Date().toISOString(),
    sierraDir: cfg.sierraDir,
    summary: {
      baseline: summarize(baseline),
      mcp: summarize(mcp),
    },
    baseline,
    mcp,
  }

  console.log(JSON.stringify(report, null, 2))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
