import { buildWebContextBundle } from './cli/bundle.js'
import { exportRulesToDirectory } from './cli/export-rules.js'
import { runInit } from './cli/init.js'
import { PACKAGE_NAME, PACKAGE_VERSION, SierraWorkspace } from './core/registry.js'
import { checkForUpdates } from './core/update-check.js'
import { runStdioServer } from './mcp/server.js'

const BOOLEAN_FLAGS = new Set([
  'dry-run',
  'json',
  'regex',
  'w4',
  'build-log',
  'no-lint',
  'only-orders',
  'help',
  'version',
  'force',
  'yes',
])

function printHelp(): void {
  const lines = [
    `${PACKAGE_NAME} v${PACKAGE_VERSION} - Local Sierra Chart ACSIL MCP Server & CLI`,
    '',
    'Usage:',
    '  sierrachart-mcp serve [--sierra-dir <path>]           Start MCP stdio server (also default when stdin is piped)',
    '  sierrachart-mcp init [--sierra-dir <path>] [--client <id|all>] [--yes] [--dry-run] [--json]',
    '  sierrachart-mcp doctor [--sierra-dir <path>] [--json]',
    '  sierrachart-mcp lookup [query] [--queries "A,B,C"] [--kind <k>] [--header <h>] [--detail summary|full] [--limit N] [--json]',
    '  sierrachart-mcp search <query> [--scope all|headers|studies|examples] [--regex] [--limit N] [--json]',
    '  sierrachart-mcp read [--file <f>] [--study <name>] [--start N] [--end N] [--json]',
    '  sierrachart-mcp lint <file> [--start N] [--end N] [--json]',
    '  sierrachart-mcp check [file] [--files "a.cpp,b.cpp"] [--mode syntax|object] [--w4] [--no-lint] [--build-log] [--json]',
    '  sierrachart-mcp scid [file] [--start <iso>] [--end <iso>] [--tail N] [--agg N] [--limit N] [--json]',
    '  sierrachart-mcp chartbook <file> [--json]',
    '  sierrachart-mcp logs --source trade-activity|crash [--file <f>] [--date YYYY-MM-DD] [--account <alias>] [--symbol <sym>] [--order-id <id>] [--only-orders] [--limit N] [--json]',
    '  sierrachart-mcp diff [snapshot] [--limit N] [--json]',
    '  sierrachart-mcp doc <slug> [--json]                   (requires allowWebDocs capability)',
    '  sierrachart-mcp build-dll <file> [--w4] [--json]      (requires allowBuildDll capability)',
    '  sierrachart-mcp bundle <file> [--out <path>]          Generate paste-ready SIERRA_CONTEXT.md for web chats',
    '  sierrachart-mcp export-rules [dir] [--force]          Export SKILL.md, AGENTS.md, CLAUDE.md, .cursor/rules/sierrachart.mdc',
    '',
  ]
  process.stderr.write(lines.join('\n') + '\n')
}

export interface ParsedArgs {
  positional: string[]
  flags: Record<string, string | boolean>
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = []
  const flags: Record<string, string | boolean> = {}
  for (let i = 0; i < argv.length; ++i) {
    const tok = argv[i]!
    if (tok === '--') {
      positional.push(...argv.slice(i + 1))
      break
    }
    if (tok.startsWith('--')) {
      const body = tok.slice(2)
      const eq = body.indexOf('=')
      if (eq > 0) {
        const key = body.slice(0, eq)
        const val = body.slice(eq + 1)
        flags[key] = BOOLEAN_FLAGS.has(key) ? val !== 'false' && val !== '0' : val
        continue
      }
      if (BOOLEAN_FLAGS.has(body)) {
        flags[body] = true
        continue
      }
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        flags[body] = next
        i += 1
      } else {
        flags[body] = true
      }
    } else if (tok === '-h') {
      flags['help'] = true
    } else if (tok === '-v') {
      flags['version'] = true
    } else if (tok === '-y') {
      flags['yes'] = true
    } else {
      positional.push(tok)
    }
  }
  return { positional, flags }
}

