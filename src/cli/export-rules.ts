import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomic } from '../core/paths.js'
import { TOOL_DEFINITIONS } from '../core/registry.js'

const MARKER_START = '<!-- sierrachart-mcp:start -->'
const MARKER_END = '<!-- sierrachart-mcp:end -->'

export function renderToolBulletList(): string {
  return TOOL_DEFINITIONS.filter((t) => !t.optInCapability)
    .map((t) => `- \`${t.name}\` (\`sierrachart-mcp ${t.cliCommand}\`): ${t.description}`)
    .join('\n')
}

export function renderSkillMd(): string {
  return `---
name: acsil-dev
description: Build, review, and debug Sierra Chart ACSIL C++ studies using the user's exact local Sierra Chart headers, 600+ official studies, header-adaptive linter, and local MSVC compile checker via sierrachart-mcp.
---

# Sierra Chart ACSIL Development (\`sierrachart-mcp\`)

Use this skill whenever writing, editing, reviewing, or debugging Sierra Chart ACSIL C++ studies (\`scsf_*\`, \`sierrachart.h\`, \`.scid\`, \`.Cht\`).

## Mandatory Workflow

1. **Check the user's exact local build first:** Call \`doctor\` (or read \`sierra://env\`) to confirm Sierra Chart App Version, \`SC_DLL_VERSION\`, and \`t_ChartArrayDataType\` (\`double\` on 2980+).
2. **Batch-verify ACSIL signatures and struct fields:** Before calling any \`sc.*\` method, struct, enum, or macro, batch-check them in one call via \`lookup_acsil(queries: "SymA,SymB,...")\`.
3. **Follow official Sierra idioms:** Call \`search_sierra_source\` and \`read_sierra_source\` to inspect how Sierra's own \`Studies*.cpp\` and example files implement GDI, Market Profile/TPO, order entry, or cross-chart APIs.
4. **Always lint and compile-check in one pass before finishing:** On Windows, run \`compile_check_study\` (\`mode: "syntax"\` - runs 23-rule \`lint_study\` + local MSVC \`/Zs\` with header-backed fix hints in a single call) and resolve every error and warning. On Linux/macOS (or for lint-only passes), call \`lint_study\` directly.

## High-Value ACSIL 2980+ Rules

- Wrap \`(std::max)(a, b)\` and \`(std::min)(a, b)\` in parentheses (\`scstructures.h\` pulls in \`<windows.h>\` min/max macros).
- Use \`SCDateTime::HMSToTime(h, m, s)\` instead of the removed \`HMS_TIME\` macro.
- Use \`double\` / \`t_ChartArrayDataType\` for prices and \`sc.PriceValueToTicks(p)\` for integer tick keys.
- When calling \`GetTradeStatisticsForSymbolV2\`, set \`sc.MaintainTradeStatisticsAndTradesData = 1;\` in \`sc.SetDefaults\` and use \`n_ACSIL::s_TradeStatistics\` fields (\`TotalFlatToFlatTrades\`, \`WinningTrades\`, \`LosingTrades\`).
- Always clear \`sc.p_GDIFunction = nullptr;\` and \`delete\` any \`SetPersistentPointer\` heap state on \`sc.LastCallToFunction\` / \`sc.HideStudy\`.
- Use pure ASCII inside \`s_UseTool::Text\` and GDI \`DrawTextAt\` strings.
- Never use \`dynamic_cast\` or \`typeid\` (Sierra compiles with \`/GR-\`).

## Core Tools

${renderToolBulletList()}
`
}

export function renderAgentsMd(): string {
  return `# Sierra Chart ACSIL Agent Instructions

This workspace uses **\`sierrachart-mcp\`** (MCP server + CLI) to inspect the local Sierra Chart \`ACS_Source\` headers, official studies, and local MSVC compiler.

## Rules for Sierra Chart C++ Work

1. **Batch-verify every ACSIL symbol locally:** Call \`lookup_acsil(queries: "SymA,SymB,...")\` (or \`sierrachart-mcp lookup --queries SymA,SymB --json\`) before using any \`sc.*\` API, struct member, enum, or macro. Do not rely on memory for Sierra 2980+ APIs.
2. **Inspect official examples:** Use \`search_sierra_source\` and \`read_sierra_source\` to match Sierra Chart's exact patterns.
3. **Combined lint + MSVC check before handing back:** On Windows, run \`compile_check_study\` (or \`sierrachart-mcp check <file>\` - runs 23-rule lint + MSVC \`/Zs\` in one call) and confirm zero errors. On Linux/macOS, run \`lint_study\` (\`sierrachart-mcp lint <file>\`).
4. **Never touch locked DLLs or edit \`.Cht\` files:** Compile checks default to syntax-only (\`/Zs\`). Chartbook inspection is strictly read-only.

## Available Core Tools

${renderToolBulletList()}
`
}

