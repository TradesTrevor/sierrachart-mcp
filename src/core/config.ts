import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isUnsafeWindowsPath, writeFileAtomic } from './paths.js'

export interface Capabilities {
  allowWebDocs: boolean
  allowBuildDll: boolean
  allowDllWrite: boolean
}

export interface SierraInstall {
  rootDir: string
  acsSourceDir: string
  dataDir: string
  logsDir: string
  appVersion: string | null
  hasVisualCCompileBat: boolean
}

export interface RuntimeConfig {
  sierraDir: string | null
  allInstalls: SierraInstall[]
  extraRoots: string[]
  capabilities: Capabilities
  cacheDir: string
  configPath: string
  noUpdateCheck: boolean
}

export function getAppDataDir(): string {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    return path.join(localAppData, 'sierrachart-mcp')
  }
  const xdg = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache')
  return path.join(xdg, 'sierrachart-mcp')
}

export function getConfigPath(): string {
  return path.join(getAppDataDir(), 'config.json')
}

function isValidSierraDir(dir: string): boolean {
  if (isUnsafeWindowsPath(dir)) return false
  try {
    const acs = path.join(dir, 'ACS_Source')
    return fs.existsSync(path.join(acs, 'sierrachart.h'))
  } catch {
    return false
  }
}

export function inspectInstall(rootDir: string): SierraInstall | null {
  if (!isValidSierraDir(rootDir)) return null
  const resolved = path.resolve(rootDir)
  const acsSourceDir = path.join(resolved, 'ACS_Source')
  const dataDir = path.join(resolved, 'Data')
  const logsDir = path.join(resolved, 'Logs')
  let appVersion: string | null = null
  const verFile = path.join(resolved, 'VersionNumber.txt')
  try {
    if (fs.existsSync(verFile)) {
      const raw = fs.readFileSync(verFile, 'utf8').trim()
      if (/^\d+$/.test(raw)) appVersion = raw
    }
  } catch {
    // ignore unreadable VersionNumber.txt
  }
  return {
    rootDir: resolved,
    acsSourceDir,
    dataDir,
    logsDir,
    appVersion,
    hasVisualCCompileBat: fs.existsSync(path.join(acsSourceDir, 'VisualCCompile.Bat')),
  }
}

export function discoverSierraInstalls(explicitDir?: string | null): SierraInstall[] {
  const candidates = new Set<string>()
  if (explicitDir) candidates.add(explicitDir)
  if (process.env.SIERRACHART_DIR) candidates.add(process.env.SIERRACHART_DIR)

  if (process.platform === 'win32') {
    for (const drive of ['C:', 'D:']) {
      const root = `${drive}\\`
      if (!fs.existsSync(root)) continue
      candidates.add(path.join(root, 'SierraChart'))
      try {
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
          if (entry.isDirectory() && /^sierrachart/i.test(entry.name)) {
            candidates.add(path.join(root, entry.name))
          }
        }
      } catch {
        // ignore unreadable drive root
      }
    }
  } else {
    const home = os.homedir()
    candidates.add(path.join(home, '.wine', 'drive_c', 'SierraChart'))
    candidates.add(path.join(home, 'SierraChart'))
    const bottlesDir = path.join(home, 'Library', 'Application Support', 'CrossOver', 'Bottles')
    if (fs.existsSync(bottlesDir)) {
      try {
        for (const bottle of fs.readdirSync(bottlesDir, { withFileTypes: true })) {
          if (bottle.isDirectory()) {
            candidates.add(path.join(bottlesDir, bottle.name, 'drive_c', 'SierraChart'))
          }
        }
      } catch {
        // ignore
      }
    }
  }

  const found: SierraInstall[] = []
  const seen = new Set<string>()
  for (const cand of candidates) {
    const inst = inspectInstall(cand)
    if (!inst) continue
    const key = process.platform === 'win32' ? inst.rootDir.toLowerCase() : inst.rootDir
    if (seen.has(key)) continue
    seen.add(key)
    found.push(inst)
  }
  return found
}

interface DiskConfig {
  sierraDir?: string
  extraRoots?: string[]
  allowWebDocs?: boolean
  allowBuildDll?: boolean
  allowDllWrite?: boolean
  noUpdateCheck?: boolean
}

function readDiskConfig(configPath: string): DiskConfig {
  try {
    if (!fs.existsSync(configPath)) return {}
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    if (parsed && typeof parsed === 'object') return parsed as DiskConfig
  } catch {
    // ignore corrupt config; fall back to defaults
  }
  return {}
}

function envBool(name: string, fallback: boolean): boolean {
  const v = process.env[name]
  if (v === undefined) return fallback
  return v === '1' || v.toLowerCase() === 'true'
}

export function loadRuntimeConfig(overrideSierraDir?: string | null): RuntimeConfig {
  const cacheDir = getAppDataDir()
  const configPath = getConfigPath()
  const disk = readDiskConfig(configPath)

  const preferredRaw = overrideSierraDir ?? process.env.SIERRACHART_DIR ?? disk.sierraDir ?? null
  if (preferredRaw && isUnsafeWindowsPath(preferredRaw)) {
    throw new Error(`Rejected unsafe Sierra Chart directory: ${isUnsafeWindowsPath(preferredRaw)}`)
  }
  const preferred = preferredRaw
  const allInstalls = discoverSierraInstalls(preferred)

  let sierraDir: string | null = null
  if (preferred && inspectInstall(preferred)) {
    sierraDir = path.resolve(preferred)
  } else if (allInstalls[0]) {
    sierraDir = allInstalls[0].rootDir
  }

  const extraRootsFromEnv = (process.env.SIERRACHART_MCP_EXTRA_ROOTS || '')
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean)
  const extraRoots = Array.from(new Set([...(disk.extraRoots ?? []), ...extraRootsFromEnv])).filter(
    (r) => !isUnsafeWindowsPath(r)
  )

  return {
    sierraDir,
    allInstalls,
    extraRoots,
    capabilities: {
      // Capabilities come strictly from local config/env, never from tool args.
      allowWebDocs: envBool('SIERRACHART_MCP_ALLOW_WEB', Boolean(disk.allowWebDocs)),
      allowBuildDll: envBool('SIERRACHART_MCP_ALLOW_BUILD_DLL', Boolean(disk.allowBuildDll)),
      allowDllWrite: envBool('SIERRACHART_MCP_ALLOW_DLL_WRITE', Boolean(disk.allowDllWrite)),
    },
    cacheDir,
    configPath,
    noUpdateCheck: envBool('SIERRACHART_MCP_NO_UPDATE_CHECK', Boolean(disk.noUpdateCheck)) || Boolean(process.env.CI),
  }
}

export function saveDiskConfig(patch: Partial<DiskConfig>): string {
  const configPath = getConfigPath()
  const current = readDiskConfig(configPath)
  const next = { ...current, ...patch }
  writeFileAtomic(configPath, JSON.stringify(next, null, 2) + '\n')
  return configPath
}
