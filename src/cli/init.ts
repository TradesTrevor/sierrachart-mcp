import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { discoverMsvcToolchain } from '../core/compile.js'
import { loadRuntimeConfig, saveDiskConfig } from '../core/config.js'
import { writeFileAtomic } from '../core/paths.js'
import { SierraWorkspace } from '../core/registry.js'

export interface ClientTarget {
  id: string
  label: string
  configPath: string
  format: 'json-mcpServers' | 'json-servers' | 'toml-codex'
  detected: boolean
}

export function resolveInstalledCliPath(): string {
  const thisFile = fileURLToPath(import.meta.url)
  const dir = path.dirname(thisFile)
  if (path.basename(thisFile) === 'cli.js' && path.basename(dir) === 'dist') {
    return thisFile
  }
  const distCandidate = path.resolve(dir, '..', '..', 'dist', 'cli.js')
  if (fs.existsSync(distCandidate)) return distCandidate
  throw new Error(`Compiled entrypoint not found at ${distCandidate}. Run "npm run build" before running init.`)
}

export function discoverClientTargets(): ClientTarget[] {
  const home = os.homedir()
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming')

  const candidates: Array<Omit<ClientTarget, 'detected'> & { detectDir: string }> = [
    {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      configPath:
        process.platform === 'win32'
          ? path.join(appData, 'Claude', 'claude_desktop_config.json')
          : process.platform === 'darwin'
            ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
            : path.join(home, '.config', 'Claude', 'claude_desktop_config.json'),
      detectDir:
        process.platform === 'win32'
          ? path.join(appData, 'Claude')
          : process.platform === 'darwin'
            ? path.join(home, 'Library', 'Application Support', 'Claude')
            : path.join(home, '.config', 'Claude'),
      format: 'json-mcpServers',
    },
    {
      id: 'claude-code',
      label: 'Claude Code',
      configPath: path.join(home, '.claude.json'),
      detectDir: path.join(home, '.claude'),
      format: 'json-mcpServers',
    },
    {
      id: 'cursor',
      label: 'Cursor',
      configPath: path.join(home, '.cursor', 'mcp.json'),
      detectDir: path.join(home, '.cursor'),
      format: 'json-mcpServers',
    },
    {
      id: 'windsurf',
      label: 'Windsurf',
      configPath: path.join(home, '.codeium', 'windsurf', 'mcp_config.json'),
      detectDir: path.join(home, '.codeium', 'windsurf'),
      format: 'json-mcpServers',
    },
    {
      id: 'vscode',
      label: 'VS Code Copilot',
      configPath:
        process.platform === 'win32'
          ? path.join(appData, 'Code', 'User', 'mcp.json')
          : process.platform === 'darwin'
            ? path.join(home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json')
            : path.join(home, '.config', 'Code', 'User', 'mcp.json'),
      detectDir:
        process.platform === 'win32'
          ? path.join(appData, 'Code', 'User')
          : process.platform === 'darwin'
            ? path.join(home, 'Library', 'Application Support', 'Code', 'User')
            : path.join(home, '.config', 'Code', 'User'),
      format: 'json-servers',
    },
    {
      id: 'codex',
      label: 'Codex CLI',
      configPath: path.join(home, '.codex', 'config.toml'),
      detectDir: path.join(home, '.codex'),
      format: 'toml-codex',
    },
    {
      id: 'antigravity',
      label: 'Antigravity',
      configPath: path.join(home, '.gemini', 'antigravity', 'mcp_config.json'),
      detectDir: path.join(home, '.gemini', 'antigravity'),
      format: 'json-mcpServers',
    },
  ]

  return candidates.map((c) => ({
    id: c.id,
    label: c.label,
    configPath: c.configPath,
    format: c.format,
    detected: fs.existsSync(c.configPath) || fs.existsSync(c.detectDir),
  }))
}

function escapeTomlBasic(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/**
 * Line-based Codex TOML updater that cleanly removes any prior [mcp_servers.sierrachart],
 * [mcp_servers.sierrachart.*] sections, or inline `mcp_servers.sierrachart = ...` lines
 * without corrupting comments, paths containing `$`, or adjacent tables.
 */
export function patchCodexToml(existing: string, nodePath: string, cliPath: string, sierraDir: string | null): string {
  const clean = existing.charCodeAt(0) === 0xfeff ? existing.slice(1) : existing
  const lines = clean.replace(/\r\n/g, '\n').split('\n')
  const kept: string[] = []
  let skipping = false
  const preservedEnvLines: string[] = []
  let inOurEnv = false

  for (const line of lines) {
    const trimmed = line.trim()
    const headerMatch = /^\[\s*([^\]]+)\s*\]\s*(?:#.*)?$/.exec(trimmed)
    if (headerMatch && headerMatch[1]) {
      const tableName = headerMatch[1].trim()
      if (tableName === 'mcp_servers.sierrachart') {
        skipping = true
        inOurEnv = false
        continue
      }
      if (tableName === 'mcp_servers.sierrachart.env') {
        skipping = true
        inOurEnv = true
        continue
      }
      if (tableName.startsWith('mcp_servers.sierrachart.')) {
        skipping = true
        inOurEnv = false
        continue
      }
      skipping = false
      inOurEnv = false
      kept.push(line)
      continue
    }

    if (skipping) {
      if (inOurEnv && trimmed && !trimmed.startsWith('#') && !/^SIERRACHART_DIR\s*=/.test(trimmed)) {
        preservedEnvLines.push(line)
      }
      continue
    }

    // Remove inline table form `mcp_servers.sierrachart = { ... }`
    if (/^mcp_servers\.sierrachart\s*=/.test(trimmed)) continue

    kept.push(line)
  }

  while (kept.length > 0 && kept[kept.length - 1]!.trim() === '') kept.pop()

  const blockLines = [
    '[mcp_servers.sierrachart]',
    `command = "${escapeTomlBasic(nodePath)}"`,
    `args = ["${escapeTomlBasic(cliPath)}", "serve"]`,
  ]
  if (sierraDir || preservedEnvLines.length > 0) {
    blockLines.push('', '[mcp_servers.sierrachart.env]')
    if (sierraDir) {
      blockLines.push(`SIERRACHART_DIR = "${escapeTomlBasic(sierraDir)}"`)
    }
    blockLines.push(...preservedEnvLines)
  }

  const prefix = kept.length > 0 ? kept.join('\n') + '\n\n' : ''
  return prefix + blockLines.join('\n') + '\n'
}

function makeSafeBackup(configPath: string): string | undefined {
  if (!fs.existsSync(configPath)) return undefined
  const firstBak = `${configPath}.bak`
  if (!fs.existsSync(firstBak)) {
    fs.copyFileSync(configPath, firstBak)
    return firstBak
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const tsBak = `${configPath}.bak.${stamp}`
  fs.copyFileSync(configPath, tsBak)
  return tsBak
}

function tryConfigureClaudeCodeViaCli(nodePath: string, cliPath: string, sierraDir: string | null): boolean {
  try {
    const args = ['mcp', 'add', '-s', 'user']
    if (sierraDir) args.push('-e', `SIERRACHART_DIR=${sierraDir}`)
    args.push('sierrachart', '--', nodePath, cliPath, 'serve')
    execFileSync('claude', args, { stdio: 'ignore', windowsHide: true, timeout: 10000 })
    return true
  } catch {
    return false
  }
}

export function upsertClientConfig(
  target: ClientTarget,
  nodePath: string,
  cliPath: string,
  sierraDir: string | null,
  dryRun: boolean
): { status: 'updated' | 'dry-run' | 'error'; backupPath?: string; message: string } {
  const envObj: Record<string, string> = {}
  if (sierraDir) envObj['SIERRACHART_DIR'] = sierraDir

  if (dryRun) {
    return {
      status: 'dry-run',
      message: `Would register sierrachart (${nodePath} ${cliPath} serve) in ${target.configPath}`,
    }
  }

  // Prefer Claude Code's own CLI to avoid racing with a live ~/.claude.json writer
  if (target.id === 'claude-code' && tryConfigureClaudeCodeViaCli(nodePath, cliPath, sierraDir)) {
    return { status: 'updated', message: 'Configured Claude Code via `claude mcp add -s user sierrachart`' }
  }

  fs.mkdirSync(path.dirname(target.configPath), { recursive: true })
  const backupPath = makeSafeBackup(target.configPath)

  if (target.format === 'toml-codex') {
    const existing = fs.existsSync(target.configPath) ? fs.readFileSync(target.configPath, 'utf8') : ''
    const next = patchCodexToml(existing, nodePath, cliPath, sierraDir)
    writeFileAtomic(target.configPath, next)
    return { status: 'updated', backupPath, message: `Updated ${target.configPath}` }
  }

  // JSON config (mcpServers or VS Code servers)
  const rootKey = target.format === 'json-servers' ? 'servers' : 'mcpServers'
  let json: Record<string, unknown> = {}
  if (fs.existsSync(target.configPath)) {
    try {
      let raw = fs.readFileSync(target.configPath, 'utf8')
      if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1)
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
          status: 'error',
          backupPath,
          message: `Skipped ${target.configPath}: root JSON value is not an object.`,
        }
      }
      json = parsed as Record<string, unknown>
    } catch {
      return {
        status: 'error',
        backupPath,
        message: `Skipped ${target.configPath}: existing file is not valid JSON.`,
      }
    }
  }

  const rawBucket = json[rootKey]
  const bucket: Record<string, unknown> =
    rawBucket && typeof rawBucket === 'object' && !Array.isArray(rawBucket)
      ? { ...(rawBucket as Record<string, unknown>) }
      : {}

  // Preserve any custom user env vars already configured on sierrachart
  const prevEntry = bucket['sierrachart']
  const prevEnv =
    prevEntry &&
    typeof prevEntry === 'object' &&
    !Array.isArray(prevEntry) &&
    (prevEntry as Record<string, unknown>)['env'] &&
    typeof (prevEntry as Record<string, unknown>)['env'] === 'object' &&
    !Array.isArray((prevEntry as Record<string, unknown>)['env'])
      ? ((prevEntry as Record<string, unknown>)['env'] as Record<string, unknown>)
      : {}

  const mergedEnv = { ...prevEnv, ...envObj }
  const entry: Record<string, unknown> =
    target.format === 'json-servers'
      ? {
          type: 'stdio',
          command: nodePath,
          args: [cliPath, 'serve'],
          ...(Object.keys(mergedEnv).length > 0 ? { env: mergedEnv } : {}),
        }
      : {
          command: nodePath,
          args: [cliPath, 'serve'],
          ...(Object.keys(mergedEnv).length > 0 ? { env: mergedEnv } : {}),
        }

  bucket['sierrachart'] = entry
  json[rootKey] = bucket
  writeFileAtomic(target.configPath, JSON.stringify(json, null, 2) + '\n')
  return { status: 'updated', backupPath, message: `Updated ${target.configPath}` }
}

