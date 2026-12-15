import fs from 'node:fs'
import path from 'node:path'
import { lookupAcsil, type HeaderIndex } from '../core/headers.js'
import { lintStudySource } from '../core/lint.js'
import { readFileSafe } from '../core/paths.js'

const MAX_BUNDLE_CHARS = 24000

/**
 * Extract likely ACSIL symbol names referenced in a C++ study so web chat users
 * (ChatGPT, Claude.ai, Gemini) can paste exact local header declarations alongside their code.
 */
export function extractReferencedAcsilSymbols(sourceText: string): string[] {
  const found = new Set<string>()
  const patterns = [
    /\bsc\.([A-Za-z_]\w*)\b/g,
    /\bn_ACSIL::([A-Za-z_]\w*)\b/g,
    /\bSCDateTime::([A-Za-z_]\w*)\b/g,
    /\b(s_[A-Za-z_]\w*)\b/g,
    /\b(BHCS_[A-Z0-9_]+|STATS_[A-Z0-9_]+|DRAWSTYLE_[A-Z0-9_]+|DRAWING_[A-Z0-9_]+|LOW_PREC_LEVEL|VERY_LOW_PREC_LEVEL)\b/g,
  ]
  for (const re of patterns) {
    for (const m of sourceText.matchAll(re)) {
      if (m[1]) found.add(m[1])
    }
  }
  return Array.from(found).sort()
}

export function buildWebContextBundle(options: {
  filePath: string
  acsSourceDir: string
  extraRoots: string[]
  index: HeaderIndex
  outPath?: string
}): { markdown: string; outPath: string | null; symbolsMatched: number; lintFindings: number } {
  const candidate = path.isAbsolute(options.filePath)
    ? options.filePath
    : path.join(options.acsSourceDir, options.filePath)
  const { resolvedPath, text } = readFileSafe(candidate, {
    allowedRoots: [options.acsSourceDir, ...options.extraRoots],
    allowedExtensions: ['.cpp', '.cc', '.cxx', '.h', '.hpp'],
    maxBytes: 4 * 1024 * 1024,
  })

  const fileName = path.basename(resolvedPath)
  const lint = lintStudySource(fileName, text, options.index)
  const candidates = extractReferencedAcsilSymbols(text)

  const declLines: string[] = []
  let symbolsMatched = 0
  for (const sym of candidates) {
    const res = lookupAcsil(options.index, sym, { limit: 2, detail: 'summary' })
    const exact = res.matches.find((m) => m.name === sym)
    if (!exact) continue
    symbolsMatched += 1
    declLines.push(`- \`${exact.signature}\` (${exact.file}:${exact.line})`)
    if (exact.members && exact.members.length > 0) {
      const sample = exact.members
        .slice(0, 12)
        .map((m) => m.name)
        .join(', ')
      declLines.push(`  - members: ${sample}${exact.members.length > 12 ? ', ...' : ''}`)
    }
    if (declLines.length >= 80) break
  }

  const sections: string[] = [
    `# Sierra Chart ACSIL Context Bundle: \`${fileName}\``,
    '',
    `- **Sierra Chart App Version:** ${options.index.appVersion ?? 'unknown'}`,
    `- **SC_DLL_VERSION:** ${options.index.scDllVersion ?? 'unknown'}`,
    `- **t_ChartArrayDataType:** \`${options.index.chartArrayDataType ?? 'unknown'}\``,
    `- **Header Hash:** \`${options.index.headerHash.slice(0, 16)}\``,
    '',
    '## Local Header Declarations Referenced in This Study',
    declLines.length > 0 ? declLines.join('\n') : '_No ACSIL symbols matched._',
    '',
    `## Header-Adaptive Lint Findings (${lint.findingCount})`,
    lint.findings.length > 0
      ? lint.findings.map((f) => `- **[${f.severity.toUpperCase()}] L${f.line} (${f.rule}):** ${f.message} Fix: ${f.fix}`).join('\n')
      : '_Zero lint findings._',
    '',
    '## Study Source',
    '```cpp',
    text.length > 14000 ? text.slice(0, 14000) + '\n// ... [source truncated for chat bundle]' : text,
    '```',
  ]

  let markdown = sections.join('\n') + '\n'
  if (markdown.length > MAX_BUNDLE_CHARS) {
    markdown = markdown.slice(0, MAX_BUNDLE_CHARS - 60) + '\n... [bundle truncated]\n'
  }

  let outPath: string | null = null
  if (options.outPath) {
    outPath = path.resolve(options.outPath)
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    fs.writeFileSync(outPath, markdown, 'utf8')
  }

  return {
    markdown,
    outPath,
    symbolsMatched,
    lintFindings: lint.findingCount,
  }
}
