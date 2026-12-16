import { execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { lookupAcsil, type HeaderIndex } from './headers.js'
import { isUnsafeWindowsPath, normalizePathKey, readFileSafe, validateAndResolvePath, writeFileAtomic } from './paths.js'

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
  suggestion?: string
}

export interface CompileResult {
  ok: boolean
  mode: 'syntax' | 'object' | 'dll'
  file: string
  exitCode: number
  durationMs: number
  envCached: boolean
  outputPath: string | null
  mapPath?: string | null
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
  fromDiskCache: boolean
}

interface DiskMsvcEnvCache {
  schemaVersion: number
  vcvarsallPath: string
  vcvarsallSha256: string
  installRoot: string
  clPath: string
  clMtimeMs: number
  pathEntries: string[]
  toolchainEnv: Record<string, string>
}

const MSVC_ENV_CACHE_SCHEMA = 2
let cachedEnvPromise: Promise<CapturedMsvcEnv> | null = null
let envServedOnce = false

const ALLOWED_MSVC_ENV_KEYS = new Set([
  'INCLUDE',
  'LIB',
  'LIBPATH',
  'EXTERNAL_INCLUDE',
  'VCTOOLSINSTALLDIR',
  'VCTOOLSREDISTDIR',
  'VCTOOLSVERSION',
  'VCINSTALLDIR',
  'VCIDEINSTALLDIR',
  'VSINSTALLDIR',
  'WINDOWSSDKDIR',
  'WINDOWSSDKVERSION',
  'WINDOWSSDKLIBVERSION',
  'WINDOWSSDKBINPATH',
  'WINDOWSSDKVERBINPATH',
  'UNIVERSALCRTSDKDIR',
  'UCRTVERSION',
  'PLATFORM',
  'VSCMD_ARG_TGT_ARCH',
  'VSCMD_ARG_HOST_ARCH',
  'VSCMD_VER',
  'DEVENVDIR',
  'EXTENSIONSDKDIR',
  'NETFXSDKDIR',
])

const FORBIDDEN_COMPILER_ENV_KEYS = new Set(['CL', '_CL_', 'LINK', '_LINK_'])

const SAFE_LIVE_BASE_ENV_KEYS = [
  'SystemRoot',
  'WINDIR',
  'ComSpec',
  'TEMP',
  'TMP',
  'OS',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_IDENTIFIER',
  'SystemDrive',
  'PATHEXT',
]

function getAllowedToolchainParents(installRoot: string): string[] {
  const parents = [
    installRoot,
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Kits'),
    path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Windows Kits'),
  ]
  const resolved: string[] = []
  for (const p of parents) {
    try {
      resolved.push(fs.realpathSync(p))
    } catch {
      resolved.push(path.resolve(p))
    }
  }
  return resolved
}

function isPathInsideAnyDir(targetPath: string, roots: string[]): boolean {
  let targetKey: string
  try {
    targetKey = normalizePathKey(fs.realpathSync(targetPath))
  } catch {
    targetKey = normalizePathKey(targetPath)
  }
  const sep = path.sep
  return roots.some((r) => {
    const rk = normalizePathKey(r)
    return targetKey === rk || targetKey.startsWith(rk.endsWith(sep) ? rk : rk + sep)
  })
}

export function extractAllowlistedMsvcEnv(
  rawEnv: Record<string, string>,
  installRoot: string
): { toolchainEnv: Record<string, string>; pathEntries: string[] } {
  const allowedParents = getAllowedToolchainParents(installRoot)
  const toolchainEnv: Record<string, string> = {}
  let rawPath = ''

  const DIR_LIST_KEYS = new Set(['INCLUDE', 'LIB', 'EXTERNAL_INCLUDE', 'LIBPATH'])
  for (const [k, v] of Object.entries(rawEnv)) {
    const up = k.toUpperCase()
    if (FORBIDDEN_COMPILER_ENV_KEYS.has(up)) continue
    if (up === 'PATH') {
      rawPath = v
      continue
    }
    if (ALLOWED_MSVC_ENV_KEYS.has(up)) {
      if (DIR_LIST_KEYS.has(up)) {
        const filtered = v
          .split(';')
          .map((s) => s.trim())
          .filter((s) => Boolean(s) && fs.existsSync(s) && isPathInsideAnyDir(s, allowedParents))
        if (filtered.length > 0) toolchainEnv[up] = filtered.join(';')
      } else {
        toolchainEnv[up] = v
      }
    }
  }

  const pathEntries: string[] = []
  const seen = new Set<string>()
  for (const entry of rawPath.split(';')) {
    const trimmed = entry.trim()
    if (!trimmed) continue
    if (!isPathInsideAnyDir(trimmed, allowedParents)) continue
    const key = normalizePathKey(trimmed)
    if (seen.has(key)) continue
    seen.add(key)
    pathEntries.push(trimmed)
  }

  return { toolchainEnv, pathEntries }
}

