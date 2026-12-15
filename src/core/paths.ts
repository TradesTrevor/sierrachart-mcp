import fs from 'node:fs'
import path from 'node:path'

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i
const SHELL_META_RE = /["%^&|<>!\r\n]/

export interface PathPolicy {
  allowedRoots: string[]
  allowedExtensions?: string[]
  maxBytes?: number
  forbidShellMeta?: boolean
}

export function normalizePathKey(p: string): string {
  const norm = path.resolve(p)
  return process.platform === 'win32' ? norm.toLowerCase() : norm
}

export function isUnsafeWindowsPath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('\0') || /[\r\n]/.test(rawPath)) {
    return 'Path is empty or contains invalid control characters.'
  }
  if (/^\\\\/.test(rawPath) || /^\/\//.test(rawPath)) {
    return 'UNC and device paths (\\\\server\\ or \\\\.\\) are rejected for security.'
  }
  if (process.platform === 'win32') {
    // Reject NTFS alternate data streams (colon outside drive prefix C:\)
    const withoutDrive = rawPath.replace(/^[A-Za-z]:/, '')
    if (withoutDrive.includes(':')) {
      return 'NTFS alternate data stream syntax (:) is rejected.'
    }
    const segments = withoutDrive.split(/[\\/]+/).filter(Boolean)
    for (const seg of segments) {
      if (WINDOWS_RESERVED.test(seg)) {
        return `Reserved Windows device name "${seg}" is rejected.`
      }
    }
  }
  return null
}

function isPathInsideRoots(resolvedPath: string, allowedRoots: string[]): boolean {
  const targetKey = normalizePathKey(resolvedPath)
  for (const r of allowedRoots) {
    if (!r) continue
    let rootKey: string
    try {
      rootKey = normalizePathKey(fs.realpathSync(r))
    } catch {
      rootKey = normalizePathKey(r)
    }
    const sep = path.sep
    if (targetKey === rootKey || targetKey.startsWith(rootKey.endsWith(sep) ? rootKey : rootKey + sep)) {
      return true
    }
  }
  return false
}

export function validateAndResolvePath(rawPath: string, policy: PathPolicy): string {
  const unsafeReason = isUnsafeWindowsPath(rawPath)
  if (unsafeReason) throw new Error(unsafeReason)

  if (policy.forbidShellMeta && SHELL_META_RE.test(rawPath)) {
    throw new Error('Path contains disallowed shell metacharacters.')
  }

  let resolved: string
  try {
    resolved = fs.realpathSync(rawPath)
  } catch {
    throw new Error('File is not accessible within allowed roots.')
  }

  // Re-validate AFTER realpathSync so symlinks/junctions cannot smuggle unsafe targets or shell metacharacters
  const postUnsafe = isUnsafeWindowsPath(resolved)
  if (postUnsafe) throw new Error(postUnsafe)
  if (policy.forbidShellMeta && SHELL_META_RE.test(resolved)) {
    throw new Error('Resolved path contains disallowed shell metacharacters.')
  }

  if (!isPathInsideRoots(resolved, policy.allowedRoots)) {
    throw new Error(
      'Access denied: requested path is outside allowed roots. Add extra directories via SIERRACHART_MCP_EXTRA_ROOTS or config.json.'
    )
  }

  if (policy.allowedExtensions && policy.allowedExtensions.length > 0) {
    const ext = path.extname(resolved).toLowerCase()
    const ok = policy.allowedExtensions.some((e) => e.toLowerCase() === ext)
    if (!ok) {
      throw new Error(`Extension "${ext || '(none)'}" is not allowed (expected: ${policy.allowedExtensions.join(', ')}).`)
    }
  }

  return resolved
}

/**
 * Open once and read from the opened file descriptor to narrow TOCTOU windows,
 * enforcing a strict byte size cap and decoding UTF-8 (BOM stripped, CRLF normalized).
 */
export function readFileSafe(rawPath: string, policy: PathPolicy): { resolvedPath: string; text: string; bytes: number } {
  const resolvedPath = validateAndResolvePath(rawPath, policy)
  const fd = fs.openSync(resolvedPath, 'r')
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) throw new Error('Target is not a regular file.')
    const cap = policy.maxBytes ?? 8 * 1024 * 1024
    if (stat.size > cap) {
      throw new Error(`File exceeds maximum read cap (${stat.size} bytes > ${cap} bytes).`)
    }
    const buf = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < stat.size) {
      const n = fs.readSync(fd, buf, offset, stat.size - offset, offset)
      if (n <= 0) break
      offset += n
    }
    let text = buf.toString('utf8')
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    return { resolvedPath, text, bytes: stat.size }
  } finally {
    fs.closeSync(fd)
  }
}

export function writeFileAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmpPath, content, 'utf8')
  fs.renameSync(tmpPath, filePath)
}
