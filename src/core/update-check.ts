import fs from 'node:fs'
import path from 'node:path'

const CACHE_TTL_MS = 24 * 60 * 60 * 1000

export interface UpdateCheckResult {
  currentVersion: string
  latestVersion: string | null
  updateAvailable: boolean
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split('.').map((n) => Number(n) || 0)
  const pb = b.replace(/^v/, '').split('.').map((n) => Number(n) || 0)
  for (let i = 0; i < 3; ++i) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * Non-blocking, 24h-cached npm registry version check.
 * Skipped automatically in CI, when noUpdateCheck is set, or if offline.
 */
export async function checkForUpdates(
  currentVersion: string,
  cacheDir: string,
  disabled: boolean
): Promise<UpdateCheckResult> {
  if (disabled) {
    return { currentVersion, latestVersion: null, updateAvailable: false }
  }

  const cacheFile = path.join(cacheDir, 'update-check.json')
  try {
    if (fs.existsSync(cacheFile)) {
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as { checkedAt: number; latestVersion: string | null }
      if (Date.now() - cached.checkedAt < CACHE_TTL_MS) {
        const latest = cached.latestVersion
        return {
          currentVersion,
          latestVersion: latest,
          updateAvailable: Boolean(latest && compareSemver(latest, currentVersion) > 0),
        }
      }
    }
  } catch {
    // ignore corrupt cache
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3000)
  try {
    const res = await fetch('https://registry.npmjs.org/sierrachart-mcp/latest', {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) return { currentVersion, latestVersion: null, updateAvailable: false }
    const data = (await res.json()) as { version?: string }
    const latest = typeof data.version === 'string' ? data.version : null
    try {
      fs.mkdirSync(cacheDir, { recursive: true })
      fs.writeFileSync(cacheFile, JSON.stringify({ checkedAt: Date.now(), latestVersion: latest }), 'utf8')
    } catch {
      // ignore
    }
    return {
      currentVersion,
      latestVersion: latest,
      updateAvailable: Boolean(latest && compareSemver(latest, currentVersion) > 0),
    }
  } catch {
    return { currentVersion, latestVersion: null, updateAvailable: false }
  } finally {
    clearTimeout(timer)
  }
}