export function assembleSafeCompilerEnv(
  toolchainEnv: Record<string, string>,
  pathEntries: string[]
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const k of SAFE_LIVE_BASE_ENV_KEYS) {
    const v = process.env[k]
    if (typeof v === 'string' && v.length > 0) {
      env[k] = v
    }
  }
  for (const [k, v] of Object.entries(toolchainEnv)) {
    const up = k.toUpperCase()
    if (FORBIDDEN_COMPILER_ENV_KEYS.has(up)) continue
    if (!ALLOWED_MSVC_ENV_KEYS.has(up)) continue
    env[up] = v
  }
  const sysRoot = process.env['SystemRoot'] || 'C:\\Windows'
  const basePath = [path.join(sysRoot, 'System32'), sysRoot]
  env['PATH'] = [...pathEntries, ...basePath].join(';')
  return env
}

function getMsvcEnvCachePath(cacheDir: string, vcvarsallSha256: string): string {
  return path.join(cacheDir, 'cache', `msvc-env-${vcvarsallSha256.slice(0, 12)}.json`)
}

export function tryLoadMsvcEnvDiskCache(
  cacheDir: string,
  vcvarsallPath: string,
  vcvarsallSha256: string,
  installRoot: string
): CapturedMsvcEnv | null {
  const cacheFile = getMsvcEnvCachePath(cacheDir, vcvarsallSha256)
  try {
    if (!fs.existsSync(cacheFile)) return null
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as Partial<DiskMsvcEnvCache>
    if (parsed.schemaVersion !== MSVC_ENV_CACHE_SCHEMA) {
      // Remove legacy schema-1 cache files that may contain unfiltered env vars
      try {
        fs.unlinkSync(cacheFile)
      } catch {
        // ignore unlink error
      }
      return null
    }
    if (
      parsed.vcvarsallPath !== vcvarsallPath ||
      parsed.vcvarsallSha256 !== vcvarsallSha256 ||
      !parsed.clPath ||
      !parsed.toolchainEnv ||
      typeof parsed.toolchainEnv !== 'object' ||
      !Array.isArray(parsed.pathEntries)
    ) {
      return null
    }

    const allowedParents = getAllowedToolchainParents(installRoot)

    // Security: resolve realpath of clPath, require exact basename cl.exe inside installRoot, and verify mtime
    const realClPath = fs.realpathSync(parsed.clPath)
    if (path.basename(realClPath).toLowerCase() !== 'cl.exe') return null
    if (!isPathInsideAnyDir(realClPath, [allowedParents[0]!])) return null
    const clStat = fs.statSync(realClPath)
    if (Math.floor(clStat.mtimeMs) !== parsed.clMtimeMs) return null

    // Security: validate every cached toolchain key is strictly allowlisted (never CL/_CL_/LINK/_LINK_ or secrets)
    const cleanToolchain: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed.toolchainEnv)) {
      const up = k.toUpperCase()
      if (FORBIDDEN_COMPILER_ENV_KEYS.has(up) || !ALLOWED_MSVC_ENV_KEYS.has(up) || typeof v !== 'string') {
        return null
      }
      cleanToolchain[up] = v
    }

    // Security: validate every PATH entry exists and resolves inside VS installRoot or Windows Kits
    const validPathEntries: string[] = []
    for (const p of parsed.pathEntries) {
      if (typeof p !== 'string' || !p.trim()) return null
      if (!fs.existsSync(p) || !isPathInsideAnyDir(p, allowedParents)) return null
      validPathEntries.push(p)
    }

    // Security: rebuild includeDirs directly from cached INCLUDE and verify every directory exists & stays inside allowedParents
    const includeVar = cleanToolchain['INCLUDE'] || ''
    const includeDirs = includeVar
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
    if (includeDirs.length === 0) return null
    for (const d of includeDirs) {
      if (!fs.existsSync(d) || !isPathInsideAnyDir(d, allowedParents)) return null
    }

    // Validate LIB, EXTERNAL_INCLUDE, and LIBPATH directories also stay inside allowedParents
    const libVar = cleanToolchain['LIB'] || ''
    const libDirs = libVar
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
    if (libDirs.length === 0) return null
    for (const d of libDirs) {
      if (!fs.existsSync(d) || !isPathInsideAnyDir(d, allowedParents)) return null
    }
    for (const optKey of ['EXTERNAL_INCLUDE', 'LIBPATH'] as const) {
      const optVal = cleanToolchain[optKey] || ''
      for (const d of optVal.split(';').map((s) => s.trim()).filter(Boolean)) {
        if (!fs.existsSync(d) || !isPathInsideAnyDir(d, allowedParents)) return null
      }
    }

    const env = assembleSafeCompilerEnv(cleanToolchain, validPathEntries)
    return {
      env,
      clPath: realClPath,
      includeDirs,
      fromDiskCache: true,
    }
  } catch {
    return null
  }
}

