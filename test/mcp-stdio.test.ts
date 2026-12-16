import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createMockSierraInstall } from './helpers/mock-sierra.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST_CLI = path.join(ROOT, 'dist', 'cli.js')

describe('MCP stdio protocol & schema discipline', () => {
  it('completes initialize -> tools/list -> tools/call(doctor & lookup_acsil) with zero stdout noise', async () => {
    const mock = createMockSierraInstall()
    const child = spawn(process.execPath, [DIST_CLI, 'serve'], {
      env: {
        ...process.env,
        SIERRACHART_DIR: mock.rootDir,
        SIERRACHART_MCP_NO_UPDATE_CHECK: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const responses: Array<Record<string, unknown>> = []
    let buf = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buf += chunk
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        // Every single stdout line MUST be valid JSON-RPC (no stray console.log noise)
        responses.push(JSON.parse(line) as Record<string, unknown>)
      }
    })

    const send = (msg: unknown) => {
      child.stdin.write(JSON.stringify(msg) + '\n')
    }

    const waitForId = (id: number, timeoutMs = 8000): Promise<Record<string, unknown>> =>
      new Promise((resolve, reject) => {
        const start = Date.now()
        const tick = () => {
          const hit = responses.find((r) => r['id'] === id)
          if (hit) return resolve(hit)
          if (Date.now() - start > timeoutMs) return reject(new Error(`Timeout waiting for JSON-RPC id=${id}`))
          setTimeout(tick, 25)
        }
        tick()
      })

    try {
      send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'vitest', version: '1.0.0' },
        },
      })
      const initRes = await waitForId(1)
      const initResult = initRes['result'] as { instructions?: string }
      expect(initResult.instructions).toContain('lookup_acsil')

      send({ jsonrpc: '2.0', method: 'notifications/initialized' })

      send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
      const listRes = await waitForId(2)
      const tools = (
        listRes['result'] as {
          tools: Array<{
            name: string
            inputSchema: Record<string, unknown>
            annotations?: { readOnlyHint?: boolean; openWorldHint?: boolean }
          }>
        }
      ).tools
      expect(tools.length).toBeLessThanOrEqual(10)
      expect(tools.some((t) => t.name === 'fetch_sierra_doc')).toBe(false)
      expect(tools.some((t) => t.name === 'build_dll')).toBe(false)
      // Verify doctor no longer accepts an untrusted sierraDir argument (prevents SMB/NTLM leak)
      const doctorTool = tools.find((t) => t.name === 'doctor')
      expect(Object.keys((doctorTool?.inputSchema['properties'] as Record<string, unknown>) ?? {})).toEqual([])
      expect(doctorTool?.annotations?.readOnlyHint).toBe(true)
      // Enforce flat cross-client JSON Schema discipline
      for (const t of tools) {
        expect(t.inputSchema['type']).toBe('object')
        expect(t.inputSchema['additionalProperties']).toBe(false)
        const s = JSON.stringify(t.inputSchema)
        expect(s).not.toContain('oneOf')
        expect(s).not.toContain('anyOf')
        expect(s).not.toContain('$ref')
      }

      send({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'lookup_acsil', arguments: { queries: 's_TradeStatistics,HMSToTime' } },
      })
      const lookupRes = await waitForId(3)
      const content = (lookupRes['result'] as { content: Array<{ text: string }> }).content[0]!.text
      const parsedLookup = JSON.parse(content) as Record<string, unknown>
      expect(parsedLookup['truncated']).toBeUndefined()
      expect(content).toContain('TotalFlatToFlatTrades')
      expect(content).toContain('HMSToTime')
    } finally {
      child.kill()
      mock.cleanup()
    }
  })

  it('redirectConsoleToStderr safely formats circular objects, BigInt, and Error without throwing', async () => {
    const { redirectConsoleToStderr } = await import('../src/bootstrap.js')
    const chunks: string[] = []
    const origWrite = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array) => {
      chunks.push(String(chunk))
      return true
    }) as typeof process.stderr.write
    try {
      redirectConsoleToStderr()
      const circ: Record<string, unknown> = { a: 1n }
      circ['self'] = circ
      console.log('test', circ, new Error('boom'))
      expect(chunks.join('')).toContain('boom')
      expect(chunks.join('')).toContain('1n')
    } finally {
      process.stderr.write = origWrite
    }
  })
})
