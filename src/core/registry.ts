import fs from 'node:fs'
import path from 'node:path'
import { compileCheckStudy, discoverMsvcToolchain, readBuildProgramOutput } from './compile.js'
import { loadRuntimeConfig, type RuntimeConfig } from './config.js'
import { fetchSierraDoc } from './docs.js'
import { PITFALLS_GUIDE, TEMPLATES_GUIDE } from './guides.js'
import { buildHeaderIndex, computeHeaderSetHash, lookupAcsil, type HeaderIndex } from './headers.js'
import { lintStudySource } from './lint.js'
import { readFileSafe } from './paths.js'
import { inspectChartbook, inspectScidFile, scanScidDirectory } from './scid.js'
import { diffAcsilVersion, listSnapshots, saveSnapshotIfNew } from './snapshots.js'
import { buildStudyIndex, readSierraSource, searchSierraSource, type StudyIndex } from './studies.js'

export const PACKAGE_NAME = 'sierrachart-mcp'
export const PACKAGE_VERSION = '0.1.0'

export interface ToolJsonSchema {
  type: 'object'
  properties: Record<string, { type: 'string' | 'number' | 'boolean'; description: string; enum?: string[] }>
  required?: string[]
  additionalProperties: false
}

export interface ToolDefinition {
  name: string
  cliCommand: string
  description: string
  optInCapability?: 'allowWebDocs' | 'allowBuildDll'
  annotations: {
    readOnlyHint: boolean
    openWorldHint: boolean
  }
  inputSchema: ToolJsonSchema
}

export interface ResourceDefinition {
  uri: string
  name: string
  description: string
  mimeType: string
}

export interface PromptDefinition {
  name: string
  description: string
  arguments: Array<{ name: string; description: string; required: boolean }>
}