function invalidateMsvcEnvCache(cacheDir?: string): void {
  cachedEnvPromise = null
  envServedOnce = false
  if (!cacheDir) return
  try {
    const dir = path.join(cacheDir, 'cache')
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir)) {
      if (/^msvc-env-[0-9a-f]+\.json$/i.test(entry)) {
        try {
          fs.unlinkSync(path.join(dir, entry))
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
}

/**
 * Capture vcvarsall.bat amd64 environment ONCE with ZERO user-supplied input,
 * with verified per-user disk caching of allowlisted MSVC toolchain vars only (no shell secrets,
 * no CL/_CL_/LINK/_LINK_), keyed by vcvarsall SHA-256 + cl.exe mtime + installRoot.
 * Subsequent cl.exe invocations use execFile(clPath, args, { shell: false, env }).
 */
async function getMsvcEnv(cacheDir?: string, forceRefresh = false): Promise<CapturedMsvcEnv> {
  if (forceRefresh) {
    invalidateMsvcEnvCache(cacheDir)
  }
  if (cachedEnvPromise) {
    const res = await cachedEnvPromise
    return envServedOnce ? { ...res, fromDiskCache: true } : res
  }

  cachedEnvPromise = (async () => {
    const tc = await discoverMsvcToolchain()
    if (!tc.available || !tc.vcvarsallPath || !tc.installRoot) {
      throw new Error(tc.note)
    }

    if (/["%^&|<>!\r\n]/.test(tc.vcvarsallPath)) {
      throw new Error('Unexpected characters in vcvarsall.bat path.')
    }

    const vcvarsallSha256 = crypto
      .createHash('sha256')
      .update(tc.vcvarsallPath + '\n')
      .update(fs.readFileSync(tc.vcvarsallPath))
      .digest('hex')

    if (cacheDir && !forceRefresh) {
      const hit = tryLoadMsvcEnvDiskCache(cacheDir, tc.vcvarsallPath, vcvarsallSha256, tc.installRoot)
      if (hit) {
        envServedOnce = true
        return hit
      }
    }

    const marker = '__SIERRACHART_MCP_ENV_BEGIN__'
    const cmdLine = `call "${tc.vcvarsallPath}" amd64 >nul && echo ${marker} && set`
    const { stdout } = await runCmdVerbatim(cmdLine, 30000)

    const idx = stdout.indexOf(marker)
    if (idx < 0) {
      throw new Error('Failed to capture MSVC environment from vcvarsall.bat amd64.')
    }
    const envBlock = stdout.slice(idx + marker.length).split(/\r?\n/)
    const rawCaptured: Record<string, string> = {}
    for (const line of envBlock) {
      const eq = line.indexOf('=')
      if (eq <= 0) continue
      const k = line.slice(0, eq)
      const v = line.slice(eq + 1)
      rawCaptured[k] = v
    }

    const { toolchainEnv, pathEntries } = extractAllowlistedMsvcEnv(rawCaptured, tc.installRoot)
    let clPath = ''
    for (const dir of pathEntries) {
      const cand = path.join(dir, 'cl.exe')
      if (fs.existsSync(cand)) {
        clPath = fs.realpathSync(cand)
        break
      }
    }
    if (!clPath) {
      throw new Error('vcvarsall.bat succeeded but cl.exe was not found in allowlisted VS PATH.')
    }

    const includeVar = toolchainEnv['INCLUDE'] || ''
    const includeDirs = includeVar
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)

    if (cacheDir) {
      try {
        const clStat = fs.statSync(clPath)
        const payload: DiskMsvcEnvCache = {
          schemaVersion: MSVC_ENV_CACHE_SCHEMA,
          vcvarsallPath: tc.vcvarsallPath,
          vcvarsallSha256,
          installRoot: tc.installRoot,
          clPath,
          clMtimeMs: Math.floor(clStat.mtimeMs),
          pathEntries,
          toolchainEnv,
        }
        writeFileAtomic(getMsvcEnvCachePath(cacheDir, vcvarsallSha256), JSON.stringify(payload))
      } catch {
        // non-fatal cache write failure
      }
    }

    const env = assembleSafeCompilerEnv(toolchainEnv, pathEntries)
    envServedOnce = true
    return { env, clPath, includeDirs, fromDiskCache: false }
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

function editDistanceLe2(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 2) return false
  if (a === b) return true
  const m = a.length
  const n = b.length
  let prev = Array.from({ length: n + 1 }, (_, i) => i)
  for (let i = 1; i <= m; ++i) {
    const curr = [i]
    let rowMin = i
    for (let j = 1; j <= n; ++j) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const val = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost)
      curr.push(val)
      if (val < rowMin) rowMin = val
    }
    if (rowMin > 2) return false
    prev = curr
  }
  return prev[n]! <= 2
}

function camelTokens(name: string): string[] {
  return name
    .replace(/^m_/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3)
}

function scoreMemberSimilarity(missingName: string, candidateName: string): number {
  const missNorm = missingName.toLowerCase().replace(/^m_/, '')
  const candNorm = candidateName.toLowerCase().replace(/^m_/, '')
  if (missNorm === candNorm) return 100
  if (missNorm.length >= 4 && editDistanceLe2(missNorm, candNorm)) return 80
  const missToks = new Set(camelTokens(missingName))
  const candToks = new Set(camelTokens(candidateName))
  let overlap = 0
  for (const t of candToks) {
    if (missToks.has(t)) overlap += 1
  }
  return overlap >= 2 ? 20 + overlap * 10 : 0
}

/**
 * Enrich MSVC C2039 / C2065 / C3861 / C2664 errors with instant <2ms local HeaderIndex suggestions
 * so an AI agent fixes typos/namespaces in one turn without extra lookup round-trips.
 */
export function enrichMsvcDiagnostics(diagnostics: CompilerDiagnostic[], index?: HeaderIndex): CompilerDiagnostic[] {
  if (!index) return diagnostics
  return diagnostics.map((d) => {
    if (d.severity !== 'error' && d.severity !== 'fatal') return d
    // C2065 / C3861: undeclared identifier / identifier not found -> exact case-insensitive match ONLY
    if (d.code === 'C2065' || d.code === 'C3861') {
      const m = /'([A-Za-z_]\w*)'/.exec(d.message)
      if (m && m[1]) {
        const res = lookupAcsil(index, m[1], { limit: 5 })
        const exact = res.matches.find((x) => x.name.toLowerCase() === m[1]!.toLowerCase())
        if (exact) {
          const qual = exact.parentPath ? `${exact.parentPath}::${exact.name}` : exact.name
          return { ...d, suggestion: `Local header match: ${qual} (${exact.file}:${exact.line}) -> ${exact.signature}` }
        }
      }
    }
    // C2039: '<member>': is not a member of '<struct>'
    if (d.code === 'C2039') {
      const m = /'([A-Za-z_]\w*)': is not a member of '([^']+)'/.exec(d.message)
      if (m && m[1] && m[2]) {
        const missingName = m[1]
        const structName = m[2]
        const st =
          index.structs[structName] ??
          Object.values(index.structs).find((s) => s.name === structName || s.qualifiedName === structName)
        if (st) {
          const near = st.members
            .map((mem) => ({ name: mem.name, score: scoreMemberSimilarity(missingName, mem.name) }))
            .filter((x) => x.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 4)
            .map((x) => x.name)
          if (near.length > 0) {
            return { ...d, suggestion: `Similar members on ${st.qualifiedName}: ${near.join(', ')}` }
          }
        }
        // Also check if exact symbol exists on another struct (e.g., TotalFlatToFlatTrades on n_ACSIL::s_TradeStatistics)
        const elsewhere = lookupAcsil(index, missingName, { limit: 5 }).matches.find(
          (x) => x.name.toLowerCase() === missingName.toLowerCase() && Boolean(x.parentPath)
        )
        if (elsewhere && elsewhere.parentPath) {
          return { ...d, suggestion: `'${missingName}' exists on ${elsewhere.parentPath} (${elsewhere.file}:${elsewhere.line})` }
        }
      }
    }
    // C2664: argument type mismatch (e.g., s_ACSTradeStatistics vs n_ACSIL::s_TradeStatistics)
    if (d.code === 'C2664') {
      const m = /to '([^']+)'/.exec(d.message)
      if (m && m[1]) {
        const cleanType = m[1].replace(/const\s+|&|\*/g, '').trim()
        const st =
          index.structs[cleanType] ??
          Object.values(index.structs).find((s) => s.qualifiedName === cleanType || s.name === cleanType)
        if (st) {
          return {
            ...d,
            suggestion: `Expected type ${st.qualifiedName} (${st.file}:${st.startLine}-${st.endLine}); use lookup_acsil("${st.name}") for exact members.`,
          }
        }
      }
    }
    return d
  })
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
  headerIndex?: HeaderIndex
  _retriedFreshEnv?: boolean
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

  const { env, clPath, includeDirs, fromDiskCache } = await getMsvcEnv(options.cacheDir, Boolean(options._retriedFreshEnv))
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
  let mapPath: string | null = null

  if (options.mode === 'syntax') {
    args.push('/Zs', resolved)
  } else if (options.mode === 'object') {
    outputPath = path.join(tempDir, `${baseName}.obj`)
    args.push('/c', `/Fo${outputPath}`, resolved)
  } else {
    const stagingDir = path.join(options.cacheDir, 'build')
    fs.mkdirSync(stagingDir, { recursive: true })
    const targetDir = options.allowDllWrite ? options.dataDir : stagingDir
    fs.mkdirSync(targetDir, { recursive: true })
    outputPath = path.join(targetDir, `${baseName}_64.dll`)
    // Emit a .map file in staging so inspect_logs(source="crash") can resolve crash offsets to function names
    mapPath = path.join(stagingDir, `${baseName}_64.map`)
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
      `/MAP:${mapPath}`,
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
  // Layer 3 output allowlist also permits the ephemeral tempDir, exact outputPath, and staging mapPath emitted by LINK.exe
  const allowedOutputDirs = [
    ...allowedDepDirs,
    tempDir,
    ...(outputPath ? [outputPath] : []),
    ...(mapPath ? [mapPath] : []),
  ]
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
  const diagnostics = enrichMsvcDiagnostics(parseMsvcDiagnostics(combined, allowedOutputDirs), options.headerIndex)
  const errorCount = diagnostics.filter((d) => d.severity === 'error' || d.severity === 'fatal').length
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length

  // If a cached MSVC env hits C1083 on a system/SDK header (e.g. after a Windows SDK upgrade),
  // invalidate the disk cache and retry once with a fresh vcvarsall capture.
  if (
    fromDiskCache &&
    !options._retriedFreshEnv &&
    diagnostics.some((d) =>
      d.code === 'C1083' &&
      /Cannot open include file:\s*'(?:windows\.h|stdio\.h|stdlib\.h|string|vector|cmath|algorithm|cstdint|corecrt\.h|vcruntime\.h)'/i.test(
        d.message
      )
    )
  ) {
    return compileCheckStudy({ ...options, _retriedFreshEnv: true })
  }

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
    envCached: fromDiskCache,
    outputPath: exitCode === 0 && options.mode === 'dll' ? outputPath : null,
    ...(exitCode === 0 && options.mode === 'dll' && mapPath && fs.existsSync(mapPath) ? { mapPath } : {}),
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
