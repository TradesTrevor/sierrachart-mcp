import { build } from 'esbuild'
import fs from 'node:fs'

await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/cli.js',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  packages: 'external',
  sourcemap: false,
  banner: {
    js: '#!/usr/bin/env node',
  },
})

if (process.platform !== 'win32') {
  fs.chmodSync('dist/cli.js', 0o755)
}
console.error('Built dist/cli.js')