export async function runInit(options: {
  sierraDir?: string
  clients?: string[]
  dryRun?: boolean
  yes?: boolean
  json?: boolean
}): Promise<unknown> {
  const cfg = loadRuntimeConfig(options.sierraDir)
  const msvc = await discoverMsvcToolchain()
  const nodePath = process.execPath
  const cliPath = resolveInstalledCliPath()

  // Require explicit consent (--client <id|all> or --yes) before editing client config files
  const effectiveDryRun = Boolean(options.dryRun) || (!options.yes && (!options.clients || options.clients.length === 0))

  if (!effectiveDryRun && cfg.sierraDir) {
    saveDiskConfig({ sierraDir: cfg.sierraDir })
  }

  const allTargets = discoverClientTargets()
  const chosen =
    options.clients && options.clients.length > 0
      ? allTargets.filter((t) => options.clients!.includes(t.id) || options.clients!.includes('all'))
      : allTargets.filter((t) => t.detected)

  const clientResults = chosen.map((t) => ({
    id: t.id,
    label: t.label,
    configPath: t.configPath,
    ...upsertClientConfig(t, nodePath, cliPath, cfg.sierraDir, effectiveDryRun),
  }))

  const ws = new SierraWorkspace(cfg.sierraDir)
  const doctorReport = await ws.executeTool('doctor', {})

  return {
    dryRun: effectiveDryRun,
    ...(effectiveDryRun && !options.dryRun
      ? {
          note: 'Preview only: no client configs were modified. Pass --yes to configure all detected clients, or --client cursor,claude-code to target specific clients.',
        }
      : {}),
    nodePath,
    cliPath,
    sierraDir: cfg.sierraDir,
    msvcAvailable: msvc.available,
    configuredClients: clientResults,
    availableClientIds: allTargets.map((t) => ({ id: t.id, label: t.label, detected: t.detected })),
    doctor: doctorReport,
  }
}