export function renderCursorMdc(): string {
  return `---
description: Sierra Chart ACSIL C++ development rules using sierrachart-mcp
globs: "**/*.cpp, **/*.h"
alwaysApply: false
---

# Sierra Chart ACSIL C++ Rules

When editing Sierra Chart ACSIL C++ files (\`#include "sierrachart.h"\` or \`SCSFExport scsf_*\`):

1. Batch-check symbols via \`lookup_acsil(queries: "SymA,SymB,...")\` before writing any \`sc.*\` call, struct field, enum, or macro so declarations match the user's exact local Sierra Chart build.
2. Call \`search_sierra_source\` / \`read_sierra_source\` when implementing GDI HUDs, Market Profile / TPO readers, trade statistics, or cross-chart studies.
3. Avoid known 2980+ traps: wrap \`(std::max)\`/\`(std::min)\`, use \`SCDateTime::HMSToTime\`, keep prices in \`double\`, set \`MaintainTradeStatisticsAndTradesData = 1\` for V2 trade stats, clear \`p_GDIFunction\` on \`LastCallToFunction || HideStudy\`, and stick to pure ASCII on-chart text.
4. Before finishing, run \`compile_check_study\` (runs 23-rule lint + local MSVC \`/Zs\` in one call on Windows; use \`lint_study\` on Linux/macOS) and fix all errors.
`
}

export interface ExportRuleResult {
  path: string
  action: 'created' | 'updated-section' | 'overwritten' | 'skipped'
}

function upsertMarkedMarkdown(filePath: string, body: string, force: boolean): ExportRuleResult['action'] {
  const marked = `${MARKER_START}\n${body.trimEnd()}\n${MARKER_END}\n`
  if (!fs.existsSync(filePath)) {
    writeFileAtomic(filePath, marked)
    return 'created'
  }
  if (force) {
    writeFileAtomic(filePath, marked)
    return 'overwritten'
  }
  const existing = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n')
  const sIdx = existing.indexOf(MARKER_START)
  const eIdx = existing.indexOf(MARKER_END)
  if (sIdx >= 0 && eIdx > sIdx) {
    const next = existing.slice(0, sIdx) + marked.trimEnd() + existing.slice(eIdx + MARKER_END.length)
    writeFileAtomic(filePath, next)
    return 'updated-section'
  }
  const next = existing.trimEnd() + '\n\n' + marked
  writeFileAtomic(filePath, next)
  return 'updated-section'
}

export function exportRulesToDirectory(targetDir: string, options?: { force?: boolean }): ExportRuleResult[] {
  const root = path.resolve(targetDir)
  const force = Boolean(options?.force)
  const results: ExportRuleResult[] = []

  // Non-destructive marked-section updates for user-owned AGENTS.md / CLAUDE.md
  for (const rel of ['AGENTS.md', 'CLAUDE.md']) {
    const full = path.join(root, rel)
    const action = upsertMarkedMarkdown(full, renderAgentsMd(), force)
    results.push({ path: full, action })
  }

  // Dedicated tool-scoped files (safe to create or skip if already customized unless --force)
  const dedicated: Array<{ rel: string; content: string }> = [
    { rel: path.join('skills', 'acsil-dev', 'SKILL.md'), content: renderSkillMd() },
    { rel: path.join('.claude', 'skills', 'acsil-dev', 'SKILL.md'), content: renderSkillMd() },
    { rel: path.join('.cursor', 'rules', 'sierrachart.mdc'), content: renderCursorMdc() },
  ]
  for (const f of dedicated) {
    const full = path.join(root, f.rel)
    if (fs.existsSync(full) && !force) {
      results.push({ path: full, action: 'skipped' })
      continue
    }
    const existed = fs.existsSync(full)
    writeFileAtomic(full, f.content)
    results.push({ path: full, action: existed ? 'overwritten' : 'created' })
  }

  return results
}