export const SERVER_INSTRUCTIONS = [
  'You are connected to sierrachart-mcp, which reads the user\'s exact local Sierra Chart ACS_Source headers, official studies, and local MSVC compiler.',
  'Always follow this workflow when writing or debugging Sierra Chart ACSIL C++ studies:',
  '1. Call lookup_acsil before guessing any sc.* method, struct field, enum, or macro (Sierra 2980+ uses double chart arrays, removed HMS_TIME, and changed s_TradeStatistics fields).',
  '2. Call search_sierra_source / read_sierra_source to check official Sierra Chart study idioms when using GDI, Market Profile/TPO, order entry, or cross-chart APIs.',
  '3. After writing or editing a study, call lint_study and compile_check_study (syntax mode) to verify zero MSVC errors and zero ACSIL pitfalls before finishing.',
].join('\n')

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'doctor',
    cliCommand: 'doctor',
    description:
      'Inspect the local Sierra Chart installation(s), App vs SC_DLL_VERSION, t_ChartArrayDataType, header index health, MSVC Build Tools availability, and enabled capabilities.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'lookup_acsil',
    cliCommand: 'lookup <query>',
    description:
      'Look up exact declarations, overloads, struct members, enums, typedefs, and macros from the user\'s local Sierra Chart ACS_Source headers.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Exact or partial symbol name (e.g. GetStudyProfileInformation, s_TradeStatistics, HMSToTime, s_UseTool).',
        },
        kind: {
          type: 'string',
          description: 'Optional symbol kind filter.',
          enum: ['any', 'method', 'fn_ptr', 'struct', 'field', 'enum', 'enum_value', 'typedef', 'macro', 'constant'],
        },
        header: {
          type: 'string',
          description: 'Optional header filename filter (e.g. sierrachart.h, scstructures.h, scdatetime.h).',
        },
        detail: {
          type: 'string',
          description: 'summary (up to 30 struct members) or full (up to 200 struct members).',
          enum: ['summary', 'full'],
        },
        limit: {
          type: 'number',
          description: 'Maximum number of matching symbols to return (1-50, default 12).',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_sierra_source',
    cliCommand: 'search <query>',
    description:
      'Search across the user\'s local Sierra Chart headers, 600+ official built-in Studies*.cpp, and example C++ files for real ACSIL idioms and API usage.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Text or regex pattern to search for (e.g. GetStudyProfileInformation, p_GDIFunction, MaintainTradeStatisticsAndTradesData).',
        },
        scope: {
          type: 'string',
          description: 'Search scope (default: all).',
          enum: ['all', 'headers', 'studies', 'examples'],
        },
        regex: {
          type: 'boolean',
          description: 'Treat query as a case-insensitive regular expression (default: false).',
        },
        limit: {
          type: 'number',
          description: 'Maximum code line hits to return (1-60, default 20).',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_sierra_source',
    cliCommand: 'read',
    description:
      'Read a bounded slice (<= 200 lines / ~5.6 KB) of a local Sierra Chart header, official study by scsf_ name, or user study file inside allowed roots.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          description: 'Filename inside ACS_Source (e.g. scstructures.h, GDIExample.cpp) or absolute path within allowed roots.',
        },
        studyName: {
          type: 'string',
          description: 'Optional official study function name (e.g. scsf_TradingProfitLossText) or GraphName to jump directly to its implementation.',
        },
        startLine: {
          type: 'number',
          description: '1-based start line number (default: 1, or study start line when studyName is given).',
        },
        endLine: {
          type: 'number',
          description: 'Optional 1-based end line number (capped at 200 lines per read).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lint_study',
    cliCommand: 'lint <file>',
    description:
      'Run 16 header-adaptive static checks against a Sierra Chart ACSIL C++ study file (bare std::max, removed HMS_TIME/FreeDLL, unqualified HMSToTime, legacy V2 trade stats, GDI teardown/DPI/ASCII, double array narrowing, /GR- RTTI, BHCS bug, persistent pointer leaks).',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: 'Path to the .cpp/.h study file (filename inside ACS_Source or absolute path inside allowed roots).',
        },
        startLine: {
          type: 'number',
          description: 'Optional 1-based start line to scope findings (useful for large multi-study files).',
        },
        endLine: {
          type: 'number',
          description: 'Optional 1-based end line to scope findings.',
        },
      },
      required: ['filePath'],
      additionalProperties: false,
    },
  },
  {
    name: 'compile_check_study',
    cliCommand: 'check <file>',
    description:
      'Compile-check a Sierra Chart ACSIL C++ study using local MSVC cl.exe (/std:c++17 /EHa /GR- /I ACS_Source) in safe syntax-only (/Zs, default) or temp object (/c) mode without touching locked Data\\*_64.dll files.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: 'Path to the .cpp study file (filename inside ACS_Source or absolute path inside allowed roots).',
        },
        mode: {
          type: 'string',
          description: 'syntax (/Zs, fastest, zero disk output, default) or object (/c to temp dir, full codegen check).',
          enum: ['syntax', 'object'],
        },
        warningLevel: {
          type: 'number',
          description: 'MSVC warning level: 3 (default) or 4.',
        },
        includeBuildLog: {
          type: 'boolean',
          description: 'Also parse and attach diagnostics from ACS_Source\\BuildProgramOutput.txt if present.',
        },
      },
      required: ['filePath'],
      additionalProperties: false,
    },
  },
  {
    name: 'inspect_scid',
    cliCommand: 'scid [path]',
    description:
      'Inspect a Sierra Chart .scid intraday data file in O(1) time (record count, first/last timestamp, OHLCV, bloat/staleness warnings) or scan the Sierra Data directory for large/stale .scid files.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: 'Optional .scid filename inside Sierra Data\\ or absolute path. Omit to scan the Data directory for largest and stale (>30d) .scid files.',
        },
        limit: {
          type: 'number',
          description: 'When scanning the Data directory, max largest files to return (1-40, default 15).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'inspect_chartbook',
    cliCommand: 'chartbook <file>',
    description:
      'Read-only heuristic inspection of a Sierra Chart .Cht chartbook (decompressed with 32 MB zip-bomb cap) listing detected custom DLLs, scsf_ functions, and symbol strings. Never modifies chartbooks.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: 'Chartbook filename inside Sierra Data\\ (e.g. MainChartbook.Cht) or absolute path inside allowed roots.',
        },
      },
      required: ['filePath'],
      additionalProperties: false,
    },
  },
  {
    name: 'diff_acsil_version',
    cliCommand: 'diff [snapshot]',
    description:
      'Compare the current local Sierra Chart header snapshot against a prior local snapshot captured before a Sierra update, showing added, removed, and changed ACSIL declarations.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        fromSnapshot: {
          type: 'string',
          description: 'Optional prior snapshot ID or Sierra version number (defaults to the most recent prior snapshot with a different header hash).',
        },
        limit: {
          type: 'number',
          description: 'Maximum symbols per category (added/removed/changed) to return (1-150, default 40).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'fetch_sierra_doc',
    cliCommand: 'doc <slug>',
    optInCapability: 'allowWebDocs',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description:
      'Opt-in: Fetch a specific documentation page from sierrachart.com/index.php?page=doc/<slug> (24h cached, 1 MB cap, no redirects). Enabled only via local config/env.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          description: 'Doc slug under /index.php?page=doc/ (e.g. ACSIL_Members_Functions.html, Whats_New.php).',
        },
      },
      required: ['slug'],
      additionalProperties: false,
    },
  },
  {
    name: 'build_dll',
    cliCommand: 'build-dll <file>',
    optInCapability: 'allowBuildDll',
    annotations: { readOnlyHint: false, openWorldHint: false },
    description:
      'Opt-in: Compile a study into a 64-bit DLL using local MSVC. Writes to a staging folder by default; writes to Sierra Data\\ only when allowDllWrite is also enabled.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: 'Path to the .cpp study file inside allowed roots.',
        },
        warningLevel: {
          type: 'number',
          description: 'MSVC warning level: 3 (default) or 4.',
        },
      },
      required: ['filePath'],
      additionalProperties: false,
    },
  },
]

