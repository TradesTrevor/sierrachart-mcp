import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseArgs } from '../src/cli.js'
import { exportRulesToDirectory } from '../src/cli/export-rules.js'
import { patchCodexToml, upsertClientConfig } from '../src/cli/init.js'

describe('init config patching, export-rules, and CLI flag parsing', () => {
  it('patches Codex TOML cleanly without corrupting comments, $ paths, or sibling tables', () => {
    const existing = [
      '# Top comment',
      'model = "gpt-5"',
      '',
      '# [mcp_servers.sierrachart] commented out example',
      'mcp_servers.sierrachart = { command = "old" }',
      '',
      '[mcp_servers.other]',
      'command = "other"',
      '',
      '[mcp_servers.sierrachart]',
      'command = "old-node"',
      '',
      '[mcp_servers.sierrachart.env]',
      'SIERRACHART_DIR = "C:\\\\Old"',
      'CUSTOM_FLAG = "keepme"',
      '',
      '# Next section comment',
      '[profiles.fast]',
      'approval = "never"',
    ].join('\n')

    const patched = patchCodexToml(existing, 'C:\\Node$1\\node.exe', 'C:\\Tools\\$&\\cli.js', 'C:\\SierraChart')
    expect(patched).toContain('# [mcp_servers.sierrachart] commented out example')
    expect(patched).toContain('[mcp_servers.other]')
    expect(patched).toContain('[profiles.fast]')
    expect(patched).toContain('CUSTOM_FLAG = "keepme"')
    expect(patched).toContain('C:\\\\Node$1\\\\node.exe')
    expect(patched).toContain('C:\\\\Tools\\\\$&\\\\cli.js')
    // Exactly one active [mcp_servers.sierrachart] header and one env header
    expect((patched.match(/^\[mcp_servers\.sierrachart\]$/gm) ?? []).length).toBe(1)
    expect((patched.match(/^\[mcp_servers\.sierrachart\.env\]$/gm) ?? []).length).toBe(1)
    expect(patched).not.toContain('mcp_servers.sierrachart = {')
  })

  it('handles JSON UTF-8 BOM, rejects JSON arrays, merges custom env, and preserves original .bak', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-init-'))
    const okJson = path.join(tmp, 'cursor.json')
    const arrJson = path.join(tmp, 'bad-array.json')
    fs.writeFileSync(
      okJson,
      '\uFEFF' + JSON.stringify({ mcpServers: { sierrachart: { command: 'old', env: { USER_KEY: '1' } } } }),
      'utf8'
    )
    fs.writeFileSync(arrJson, '[]', 'utf8')

    try {
      const r1 = upsertClientConfig(
        { id: 'cursor', label: 'Cursor', configPath: okJson, format: 'json-mcpServers', detected: true },
        'C:\\node.exe',
        'C:\\cli.js',
        'C:\\SierraChart',
        false
      )
      expect(r1.status).toBe('updated')
      const parsed = JSON.parse(fs.readFileSync(okJson, 'utf8')) as {
        mcpServers: { sierrachart: { env: Record<string, string> } }
      }
      expect(parsed.mcpServers.sierrachart.env['USER_KEY']).toBe('1')
      expect(parsed.mcpServers.sierrachart.env['SIERRACHART_DIR']).toBe('C:\\SierraChart')
      const origBak = fs.readFileSync(`${okJson}.bak`, 'utf8')
      expect(origBak).toContain('"old"')

      // Second update must preserve the original .bak untouched
      upsertClientConfig(
        { id: 'cursor', label: 'Cursor', configPath: okJson, format: 'json-mcpServers', detected: true },
        'C:\\node2.exe',
        'C:\\cli2.js',
        'C:\\SierraChart',
        false
      )
      expect(fs.readFileSync(`${okJson}.bak`, 'utf8')).toBe(origBak)

      // Top-level JSON array must be rejected safely
      const rBad = upsertClientConfig(
        { id: 'cursor', label: 'Cursor', configPath: arrJson, format: 'json-mcpServers', detected: true },
        'C:\\node.exe',
        'C:\\cli.js',
        'C:\\SierraChart',
        false
      )
      expect(rBad.status).toBe('error')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('export-rules preserves existing CLAUDE.md/AGENTS.md content using marked sections', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-mcp-rules-'))
    const claudeMd = path.join(tmp, 'CLAUDE.md')
    fs.writeFileSync(claudeMd, '# My Custom Repo Rules\nKeep this untouched.\n', 'utf8')
    try {
      const res1 = exportRulesToDirectory(tmp)
      expect(res1.find((r) => r.path === claudeMd)?.action).toBe('updated-section')
      const after1 = fs.readFileSync(claudeMd, 'utf8')
      expect(after1).toContain('# My Custom Repo Rules')
      expect(after1).toContain('<!-- sierrachart-mcp:start -->')
      expect(fs.existsSync(path.join(tmp, '.claude', 'skills', 'acsil-dev', 'SKILL.md'))).toBe(true)

      // Re-running is idempotent and does not duplicate the marked section
      exportRulesToDirectory(tmp)
      const after2 = fs.readFileSync(claudeMd, 'utf8')
      expect((after2.match(/<!-- sierrachart-mcp:start -->/g) ?? []).length).toBe(1)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('parseArgs never lets boolean flags swallow positional arguments', () => {
    const a = parseArgs(['check', '--w4', 'MyStudy.cpp'])
    expect(a.positional).toEqual(['check', 'MyStudy.cpp'])
    expect(a.flags['w4']).toBe(true)

    const b = parseArgs(['--json', 'doctor'])
    expect(b.positional).toEqual(['doctor'])
    expect(b.flags['json']).toBe(true)

    const c = parseArgs(['lookup', 's_TradeStatistics', '--limit=5', '--kind=struct'])
    expect(c.positional).toEqual(['lookup', 's_TradeStatistics'])
    expect(c.flags['limit']).toBe('5')
    expect(c.flags['kind']).toBe('struct')
  })
})
