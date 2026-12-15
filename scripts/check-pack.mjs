import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

// Enforce Council P0 legal hygiene: the published tarball must never ship
// any Sierra Chart .h/.cpp files or copied Sierra header banners.
const raw = execFileSync(
  process.platform === 'win32' ? 'cmd.exe' : 'npm',
  process.platform === 'win32' ? ['/d', '/s', '/c', 'npm pack --dry-run --json'] : ['pack', '--dry-run', '--json'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
)

const parsed = JSON.parse(raw)
const files = (parsed[0]?.files ?? []).map((f) => f.path)
const forbiddenExt = ['.h', '.hpp', '.cpp', '.cc', '.scid', '.cht']
const badFiles = files.filter((p) => forbiddenExt.some((ext) => p.toLowerCase().endsWith(ext)))

if (badFiles.length > 0) {
  console.error('FAIL: tarball contains forbidden file types:', badFiles)
  process.exit(1)
}

const forbiddenSnippets = [
  'File Name: sierrachart.h',
  'This file contains example Advanced Custom',
  'Copyright (c) Sierra Chart',
  'Copyright Sierra Chart',
]
for (const rel of files) {
  const full = path.resolve(rel)
  if (!fs.existsSync(full)) continue
  const text = fs.readFileSync(full, 'utf8')
  for (const snip of forbiddenSnippets) {
    if (text.includes(snip)) {
      console.error(`FAIL: ${rel} contains copyrighted Sierra Chart banner text: ${snip}`)
      process.exit(1)
    }
  }
}

console.log(`check-pack OK (${files.length} files): ${files.join(', ')}`)
