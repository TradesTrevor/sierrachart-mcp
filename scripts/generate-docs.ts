import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderAgentsMd, renderCursorMdc, renderSkillMd } from '../src/cli/export-rules.js'
import { PACKAGE_VERSION, PROMPT_DEFINITIONS, RESOURCE_DEFINITIONS, TOOL_DEFINITIONS } from '../src/core/registry.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const checkMode = process.argv.includes('--check')

// Enforce single-source version & MCP Registry schema parity across package.json, registry.ts, and server.json
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
  version: string
  mcpName?: string
}
const srv = JSON.parse(fs.readFileSync(path.join(ROOT, 'server.json'), 'utf8')) as {
  name: string
  version: string
  description: string
  packages?: Array<{ version?: string }>
}
if (pkg.version !== PACKAGE_VERSION || srv.version !== pkg.version || srv.packages?.[0]?.version !== pkg.version) {
  console.error(
    `VERSION DRIFT: package.json=${pkg.version}, registry.ts=${PACKAGE_VERSION}, server.json=${srv.version}, server.json.packages[0]=${srv.packages?.[0]?.version}`
  )
  process.exit(1)
}
if (pkg.mcpName !== srv.name) {
  console.error(`MCP REGISTRY DRIFT: package.json mcpName=${pkg.mcpName} does not match server.json name=${srv.name}`)
  process.exit(1)
}
if (srv.description.length > 100) {
  console.error(`MCP SCHEMA ERROR: server.json description exceeds 100 chars (${srv.description.length})`)
  process.exit(1)
}

function renderReadmeToolTable(): string {
  const rows = TOOL_DEFINITIONS.map((t) => {
    const scope = t.optInCapability ? `Opt-in (\`${t.optInCapability}\`)` : 'Core (always on)'
    return `| \`${t.name}\` | \`sierrachart-mcp ${t.cliCommand}\` | ${scope} | ${t.description} |`
  })
  const resRows = RESOURCE_DEFINITIONS.map((r) => `| \`${r.uri}\` | ${r.description} |`)
  const promptRows = PROMPT_DEFINITIONS.map((p) => `| \`${p.name}\` | ${p.description} |`)

  return [
    '| MCP Tool | CLI Equivalent | Mode | What It Does |',
    '|---|---|---|---|',
    ...rows,
    '',
    '### Resources',
    '',
    '| URI | Description |',
    '|---|---|',
    ...resRows,
    '',
    '### Prompts',
    '',
    '| Prompt | Description |',
    '|---|---|',
    ...promptRows,
  ].join('\n')
}