export const RESOURCE_DEFINITIONS: ResourceDefinition[] = [
  {
    uri: 'sierra://pitfalls',
    name: 'Sierra Chart ACSIL 2980+ Pitfalls & Idioms',
    description: 'High-signal reference of real ACSIL compile/runtime traps (min/max macros, double arrays, V2 trade stats, GDI DPI/teardown, replay safety, TPO vs VAP).',
    mimeType: 'text/markdown',
  },
  {
    uri: 'sierra://templates',
    name: 'Sierra Chart ACSIL Starter Templates',
    description: 'Compile-verified starter templates for subgraph studies, teardown-safe GDI HUDs, and account-level guardrails.',
    mimeType: 'text/markdown',
  },
  {
    uri: 'sierra://env',
    name: 'Local Sierra Chart Environment Summary',
    description: 'Detected Sierra Chart version, SC_DLL_VERSION, t_ChartArrayDataType, header hash, and MSVC availability.',
    mimeType: 'application/json',
  },
]

export const PROMPT_DEFINITIONS: PromptDefinition[] = [
  {
    name: 'new-study',
    description: 'Guided workflow to design, verify signatures, write, lint, and MSVC compile-check a new Sierra Chart ACSIL C++ study.',
    arguments: [
      { name: 'goal', description: 'What the Sierra Chart study should compute, draw, or alert on.', required: true },
      { name: 'filePath', description: 'Optional target .cpp file path.', required: false },
    ],
  },
  {
    name: 'debug-compile-error',
    description: 'Diagnose and fix an ACSIL C++ compile error or Sierra Chart runtime bug using exact local headers and MSVC output.',
    arguments: [
      { name: 'filePath', description: 'Path to the failing .cpp file.', required: true },
      { name: 'symptom', description: 'Compiler error message or runtime issue.', required: false },
    ],
  },
  {
    name: 'review-study',
    description: 'Audit an existing Sierra Chart study for 2980+ double-array safety, Replay lookahead, GDI teardown/DPI bugs, and performance.',
    arguments: [
      { name: 'filePath', description: 'Path to the .cpp file to review.', required: true },
    ],
  },
]

export function getEnabledTools(config: RuntimeConfig): ToolDefinition[] {
  return TOOL_DEFINITIONS.filter((t) => {
    if (!t.optInCapability) return true
    return Boolean(config.capabilities[t.optInCapability])
  })
}

export class SierraWorkspace {
  config: RuntimeConfig
  private headerIndexCache: HeaderIndex | null = null
  private studyIndexCache: StudyIndex | null = null

  constructor(overrideSierraDir?: string | null) {
    this.config = loadRuntimeConfig(overrideSierraDir)
  }

  requireSierraInstall(): { rootDir: string; acsSourceDir: string; dataDir: string; appVersion: string | null } {
    if (!this.config.sierraDir) {
      throw new Error(
        'Sierra Chart installation not found. Set SIERRACHART_DIR or run `sierrachart-mcp init --sierra-dir "C:\\SierraChart"`.'
      )
    }
    const inst = this.config.allInstalls.find(
      (i) => i.rootDir.toLowerCase() === this.config.sierraDir!.toLowerCase()
    )
    return {
      rootDir: this.config.sierraDir,
      acsSourceDir: path.join(this.config.sierraDir, 'ACS_Source'),
      dataDir: path.join(this.config.sierraDir, 'Data'),
      appVersion: inst?.appVersion ?? null,
    }
  }

