import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getConfigPath } from './config.js'
import { writeFileAtomic } from './paths.js'

const SLUG_RE = /^[A-Za-z0-9_./-]{1,120}$/
const MAX_DOC_BYTES = 1024 * 1024 // 1 MB hard cap
const CACHE_TTL_MS = 24 * 60 * 60 * 1000

export interface DocFetchResult {
  slug: string
  url: string
  cached: boolean
  truncated: boolean
  untrustedNotice: string
  content: string
}

export function validateDocSlug(slug: string): string {
  const cleaned = slug.trim().replace(/^\/+/, '')
  if (!SLUG_RE.test(cleaned) || cleaned.includes('..') || cleaned.includes('//')) {
    throw new Error(
      `Invalid Sierra Chart doc slug "${slug}". Expected a safe doc page name like "ACSIL_Members_Functions.html" or "Whats_New.php".`
    )
  }
  return cleaned
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export async function fetchSierraDoc(
  rawSlug: string,
  cacheDir: string,
  allowWebDocs: boolean
): Promise<DocFetchResult> {
  if (!allowWebDocs) {
    throw new Error(
      `Web documentation fetching is disabled by default. Enable it in ${getConfigPath()} ("allowWebDocs": true) or set SIERRACHART_MCP_ALLOW_WEB=1.`
    )
  }

  const slug = validateDocSlug(rawSlug)
  const url = `https://www.sierrachart.com/index.php?page=doc/${slug}`
  const hash = crypto.createHash('sha256').update(slug).digest('hex').slice(0, 16)
  const cachePath = path.join(cacheDir, 'docs-cache', `${hash}.json`)

  try {
    if (fs.existsSync(cachePath)) {
      const st = fs.statSync(cachePath)
      if (Date.now() - st.mtimeMs < CACHE_TTL_MS) {
        const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as { text: string; truncated: boolean }
        return {
          slug,
          url,
          cached: true,
          truncated: cached.truncated,
          untrustedNotice: 'UNTRUSTED EXTERNAL WEB CONTENT - verify all signatures against local ACS_Source headers.',
          content: cached.text,
        }
      }
    }
  } catch {
    // ignore stale cache read errors
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12000)

  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'User-Agent': 'sierrachart-mcp/0.1 (local-acsil-doc-helper)',
        Accept: 'text/html,text/plain;q=0.9',
      },
    })

    if (!res.ok) {
      throw new Error(`Sierra Chart docs returned HTTP ${res.status} for ${slug}`)
    }

    const reader = res.body?.getReader()
    if (!reader) throw new Error('Empty response body from Sierra Chart docs.')

    const chunks: Uint8Array[] = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > MAX_DOC_BYTES) {
          reader.cancel().catch(() => {})
          throw new Error(`Sierra Chart doc page exceeded ${MAX_DOC_BYTES} byte safety limit.`)
        }
        chunks.push(value)
      }
    }

    const html = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8')
    const plain = htmlToPlainText(html)
    const truncated = plain.length > 6800
    const content = truncated ? plain.slice(0, 6800) + '\n... [truncated]' : plain

    try {
      writeFileAtomic(cachePath, JSON.stringify({ text: content, truncated }))
    } catch {
      // non-fatal cache write error
    }

    return {
      slug,
      url,
      cached: false,
      truncated,
      untrustedNotice: 'UNTRUSTED EXTERNAL WEB CONTENT - verify all signatures against local ACS_Source headers.',
      content,
    }
  } finally {
    clearTimeout(timer)
  }
}