function renderLlmsTxt(): string {
  const toolLines = TOOL_DEFINITIONS.map((t) => {
    const mode = t.optInCapability ? ` [opt-in: ${t.optInCapability}]` : ''
    return `- \`${t.name}\` (\`sierrachart-mcp ${t.cliCommand}\`)${mode}: ${t.description}`
  })
  const resLines = RESOURCE_DEFINITIONS.map((r) => `- \`${r.uri}\`: ${r.description}`)
  const promptLines = PROMPT_DEFINITIONS.map((p) => `- \`${p.name}\`: ${p.description}`)

  return `# sierrachart-mcp

> Local, version-exact MCP server, CLI, 23-rule header-adaptive & runtime-hazard static linter, 3-layer sandboxed MSVC compile checker, and Sierra binary log/SCID/chartbook inspector for Sierra Chart ACSIL C++ development. Zero telemetry, MIT-licensed, works across all AI coding agents.

## Quick Install & Setup

\`\`\`bash
npm install -g sierrachart-mcp
sierrachart-mcp init            # Preview detected Sierra Chart installs, MSVC, and AI clients
sierrachart-mcp init --yes      # Configure all detected MCP clients (or --client cursor,claude-code)
sierrachart-mcp export-rules .  # Non-destructively add agent rules to a study repo
\`\`\`

## Recommended Agent Workflow for Sierra Chart C++

1. Call \`doctor\` (or read \`sierra://env\`) to confirm the user's exact local Sierra Chart App Version, \`SC_DLL_VERSION\`, and \`t_ChartArrayDataType\` (\`double\` on 2980+).
2. Batch-verify ACSIL signatures and struct fields in one round-trip via \`lookup_acsil(queries: "SymA,SymB,...")\` before writing any \`sc.*\` call, struct field, enum, or macro.
3. Call \`search_sierra_source\` / \`read_sierra_source\` to check official \`Studies*.cpp\` and example idioms for GDI, Market Profile/TPO, trade statistics, or order entry.
4. After writing or editing a study, run \`compile_check_study\` (\`mode: "syntax"\` - runs 23-rule \`lint_study\` + local MSVC \`/Zs\` with header-backed fix hints in a single call on Windows; call \`lint_study\` directly on Linux/macOS) until it returns 0 errors.

## MCP Tools & CLI Commands

${toolLines.join('\n')}

## MCP Resources

${resLines.join('\n')}

## MCP Prompts

${promptLines.join('\n')}

## Non-MCP & Web Chat Usage

- Run any command with \`--json\` for identical structured output in terminal agents or scripts.
- Run \`sierrachart-mcp bundle <study.cpp> --out SIERRA_CONTEXT.md\` to generate a paste-ready context file (study + lint findings + exact local header declarations) for ChatGPT, Claude.ai, or Gemini web chats.

## Key Documentation Files

- [README.md](https://github.com/TradesTrevor/sierrachart-mcp/blob/main/README.md): Overview, benefits, A/B benchmark summary, quick start, and client configs
- [SECURITY.md](https://github.com/TradesTrevor/sierrachart-mcp/blob/main/SECURITY.md): Threat model, 3-layer compiler sandbox, least-privilege opt-ins, and private vulnerability reporting
- [skills/acsil-dev/SKILL.md](https://github.com/TradesTrevor/sierrachart-mcp/blob/main/skills/acsil-dev/SKILL.md): Portable Agent Skill for Sierra Chart ACSIL C++ development
- [templates/AGENTS.md](https://github.com/TradesTrevor/sierrachart-mcp/blob/main/templates/AGENTS.md): Drop-in study repo instructions for Codex, Claude Code, and terminal agents
- [templates/sierrachart.mdc](https://github.com/TradesTrevor/sierrachart-mcp/blob/main/templates/sierrachart.mdc): Cursor rule file for \`.cpp\` / \`.h\` study repos
- [benchmarks/results/2026-12-15-v2.md](https://github.com/TradesTrevor/sierrachart-mcp/blob/main/benchmarks/results/2026-12-15-v2.md): 45-study (15 tasks x 3 arms) reproducible benchmark report with Fisher exact p-values and grader methodology
- [benchmarks/results/2026-12-15-v02.md](https://github.com/TradesTrevor/sierrachart-mcp/blob/main/benchmarks/results/2026-12-15-v02.md): v0.2.0 reproducible benchmark report (runtime-hazard recall/precision + live speed & binary tool timings)
- [CONTRIBUTING.md](https://github.com/TradesTrevor/sierrachart-mcp/blob/main/CONTRIBUTING.md): Local dev checks and strict legal hygiene rules
- [CHANGELOG.md](https://github.com/TradesTrevor/sierrachart-mcp/blob/main/CHANGELOG.md): Release history
`
}

const targets: Array<{ rel: string; content: string }> = [
  { rel: 'llms.txt', content: renderLlmsTxt() },
  { rel: path.join('skills', 'acsil-dev', 'SKILL.md'), content: renderSkillMd() },
  { rel: path.join('.claude', 'skills', 'acsil-dev', 'SKILL.md'), content: renderSkillMd() },
  { rel: path.join('templates', 'AGENTS.md'), content: renderAgentsMd() },
  { rel: path.join('templates', 'CLAUDE.md'), content: renderAgentsMd() },
  { rel: path.join('templates', 'sierrachart.mdc'), content: renderCursorMdc() },
]

let driftCount = 0

for (const t of targets) {
  const full = path.join(ROOT, t.rel)
  if (checkMode) {
    const cur = fs.existsSync(full) ? fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n') : ''
    if (cur !== t.content) {
      console.error(`DRIFT: ${t.rel} is out of date. Run: npm run generate-docs`)
      driftCount += 1
    }
  } else {
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, t.content, 'utf8')
  }
}

// Sync README.md tool table between markers if README.md exists
const readmePath = path.join(ROOT, 'README.md')
const START_MARKER = '<!-- GENERATED:TOOLS:START -->'
const END_MARKER = '<!-- GENERATED:TOOLS:END -->'
if (fs.existsSync(readmePath)) {
  const raw = fs.readFileSync(readmePath, 'utf8').replace(/\r\n/g, '\n')
  const startIdx = raw.indexOf(START_MARKER)
  const endIdx = raw.indexOf(END_MARKER)
  if (startIdx >= 0 && endIdx > startIdx) {
    const generated = `${START_MARKER}\n${renderReadmeToolTable()}\n${END_MARKER}`
    const updated = raw.slice(0, startIdx) + generated + raw.slice(endIdx + END_MARKER.length)
    if (checkMode) {
      if (updated !== raw) {
        console.error('DRIFT: README.md generated tool table is out of date. Run: npm run generate-docs')
        driftCount += 1
      }
    } else if (updated !== raw) {
      fs.writeFileSync(readmePath, updated, 'utf8')
    }
  }
}

if (checkMode) {
  if (driftCount > 0) process.exit(1)
  console.log('check-docs: PASS (all generated docs, llms.txt, skills, and templates match registry.ts)')
} else {
  console.log('generate-docs: updated llms.txt, skills, templates, and README.md')
}