  getHeaderIndex(): HeaderIndex {
    const inst = this.requireSierraInstall()
    if (this.headerIndexCache) {
      const { hash } = computeHeaderSetHash(inst.acsSourceDir)
      if (this.headerIndexCache.headerHash === hash) return this.headerIndexCache
    }
    const idx = buildHeaderIndex(inst.acsSourceDir, inst.appVersion, this.config.cacheDir)
    this.headerIndexCache = idx
    try {
      saveSnapshotIfNew(idx, this.config.cacheDir)
    } catch {
      // non-fatal
    }
    return idx
  }

  getStudyIndex(): StudyIndex {
    const inst = this.requireSierraInstall()
    if (this.studyIndexCache) return this.studyIndexCache
    const idx = buildStudyIndex(inst.acsSourceDir, this.config.cacheDir)
    this.studyIndexCache = idx
    return idx
  }

  resolveStudyPath(rawPath: string): string {
    const inst = this.requireSierraInstall()
    if (path.isAbsolute(rawPath)) return rawPath
    const inAcs = path.join(inst.acsSourceDir, rawPath)
    if (fs.existsSync(inAcs)) return inAcs
    const fromCwd = path.resolve(rawPath)
    if (fs.existsSync(fromCwd)) return fromCwd
    return inAcs
  }

  resolveDataPath(rawPath: string): string {
    const inst = this.requireSierraInstall()
    if (path.isAbsolute(rawPath)) return rawPath
    const inData = path.join(inst.dataDir, rawPath)
    if (fs.existsSync(inData)) return inData
    const fromCwd = path.resolve(rawPath)
    if (fs.existsSync(fromCwd)) return fromCwd
    return inData
  }

  async readResource(uri: string): Promise<{ uri: string; mimeType: string; text: string }> {
    if (uri === 'sierra://pitfalls') {
      return { uri, mimeType: 'text/markdown', text: PITFALLS_GUIDE }
    }
    if (uri === 'sierra://templates') {
      return { uri, mimeType: 'text/markdown', text: TEMPLATES_GUIDE }
    }
    if (uri === 'sierra://env') {
      const doc = await this.executeTool('doctor', {})
      return { uri, mimeType: 'application/json', text: JSON.stringify(doc, null, 2) }
    }
    throw new Error(`Unknown resource URI: ${uri}`)
  }