function flagStr(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key]
  return typeof v === 'string' ? v : undefined
}

function flagNum(flags: Record<string, string | boolean>, key: string): number | undefined {
  const v = flags[key]
  if (typeof v !== 'string') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2)
  const { positional, flags } = parseArgs(rawArgs)
  const cmd = positional[0]

  if (flags['version']) {
    process.stdout.write(`${PACKAGE_VERSION}\n`)
    return
  }

  if (flags['help']) {
    printHelp()
    return
  }

  const sierraDirOverride = flagStr(flags, 'sierra-dir')

  if (cmd === 'serve' || (!cmd && !process.stdin.isTTY)) {
    await runStdioServer(sierraDirOverride)
    return
  }

  if (!cmd) {
    printHelp()
    return
  }

  const ws = new SierraWorkspace(sierraDirOverride)

  // Non-blocking update check on interactive human CLI commands only (never in MCP serve or --json)
  if (!flags['json'] && !ws.config.noUpdateCheck) {
    void checkForUpdates(PACKAGE_VERSION, ws.config.cacheDir, ws.config.noUpdateCheck).then((u) => {
      if (u.updateAvailable && u.latestVersion) {
        process.stderr.write(
          `\nUpdate available: ${PACKAGE_NAME} ${u.currentVersion} -> ${u.latestVersion} (run: npm i -g ${PACKAGE_NAME})\n`
        )
      }
    })
  }

  const emit = (data: unknown) => {
    process.stdout.write(JSON.stringify(data, null, 2) + '\n')
  }

  try {
    switch (cmd) {
      case 'init': {
        const clientFlag = flagStr(flags, 'client')
        const res = await runInit({
          sierraDir: sierraDirOverride,
          clients: clientFlag ? clientFlag.split(',').map((s) => s.trim()) : undefined,
          dryRun: Boolean(flags['dry-run']),
          yes: Boolean(flags['yes']),
          json: Boolean(flags['json']),
        })
        emit(res)
        return
      }

      case 'doctor': {
        emit(await ws.executeTool('doctor', {}))
        return
      }

      case 'lookup': {
        const query = positional.slice(1).join(' ').trim()
        emit(
          await ws.executeTool('lookup_acsil', {
            query: query || undefined,
            queries: flagStr(flags, 'queries'),
            kind: flagStr(flags, 'kind'),
            header: flagStr(flags, 'header'),
            detail: flagStr(flags, 'detail'),
            limit: flagNum(flags, 'limit'),
          })
        )
        return
      }

      case 'search': {
        const query = positional.slice(1).join(' ').trim()
        emit(
          await ws.executeTool('search_sierra_source', {
            query,
            scope: flagStr(flags, 'scope'),
            regex: Boolean(flags['regex']),
            limit: flagNum(flags, 'limit'),
          })
        )
        return
      }

      case 'read': {
        emit(
          await ws.executeTool('read_sierra_source', {
            file: flagStr(flags, 'file') ?? positional[1],
            studyName: flagStr(flags, 'study'),
            startLine: flagNum(flags, 'start'),
            endLine: flagNum(flags, 'end'),
          })
        )
        return
      }

      case 'lint': {
        const filePath = positional[1] ?? flagStr(flags, 'file') ?? ''
        const res = await ws.executeTool('lint_study', {
          filePath,
          startLine: flagNum(flags, 'start'),
          endLine: flagNum(flags, 'end'),
        })
        emit(res)
        return
      }

      case 'check': {
        const filePath = positional[1] ?? flagStr(flags, 'file') ?? ''
        const filePaths = flagStr(flags, 'files')
        const res = (await ws.executeTool('compile_check_study', {
          filePath: filePath || undefined,
          filePaths,
          mode: flagStr(flags, 'mode') === 'object' ? 'object' : 'syntax',
          warningLevel: flags['w4'] ? 4 : 3,
          includeLint: !flags['no-lint'],
          includeBuildLog: Boolean(flags['build-log']),
        })) as { ok: boolean }
        emit(res)
        if (!res.ok) process.exitCode = 1
        return
      }

      case 'scid': {
        const filePath = positional[1] ?? flagStr(flags, 'file')
        emit(
          await ws.executeTool('inspect_scid', {
            filePath,
            startTime: flagStr(flags, 'start'),
            endTime: flagStr(flags, 'end'),
            tailBars: flagNum(flags, 'tail'),
            aggregateMinutes: flagNum(flags, 'agg'),
            limit: flagNum(flags, 'limit'),
          })
        )
        return
      }

      case 'chartbook': {
        const filePath = positional[1] ?? flagStr(flags, 'file') ?? ''
        emit(await ws.executeTool('inspect_chartbook', { filePath }))
        return
      }

      case 'logs': {
        emit(
          await ws.executeTool('inspect_logs', {
            source: flagStr(flags, 'source') ?? positional[1] ?? 'trade-activity',
            filePath: flagStr(flags, 'file'),
            date: flagStr(flags, 'date'),
            accountAlias: flagStr(flags, 'account'),
            symbol: flagStr(flags, 'symbol'),
            orderId: flagStr(flags, 'order-id'),
            onlyOrders: Boolean(flags['only-orders']),
            limit: flagNum(flags, 'limit'),
          })
        )
        return
      }

      case 'diff': {
        const fromSnapshot = positional[1] ?? flagStr(flags, 'from')
        emit(
          await ws.executeTool('diff_acsil_version', {
            fromSnapshot,
            limit: flagNum(flags, 'limit'),
          })
        )
        return
      }

      case 'doc': {
        const slug = positional[1] ?? ''
        emit(await ws.executeTool('fetch_sierra_doc', { slug }))
        return
      }

      case 'build-dll': {
        const filePath = positional[1] ?? ''
        const res = (await ws.executeTool('build_dll', {
          filePath,
          warningLevel: flags['w4'] ? 4 : 3,
        })) as { ok: boolean }
        emit(res)
        if (!res.ok) process.exitCode = 1
        return
      }

      case 'bundle': {
        const filePath = positional[1] ?? ''
        if (!filePath) throw new Error('bundle requires a study file path.')
        const inst = ws.requireSierraInstall()
        const idx = ws.getHeaderIndex()
        const out = flagStr(flags, 'out')
        const res = buildWebContextBundle({
          filePath,
          acsSourceDir: inst.acsSourceDir,
          extraRoots: ws.config.extraRoots,
          index: idx,
          outPath: out,
        })
        if (flags['json']) {
          emit({ outPath: res.outPath, symbolsMatched: res.symbolsMatched, lintFindings: res.lintFindings })
        } else if (out) {
          process.stderr.write(
            `Wrote ${res.outPath} (${res.symbolsMatched} local symbols, ${res.lintFindings} lint findings)\n`
          )
        } else {
          process.stdout.write(res.markdown)
        }
        return
      }

      case 'export-rules': {
        const dir = positional[1] ?? '.'
        const results = exportRulesToDirectory(dir, { force: Boolean(flags['force']) })
        if (flags['json']) {
          emit({ results })
        } else {
          process.stdout.write(
            `Exported agent rule files:\n${results.map((r) => `- [${r.action}] ${r.path}`).join('\n')}\n`
          )
        }
        return
      }

      default:
        process.stderr.write(`Unknown command: ${cmd}\n\n`)
        printHelp()
        process.exitCode = 1
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (flags['json']) {
      process.stdout.write(JSON.stringify({ ok: false, error: msg }, null, 2) + '\n')
    } else {
      process.stderr.write(`Error: ${msg}\n`)
    }
    process.exitCode = 1
  }
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})
