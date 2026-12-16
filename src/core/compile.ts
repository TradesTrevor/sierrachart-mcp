import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { isUnsafeWindowsPath, normalizePathKey, readFileSafe, validateAndResolvePath } from './paths.js'

const execFileAsync = promisify(execFile)

function getWindowsCmdExe(): string {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows'
  const cand = path.join(sysRoot, 'System32', 'cmd.exe')
  return fs.existsSync(cand) ? cand : 'cmd.exe'
}

function runCmdVerbatim(cmdLine: string, timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(getWindowsCmdExe(), ['/d', '/s', '/c', `"${cmdLine}"`], {
      windowsVerbatimArguments: true,
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      child.kill()
      reject(new Error(`vcvarsall.bat timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    child.stdout.on('data', (d) => {
      stdout += String(d)
    })
    child.stderr.on('data', (d) => {
      stderr += String(d)
    })
    child.on('error', (err) => {
      if (done) return
      done = true
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`vcvarsall.bat exited with code ${code}: ${stderr.trim()}`))
    })
  })
}

export interface MsvcToolchain {
  available: boolean
  vcvarsallPath: string | null
  clPath: string | null
  installRoot: string | null
  note: string
}

export interface CompilerDiagnostic {
  file: string
  line: number
  column?: number
  severity: 'error' | 'warning' | 'fatal' | 'note'
  code: string
  message: string
}

export interface CompileResult {
  ok: boolean
  mode: 'syntax' | 'object' | 'dll'
  file: string
  exitCode: number
  durationMs: number
  outputPath: string | null
  errorCount: number
  warningCount: number
  diagnostics: CompilerDiagnostic[]
  rawExcerpt: string
  buildOutputNotes?: string[]
}

const FALLBACK_VCVARS_PATHS = [
  'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvarsall.bat',
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvarsall.bat',
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\Professional\\VC\\Auxiliary\\Build\\vcvarsall.bat',
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\VC\\Auxiliary\\Build\\vcvarsall.bat',
  'C:\\Program Files (x86)\\Microsoft Visual Studio\\2019\\BuildTools\\VC\\Auxiliary\\Build\\vcvarsall.bat',
  'C:\\Program Files (x86)\\Microsoft Visual Studio\\2019\\Community\\VC\\Auxiliary\\Build\\vcvarsall.bat',
]

export async function discoverMsvcToolchain(): Promise<MsvcToolchain> {
  if (process.platform !== 'win32') {
    return {
      available: false,
      vcvarsallPath: null,
      clPath: null,
      installRoot: null,
      note: 'Local MSVC cl.exe compile checking requires Windows (use Sierra Remote Build on macOS/Linux).',
    }
  }

  const vswhereCandidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe'),
    path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe'),
  ]

  for (const vswhere of vswhereCandidates) {
    if (!fs.existsSync(vswhere)) continue
    try {
      const { stdout } = await execFileAsync(
        vswhere,
        [
          '-latest',
          '-products',
          '*',
          '-requires',
          'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
          '-property',
          'installationPath',
        ],
        { windowsHide: true, timeout: 8000 }
      )
      const root = stdout.trim().split(/\r?\n/)[0]?.trim()
      if (root) {
        const vc = path.join(root, 'VC', 'Auxiliary', 'Build', 'vcvarsall.bat')
        if (fs.existsSync(vc)) {
          return {
            available: true,
            vcvarsallPath: vc,
            clPath: null,
            installRoot: root,
            note: 'Discovered via vswhere.exe',
          }
        }
      }
    } catch {
      // fall through to standard paths
    }
  }

  for (const vc of FALLBACK_VCVARS_PATHS) {
    if (fs.existsSync(vc)) {
      return {
        available: true,
        vcvarsallPath: vc,
        clPath: null,
        installRoot: path.resolve(vc, '..', '..', '..', '..'),
        note: 'Discovered via standard Visual Studio path',
      }
    }
  }

  return {
    available: false,
    vcvarsallPath: null,
    clPath: null,
    installRoot: null,
    note: 'MSVC Build Tools not found. Install "Desktop development with C++" Build Tools to enable local cl.exe checking.',
  }
}

interface CapturedMsvcEnv {
  env: Record<string, string>
  clPath: string
  includeDirs: string[]
}

let cachedEnvPromise: Promise<CapturedMsvcEnv> | null = null

/**
 * Capture vcvarsall.bat amd64 environment ONCE with ZERO user-supplied input.
 * Subsequent cl.exe invocations use execFile(clPath, args, { shell: false, env }).
 */
async function getMsvcEnv(): Promise<CapturedMsvcEnv> {
  if (cachedEnvPromise) return cachedEnvPromise

  cachedEnvPromise = (async () => {
    const tc = await discoverMsvcToolchain()
    if (!tc.available || !tc.vcvarsallPath) {
      throw new Error(tc.note)
    }

    if (/["%^&|<>!\r\n]/.test(tc.vcvarsallPath)) {
      throw new Error('Unexpected characters in vcvarsall.bat path.')
    }

    const marker = '__SIERRACHART_MCP_ENV_BEGIN__'
    const cmdLine = `call "${tc.vcvarsallPath}" amd64 >nul && echo ${marker} && set`
    const { stdout } = await runCmdVerbatim(cmdLine, 30000)

    const idx = stdout.indexOf(marker)
    if (idx < 0) {
      throw new Error('Failed to capture MSVC environment from vcvarsall.bat amd64.')
    }
    const envBlock = stdout.slice(idx + marker.length).split(/\r?\n/)
    const env: Record<string, string> = {}
    for (const line of envBlock) {
      const eq = line.indexOf('=')
      if (eq <= 0) continue
      const k = line.slice(0, eq)
      const v = line.slice(eq + 1)
      env[k] = v
    }

    const pathVar = env['Path'] || env['PATH'] || ''
    let clPath = ''
    for (const dir of pathVar.split(';')) {
      const cand = path.join(dir.trim(), 'cl.exe')
      if (dir.trim() && fs.existsSync(cand)) {
        clPath = cand
        break
      }
    }
    if (!clPath) {
      throw new Error('vcvarsall.bat succeeded but cl.exe was not found in captured PATH.')
    }

    const includeVar = env['INCLUDE'] || env['Include'] || ''
    const includeDirs = includeVar
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)

    return { env, clPath, includeDirs }
  })().catch((err) => {
    cachedEnvPromise = null
    throw err
  })

  return cachedEnvPromise
}

/**
 * Strip C/C++ comments and join backslash-newline line splices so obfuscated
 * preprocessor directives (line-spliced or inline-commented includes) cannot evade scanning.
 */
function preprocessForDirectiveScan(sourceText: string): Array<{ lineNo: number; text: string }> {
  const rawLines = sourceText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const logical: Array<{ lineNo: number; text: string }> = []

  // 1. Join backslash-newline continuations
  let buf = ''
  let startLine = 1
  for (let i = 0; i < rawLines.length; ++i) {
    const ln = rawLines[i]!
    if (!buf) startLine = i + 1
    if (ln.endsWith('\\')) {
      buf += ln.slice(0, -1)
    } else {
      buf += ln
      logical.push({ lineNo: startLine, text: buf })
      buf = ''
    }
  }
  if (buf) logical.push({ lineNo: startLine, text: buf })

  // 2. Strip block and line comments (string-aware)
  let inBlock = false
  return logical.map(({ lineNo, text }) => {
    let out = ''
    let inStr: '"' | "'" | null = null
    for (let i = 0; i < text.length; ++i) {
      const ch = text[i]!
      const next = text[i + 1]
      if (inBlock) {
        if (ch === '*' && next === '/') {
          inBlock = false
          out += ' '
          i += 1
        }
        continue
      }
      if (inStr) {
        out += ch
        if (ch === '\\' && i + 1 < text.length) {
          out += text[i + 1]!
          i += 1
          continue
        }
        if (ch === inStr) inStr = null
        continue
      }
      if (ch === '"' || ch === "'") {
        inStr = ch
        out += ch
        continue
      }
      if (ch === '/' && next === '/') break
      if (ch === '/' && next === '*') {
        inBlock = true
        out += ' '
        i += 1
        continue
      }
      out += ch
    }
    return { lineNo, text: out }
  })
}

function normalizeCompilerPathKey(filePath: string): string {
  if (/^[A-Za-z]:[\\/]/.test(filePath)) {
    return path.win32.resolve(filePath).toLowerCase()
  }
  return normalizePathKey(filePath)
}

function normalizeAllowedRoots(roots: string[]): string[] {
  const out: string[] = []
  for (const r of roots) {
    if (!r) continue
    try {
      out.push(normalizeCompilerPathKey(fs.realpathSync(r)))
    } catch {
      out.push(normalizeCompilerPathKey(r))
    }
  }
  return out
}

function isResolvedPathAllowed(filePath: string, normalizedRoots: string[]): boolean {
  let key: string
  try {
    key = normalizeCompilerPathKey(fs.realpathSync(filePath))
  } catch {
    key = normalizeCompilerPathKey(filePath)
  }
  const sep = /^[a-z]:\\/.test(key) ? '\\' : path.sep
  return normalizedRoots.some((root) => key === root || key.startsWith(root.endsWith(sep) ? root : root + sep))
}

/**
 * Security Layer 1: Pre-scan directives before invoking cl.exe.
 * Blocks #import, #pragma include_alias / comment(lib/linker), __pragma/_Pragma,
 * macro-expanded #include, root-relative paths (/ or \), drive paths, UNC, ADS,
 * and .. traversal in BOTH quoted "" and angle-bracket <> includes.
 */
export function scanUnsafeDirectives(sourceText: string, fileDir: string, allowedRoots: string[]): string[] {
  const violations: string[] = []
  const normalizedRoots = normalizeAllowedRoots([fileDir, ...allowedRoots])
  const lines = preprocessForDirectiveScan(sourceText)

  for (const { lineNo, text } of lines) {
    const trimmed = text.trim()
    if (!trimmed) continue

    if (/\b(?:__pragma|_Pragma)\s*\([^)]*(?:include_alias|comment|import)/i.test(trimmed)) {
      violations.push(`Line ${lineNo}: __pragma/_Pragma with include_alias/comment/import is blocked.`)
      continue
    }

    if (!trimmed.startsWith('#')) continue

    if (/^#\s*import\b/i.test(trimmed)) {
      violations.push(`Line ${lineNo}: #import directives are blocked during compile checks.`)
      continue
    }

    if (/^#\s*pragma\s+include_alias\b/i.test(trimmed)) {
      violations.push(`Line ${lineNo}: #pragma include_alias is blocked during compile checks.`)
      continue
    }

    if (/^#\s*pragma\s+comment\s*\(\s*linker\b/i.test(trimmed)) {
      violations.push(`Line ${lineNo}: #pragma comment(linker, ...) is blocked during compile checks.`)
      continue
    }

    const pragmaLib = /^#\s*pragma\s+comment\s*\(\s*lib\s*,\s*"([^"]+)"\s*\)/i.exec(trimmed)
    if (pragmaLib && pragmaLib[1]) {
      const lib = pragmaLib[1]
      if (/[\\/:]/.test(lib)) {
        violations.push(`Line ${lineNo}: #pragma comment(lib, "${lib}") with path separators is blocked.`)
      }
      continue
    }

    const incDirective = /^#\s*include\b(.*)$/.exec(trimmed)
    if (incDirective) {
      const rest = (incDirective[1] ?? '').trim()
      const lit = /^(?:"([^"]+)"|<([^>]+)>)/.exec(rest)
      if (!lit) {
        violations.push(`Line ${lineNo}: Non-literal/macro-expanded #include directive is blocked during compile checks.`)
        continue
      }

      const target = (lit[1] ?? lit[2] ?? '').trim()
      if (!target) continue

      // Reject drive letters, root-relative (/ or \), UNC (\\ or //), ADS (:), or Windows reserved names on BOTH "" and <>
      if (
        /^[A-Za-z]:/.test(target) ||
        /^[\\/]/.test(target) ||
        target.includes(':') ||
        isUnsafeWindowsPath(target)
      ) {
        violations.push(`Line ${lineNo}: Absolute, root-relative, or unsafe path in #include "${target}" is blocked for security.`)
        continue
      }

      // Check .. traversal on BOTH quoted and angle-bracket includes against all search roots
      if (target.includes('..')) {
        const searchBases = [fileDir, ...allowedRoots]
        const allSafe = searchBases.every((base) => {
          const cand = path.resolve(base, target)
          return isResolvedPathAllowed(cand, normalizedRoots)
        })
        if (!allSafe) {
          violations.push(`Line ${lineNo}: Relative #include "${target}" escapes allowed source directories.`)
        }
      }
    }
  }

  return violations
}

/**
 * Security Layer 2A: Parse MSVC /showIncludes output lines (emitted BEFORE each file's errors,
 * so they survive fatal errors like C1083 and timeouts).
 * Also catches localized MSVC prefixes matching `<prefix>: <prefix>: <drive-path>`.
 */
export function extractShowIncludesPaths(output: string): { paths: string[]; cleanedOutput: string } {
  const paths: string[] = []
  const keptLines: string[] = []
  const enRe = /^Note:\s+including file:\s+(.+)$/i
  const genericLocalizedRe = /^[^:(\r\n]{2,40}:\s+[^:(\r\n]{2,40}:\s+([A-Za-z]:[\\/].+)$/

  for (const rawLine of output.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = rawLine.trim()
    const mEn = enRe.exec(trimmed)
    if (mEn && mEn[1]) {
      paths.push(mEn[1].trim())
      continue
    }
    const mLoc = genericLocalizedRe.exec(trimmed)
    if (mLoc && mLoc[1] && !/\(\d+(?:,\d+)?\)\s*:/.test(trimmed)) {
      paths.push(mLoc[1].trim())
      continue
    }
    keptLines.push(rawLine)
  }

  return { paths, cleanedOutput: keptLines.join('\n') }
}

/**
 * Security Layer 2B: Verify MSVC's /sourceDependencies JSON manifest after cl.exe finishes.
 * Fails CLOSED if the manifest is missing or unreadable.
 */
export function findDisallowedSourceDependencies(
  depsJsonPath: string,
  allowedDirs: string[]
): { manifestPresent: boolean; disallowed: string[] } {
  if (!fs.existsSync(depsJsonPath)) {
    return { manifestPresent: false, disallowed: [] }
  }
  const normalizedAllowed = normalizeAllowedRoots(allowedDirs)
  let parsed: { Data?: { Source?: string; Includes?: string[] } }
  try {
    parsed = JSON.parse(fs.readFileSync(depsJsonPath, 'utf8')) as { Data?: { Source?: string; Includes?: string[] } }
  } catch {
    return { manifestPresent: false, disallowed: ['<unreadable /sourceDependencies manifest>'] }
  }

  const allPaths: string[] = []
  if (parsed.Data?.Source) allPaths.push(parsed.Data.Source)
  if (Array.isArray(parsed.Data?.Includes)) allPaths.push(...parsed.Data.Includes)

  const disallowed: string[] = []
  for (const p of allPaths) {
    if (!isResolvedPathAllowed(p, normalizedAllowed)) {
      disallowed.push(p)
    }
  }
  return { manifestPresent: true, disallowed }
}

/**
 * Security Layer 3: Scan any compiler output text for absolute drive paths (both `\` and `/`)
 * anywhere in a line, preserving paths that contain parentheses like `C:\Program Files (x86)\...`
 * while stopping cleanly before MSVC `(line,col):` suffixes or trailing linker prose.
 */
export function findDisallowedPathsInOutput(output: string, allowedDirs: string[]): string[] {
  const normalizedAllowed = normalizeAllowedRoots(allowedDirs)
  const disallowed: string[] = []
  // Stop before MSVC `(line[,col]):`, ` and object ` linker prose, next drive path, quotes, or EOL
  const absPathRe =
    /(?:^|[\s"'=])([A-Za-z]:[\\/][^\r\n"'<>|*?:]+?)(?=\(\d+(?:,\d+)?\)\s*:|\s+and\s+object\s+|\s+[A-Za-z]:[\\/]|["'<>|*?:]|\r?\n|$)/g
  for (const line of output.replace(/\r\n/g, '\n').split('\n')) {
    for (const m of line.matchAll(absPathRe)) {
      const candidate = m[1]!.trim()
      if (!candidate) continue
      if (!isResolvedPathAllowed(candidate, normalizedAllowed)) {
        disallowed.push(candidate)
      }
    }
  }
  return Array.from(new Set(disallowed))
}

export function parseMsvcDiagnostics(output: string, allowedDirs?: string[]): CompilerDiagnostic[] {
  const normalizedAllowed = allowedDirs ? normalizeAllowedRoots(allowedDirs) : null
  const diags: CompilerDiagnostic[] = []
  const lines = output.replace(/\r\n/g, '\n').split('\n')
  const fileLineRe = /^(.+?)\((\d+)(?:,(\d+))?\)\s*:\s*(fatal error|error|warning|note)\s+([A-Z]+\d+)\s*:\s*(.+)$/i
  const toolLevelRe = /^(cl|LINK|LIB)\s*:\s*(?:Command line\s+)?(fatal error|error|warning)\s+([A-Z]+\d+)\s*:\s*(.+)$/i

  for (const rawLine of lines) {
    const line = rawLine.trim()
    const m = fileLineRe.exec(line)
    if (m) {
      const diagPath = m[1]!.trim()
      // Layer 3 defense: never surface diagnostics from files outside allowed dirs
      if (normalizedAllowed && path.isAbsolute(diagPath) && !isResolvedPathAllowed(diagPath, normalizedAllowed)) {
        continue
      }
      const sevRaw = m[4]!.toLowerCase()
      const severity: CompilerDiagnostic['severity'] =
        sevRaw === 'fatal error' ? 'fatal' : sevRaw === 'error' ? 'error' : sevRaw === 'warning' ? 'warning' : 'note'
      diags.push({
        file: path.basename(diagPath),
        line: Number(m[2]),
        column: m[3] ? Number(m[3]) : undefined,
        severity,
        code: m[5]!.toUpperCase(),
        message: m[6]!.trim(),
      })
      continue
    }

    const tm = toolLevelRe.exec(line)
    if (tm) {
      const sevRaw = tm[2]!.toLowerCase()
      const severity: CompilerDiagnostic['severity'] =
        sevRaw === 'fatal error' ? 'fatal' : sevRaw === 'error' ? 'error' : 'warning'
      diags.push({
        file: tm[1]!,
        line: 0,
        severity,
        code: tm[3]!.toUpperCase(),
        message: tm[4]!.trim(),
      })
    }
  }
  return diags
}

export async function compileCheckStudy(options: {
  filePath: string
  acsSourceDir: string
  dataDir: string
  extraRoots: string[]
  cacheDir: string
  mode: 'syntax' | 'object' | 'dll'
  allowDllWrite?: boolean
  warningLevel?: 3 | 4
}): Promise<CompileResult> {
  const allowedRoots = [options.acsSourceDir, ...options.extraRoots]
  const resolved = validateAndResolvePath(options.filePath, {
    allowedRoots,
    allowedExtensions: ['.cpp', '.cc', '.cxx'],
    forbidShellMeta: true,
  })

  // Layer 1: pre-scan directives before invoking cl.exe
  const { text } = readFileSafe(resolved, {
    allowedRoots,
    allowedExtensions: ['.cpp', '.cc', '.cxx'],
    maxBytes: 12 * 1024 * 1024,
  })
  const directiveViolations = scanUnsafeDirectives(text, path.dirname(resolved), allowedRoots)
  if (directiveViolations.length > 0) {
    throw new Error(`Security pre-scan rejected file before compiling:\n- ${directiveViolations.join('\n- ')}`)
  }

  const { env, clPath, includeDirs } = await getMsvcEnv()
  const wLevel = options.warningLevel === 4 ? '/W4' : '/W3'
  const baseName = path.basename(resolved, path.extname(resolved))

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-chk-'))
  const depsJsonPath = path.join(tempDir, 'deps.json')

  // Match Sierra Chart's VisualCCompile.Bat defines & flags closely
  const args: string[] = [
    '/nologo',
    '/std:c++17',
    '/EHa',
    '/GR-',
    '/Zc:wchar_t',
    '/fp:precise',
    '/D',
    'NDEBUG',
    '/D',
    '_WINDOWS',
    '/D',
    '_USRDLL',
    '/D',
    '_WINDLL',
    wLevel,
    `/I${options.acsSourceDir}`,
    '/showIncludes',
    '/sourceDependencies',
    depsJsonPath,
  ]

  let outputPath: string | null = null

  if (options.mode === 'syntax') {
    args.push('/Zs', resolved)
  } else if (options.mode === 'object') {
    outputPath = path.join(tempDir, `${baseName}.obj`)
    args.push('/c', `/Fo${outputPath}`, resolved)
  } else {
    const targetDir = options.allowDllWrite ? options.dataDir : path.join(options.cacheDir, 'build')
    fs.mkdirSync(targetDir, { recursive: true })
    outputPath = path.join(targetDir, `${baseName}_64.dll`)
    args.push(
      '/O2',
      '/MT',
      '/LD',
      `/Fo${path.join(tempDir, `${baseName}.obj`)}`,
      `/Fe${outputPath}`,
      resolved,
      '/link',
      'gdi32.lib',
      'user32.lib',
      `/IMPLIB:${path.join(tempDir, `${baseName}.lib`)}`,
      `/PDB:${path.join(tempDir, `${baseName}.pdb`)}`
    )
  }

  const started = Date.now()
  let exitCode = 0
  let combined = ''
  let timedOut = false
  // Strictly scoped dependency allowlist for Layer 2A (/showIncludes) & Layer 2B (/sourceDependencies)
  const allowedDepDirs = [path.dirname(resolved), ...allowedRoots, ...includeDirs]
  const normalizedAllowed = normalizeAllowedRoots(allowedDepDirs)
  // Layer 3 output allowlist also permits the ephemeral tempDir and exact outputPath emitted by LINK.exe
  const allowedOutputDirs = [...allowedDepDirs, tempDir, ...(outputPath ? [outputPath] : [])]
  let manifestPresent = false

  try {
    try {
      const res = await execFileAsync(clPath, args, {
        cwd: path.dirname(resolved),
        env,
        shell: false,
        windowsHide: true,
        timeout: 60000,
        maxBuffer: 8 * 1024 * 1024,
      })
      combined = `${res.stdout}\n${res.stderr}`.trim()
    } catch (err: unknown) {
      const e = err as { code?: number | string; killed?: boolean; signal?: string; stdout?: string; stderr?: string; message?: string }
      exitCode = typeof e.code === 'number' ? e.code : 1
      timedOut = Boolean(e.killed || e.signal === 'SIGTERM')
      // Do NOT append e.message (which echoes command/paths); keep only cl.exe stdout/stderr
      combined = `${e.stdout ?? ''}\n${e.stderr ?? ''}`.trim()
    }

    // Layer 2A: Check EVERY /showIncludes path emitted by cl.exe (survives C1083 fatal errors & timeouts)
    const { paths: showIncPaths, cleanedOutput } = extractShowIncludesPaths(combined)
    const disallowedShowInc = showIncPaths.filter((p) => !isResolvedPathAllowed(p, normalizedAllowed))

    // Layer 2B: Cross-check /sourceDependencies JSON manifest (locale-independent)
    const depCheck = findDisallowedSourceDependencies(depsJsonPath, allowedDepDirs)
    manifestPresent = depCheck.manifestPresent

    // Layer 3: Scan remaining output for ANY absolute path (both \ and /) outside allowed output dirs
    const disallowedInOut = findDisallowedPathsInOutput(cleanedOutput, allowedOutputDirs)

    const allDisallowed = Array.from(new Set([...disallowedShowInc, ...depCheck.disallowed, ...disallowedInOut]))
    if (allDisallowed.length > 0) {
      if (outputPath && options.mode === 'dll' && fs.existsSync(outputPath)) {
        try {
          fs.unlinkSync(outputPath)
        } catch {
          // ignore
        }
      }
      throw new Error(
        `Security check blocked compile output: compiler accessed ${allDisallowed.length} path(s) outside allowed directories.`
      )
    }

    // Fail closed if cl.exe timed out or was killed without completing dependency verification
    if (timedOut) {
      throw new Error('Compile check timed out before dependency verification completed; compiler output suppressed for safety.')
    }

    // Fail closed on missing /sourceDependencies manifest: never expose rawExcerpt if manifest wasn't written
    combined = cleanedOutput
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true })
    } catch {
      // ignore temp cleanup failure
    }
  }

  const durationMs = Date.now() - started
  const diagnostics = parseMsvcDiagnostics(combined, allowedOutputDirs)
  const errorCount = diagnostics.filter((d) => d.severity === 'error' || d.severity === 'fatal').length
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length

  // If /sourceDependencies was not written (e.g., fatal error C1083), fail closed on rawExcerpt and
  // return only structured diagnostics whose own file path was verified inside allowed dirs
  const safeRawLines = manifestPresent
    ? combined
        .replace(/\r\n/g, '\n')
        .split('\n')
        .filter((ln) => findDisallowedPathsInOutput(ln, allowedOutputDirs).length === 0)
    : []

  return {
    ok: exitCode === 0 && errorCount === 0 && manifestPresent,
    mode: options.mode,
    file: path.basename(resolved),
    exitCode,
    durationMs,
    outputPath: exitCode === 0 && options.mode === 'dll' ? outputPath : null,
    errorCount,
    warningCount,
    diagnostics: diagnostics.slice(0, 60),
    rawExcerpt: safeRawLines.join('\n').slice(0, 2800),
  }
}

export function readBuildProgramOutput(acsSourceDir: string): { exists: boolean; excerpt: string; diagnostics: CompilerDiagnostic[] } {
  const p = path.join(acsSourceDir, 'BuildProgramOutput.txt')
  if (!fs.existsSync(p)) return { exists: false, excerpt: '', diagnostics: [] }
  const fd = fs.openSync(p, 'r')
  try {
    const stat = fs.fstatSync(fd)
    const maxTail = 64 * 1024
    const readSize = Math.min(stat.size, maxTail)
    const startPos = Math.max(0, stat.size - readSize)
    const buf = Buffer.alloc(readSize)
    fs.readSync(fd, buf, 0, readSize, startPos)
    const raw = buf.toString('utf8').replace(/\r\n/g, '\n')
    return {
      exists: true,
      excerpt: raw.slice(-3000),
      diagnostics: parseMsvcDiagnostics(raw).slice(0, 30),
    }
  } catch {
    return { exists: false, excerpt: '', diagnostics: [] }
  } finally {
    fs.closeSync(fd)
  }
}