  getPromptMessages(name: string, args: Record<string, string | undefined>): Array<{ role: 'user'; content: { type: 'text'; text: string } }> {
    if (name === 'new-study') {
      const goal = args['goal'] || '(specify study goal)'
      const target = args['filePath'] ? `Target file: ${args['filePath']}\n` : ''
      return [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Build a Sierra Chart ACSIL C++ study for: ${goal}\n${target}\n` +
              'Workflow:\n' +
              '1. Call `doctor` (or read `sierra://env`) and `sierra://pitfalls` to confirm local Sierra build and 2980+ double-array rules.\n' +
              '2. Call `lookup_acsil` for every `sc.*` API, struct, and enum you plan to use, and `search_sierra_source` for official Sierra examples.\n' +
              '3. Write clean, pure-ASCII C++17 code (use `(std::max)`/`(std::min)`, `SCDateTime::HMSToTime`, teardown-safe GDI/persistent pointers).\n' +
              '4. Run `lint_study` and `compile_check_study` (`mode: "syntax"`) and fix all findings until both pass cleanly.',
          },
        },
      ]
    }
    if (name === 'debug-compile-error') {
      const fp = args['filePath'] || '(specify filePath)'
      const symptom = args['symptom'] ? `Reported error/symptom: ${args['symptom']}\n` : ''
      return [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Debug the Sierra Chart ACSIL study at ${fp}.\n${symptom}\n` +
              'Workflow:\n' +
              '1. Run `lint_study` and `compile_check_study` (with `includeBuildLog: true`) on the file.\n' +
              '2. For every missing/mismatched symbol or field, call `lookup_acsil` against the user\'s local headers.\n' +
              '3. Propose minimal, exact fixes and re-run `lint_study` + `compile_check_study` to verify zero errors.',
          },
        },
      ]
    }
    if (name === 'review-study') {
      const fp = args['filePath'] || '(specify filePath)'
      return [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Review the Sierra Chart ACSIL study at ${fp}.\n` +
              'Workflow:\n' +
              '1. Run `lint_study` and `compile_check_study` (`warningLevel: 4`) on the file.\n' +
              '2. Read the study via `read_sierra_source` and verify every ACSIL call against `lookup_acsil`.\n' +
              '3. Check Chart Replay safety (`GetCurrentDateTime`, no future-bar lookahead), full-recalc safety, GDI teardown/DPI, and input-index backwards compatibility.',
          },
        },
      ]
    }
    throw new Error(`Unknown prompt: ${name}`)
  }

  async executeTool(name: string, rawArgs: Record<string, unknown>): Promise<unknown> {
    const args = rawArgs ?? {}

    switch (name) {
      case 'doctor': {
        // Security: doctor uses the trusted startup/config RuntimeConfig only (never untrusted MCP tool path args)
        const cfg = this.config
        const msvc = await discoverMsvcToolchain()
        let headerSummary: Record<string, unknown> | null = null
        let studyCount: number | null = null
        let snapshotsCount = 0

        if (cfg.sierraDir) {
          const hi = this.getHeaderIndex()
          snapshotsCount = listSnapshots(cfg.cacheDir).length
          const si = this.getStudyIndex()
          studyCount = si.studies.length
          headerSummary = {
            appVersion: hi.appVersion,
            scDllVersion: hi.scDllVersion,
            chartArrayDataType: hi.chartArrayDataType,
            headerHash: hi.headerHash.slice(0, 16),
            headerFilesIndexed: hi.headerFiles.length,
            uniqueSymbols: Object.keys(hi.symbols).length,
            structsIndexed: Object.keys(hi.structs).length,
            parserSelfCheck: hi.selfCheck,
          }
        }

        return {
          package: `${PACKAGE_NAME}@${PACKAGE_VERSION}`,
          platform: process.platform,
          nodeVersion: process.version,
          sierraDir: cfg.sierraDir,
          discoveredInstalls: cfg.allInstalls.map((i) => ({
            rootDir: i.rootDir,
            appVersion: i.appVersion,
          })),
          extraRoots: cfg.extraRoots,
          headers: headerSummary,
          officialStudiesIndexed: studyCount,
          localSnapshotsRecorded: snapshotsCount,
          msvc,
          capabilities: cfg.capabilities,
          configPath: cfg.configPath,
          enabledTools: getEnabledTools(cfg).map((t) => t.name),
        }
      }

      case 'lookup_acsil': {
        const query = String(args['query'] ?? '').trim()
        if (!query) throw new Error('lookup_acsil requires a non-empty "query".')
        const idx = this.getHeaderIndex()
        const res = lookupAcsil(idx, query, {
          kind: typeof args['kind'] === 'string' ? args['kind'] : undefined,
          header: typeof args['header'] === 'string' ? args['header'] : undefined,
          detail: args['detail'] === 'full' ? 'full' : 'summary',
          limit: typeof args['limit'] === 'number' ? args['limit'] : undefined,
        })
        return {
          appVersion: idx.appVersion,
          scDllVersion: idx.scDllVersion,
          chartArrayDataType: idx.chartArrayDataType,
          ...res,
        }
      }

      case 'search_sierra_source': {
        const query = String(args['query'] ?? '').trim()
        if (!query) throw new Error('search_sierra_source requires a non-empty "query".')
        const inst = this.requireSierraInstall()
        const si = this.getStudyIndex()
        const scope =
          args['scope'] === 'headers' || args['scope'] === 'studies' || args['scope'] === 'examples'
            ? args['scope']
            : 'all'
        return searchSierraSource(inst.acsSourceDir, si, query, {
          scope,
          regex: Boolean(args['regex']),
          limit: typeof args['limit'] === 'number' ? args['limit'] : undefined,
        })
      }

      case 'read_sierra_source': {
        const inst = this.requireSierraInstall()
        const si = this.getStudyIndex()
        return readSierraSource(inst.acsSourceDir, this.config.extraRoots, si, {
          file: typeof args['file'] === 'string' ? args['file'] : undefined,
          studyName: typeof args['studyName'] === 'string' ? args['studyName'] : undefined,
          startLine: typeof args['startLine'] === 'number' ? args['startLine'] : undefined,
          endLine: typeof args['endLine'] === 'number' ? args['endLine'] : undefined,
        })
      }

      case 'lint_study': {
        const rawPath = String(args['filePath'] ?? '').trim()
        if (!rawPath) throw new Error('lint_study requires "filePath".')
        const inst = this.requireSierraInstall()
        const idx = this.getHeaderIndex()
        const candidate = this.resolveStudyPath(rawPath)
        const { resolvedPath, text } = readFileSafe(candidate, {
          allowedRoots: [inst.acsSourceDir, ...this.config.extraRoots],
          allowedExtensions: ['.cpp', '.cc', '.cxx', '.h', '.hpp'],
          maxBytes: 12 * 1024 * 1024,
        })
        return lintStudySource(path.basename(resolvedPath), text, idx, {
          startLine: typeof args['startLine'] === 'number' ? args['startLine'] : undefined,
          endLine: typeof args['endLine'] === 'number' ? args['endLine'] : undefined,
        })
      }

      case 'compile_check_study': {
        const rawPath = String(args['filePath'] ?? '').trim()
        if (!rawPath) throw new Error('compile_check_study requires "filePath".')
        const inst = this.requireSierraInstall()
        const mode = args['mode'] === 'object' ? 'object' : 'syntax'
        const warningLevel = args['warningLevel'] === 4 ? 4 : 3
        const res = await compileCheckStudy({
          filePath: this.resolveStudyPath(rawPath),
          acsSourceDir: inst.acsSourceDir,
          dataDir: inst.dataDir,
          extraRoots: this.config.extraRoots,
          cacheDir: this.config.cacheDir,
          mode,
          warningLevel,
        })
        if (args['includeBuildLog']) {
          const buildLog = readBuildProgramOutput(inst.acsSourceDir)
          if (buildLog.exists) {
            return { ...res, buildProgramOutput: buildLog }
          }
        }
        return res
      }

      case 'inspect_scid': {
        const inst = this.requireSierraInstall()
        const rawPath = typeof args['filePath'] === 'string' ? args['filePath'].trim() : ''
        if (!rawPath) {
          const limit = typeof args['limit'] === 'number' ? args['limit'] : 15
          return scanScidDirectory(inst.dataDir, limit)
        }
        return inspectScidFile(this.resolveDataPath(rawPath), [inst.dataDir, ...this.config.extraRoots])
      }

      case 'inspect_chartbook': {
        const rawPath = String(args['filePath'] ?? '').trim()
        if (!rawPath) throw new Error('inspect_chartbook requires "filePath".')
        const inst = this.requireSierraInstall()
        return inspectChartbook(this.resolveDataPath(rawPath), [inst.dataDir, ...this.config.extraRoots])
      }

      case 'diff_acsil_version': {
        const idx = this.getHeaderIndex()
        return diffAcsilVersion(idx, this.config.cacheDir, {
          fromSnapshot: typeof args['fromSnapshot'] === 'string' ? args['fromSnapshot'] : undefined,
          limit: typeof args['limit'] === 'number' ? args['limit'] : undefined,
        })
      }

      case 'fetch_sierra_doc': {
        const slug = String(args['slug'] ?? '').trim()
        if (!slug) throw new Error('fetch_sierra_doc requires "slug".')
        return fetchSierraDoc(slug, this.config.cacheDir, this.config.capabilities.allowWebDocs)
      }

      case 'build_dll': {
        if (!this.config.capabilities.allowBuildDll) {
          throw new Error(
            'build_dll is disabled by default. Enable "allowBuildDll": true in config.json or set SIERRACHART_MCP_ALLOW_BUILD_DLL=1.'
          )
        }
        const rawPath = String(args['filePath'] ?? '').trim()
        if (!rawPath) throw new Error('build_dll requires "filePath".')
        const inst = this.requireSierraInstall()
        const warningLevel = args['warningLevel'] === 4 ? 4 : 3
        return compileCheckStudy({
          filePath: this.resolveStudyPath(rawPath),
          acsSourceDir: inst.acsSourceDir,
          dataDir: inst.dataDir,
          extraRoots: this.config.extraRoots,
          cacheDir: this.config.cacheDir,
          mode: 'dll',
          allowDllWrite: this.config.capabilities.allowDllWrite,
          warningLevel,
        })
      }

      default:
        throw new Error(`Unknown tool: ${name}`)
    }
  }
}

/**
 * Bound JSON tool output to ~8 KB while ALWAYS emitting valid JSON.
 */
export function serializeBoundedResult(data: unknown, maxChars = 8200): string {
  const full = JSON.stringify(data, null, 2)
  if (full.length <= maxChars) return full
  const compact = JSON.stringify(data)
  if (compact.length <= maxChars) return compact
  return JSON.stringify({
    truncated: true,
    maxChars,
    hint: 'Output exceeded context cap; narrow your query, lower limit, or paginate with startLine/endLine.',
    preview: compact.slice(0, Math.max(512, maxChars - 260)),
  })
}
