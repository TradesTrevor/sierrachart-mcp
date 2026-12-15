import util from 'node:util'

let redirected = false

/**
 * Redirect console.* calls to stderr so nothing can ever corrupt MCP stdio JSON-RPC framing.
 * Uses util.format so circular objects, BigInt, and Error instances serialize safely.
 */
export function redirectConsoleToStderr(): void {
  if (redirected) return
  redirected = true
  const write = (...args: unknown[]) => {
    process.stderr.write(util.format(...args) + '\n')
  }
  console.log = write
  console.info = write
  console.debug = write
  console.warn = write
}
