import { readdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'

/** Seven days without a read; then the oldest files go only if the cap is exceeded. */
export const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
export const CACHE_MAX_BYTES = 2 * 1024 * 1024 * 1024

export interface CacheSweepOptions {
  maxAgeMs?: number
  maxBytes?: number
  now?: number
  /** Called once, before anything is unlinked, with the plan in files and bytes. */
  onPlan?: (plan: { expired: number; overflow: number; bytes: number }) => void
}

export interface CacheSweepResult {
  removed: number
  bytes: number
  kept: number
}

/**
 * Deletes preview cache files (page images and converted PDFs are flat files
 * in one directory). Files untouched for `maxAgeMs` go first; if the rest is
 * still over `maxBytes`, the least recently used files go until it fits.
 * Only direct children of `cacheDir` are considered.
 */
export async function sweepPreviewCache(cacheDir: string, options: CacheSweepOptions = {}): Promise<CacheSweepResult> {
  const maxAgeMs = options.maxAgeMs ?? CACHE_MAX_AGE_MS
  const maxBytes = options.maxBytes ?? CACHE_MAX_BYTES
  const now = options.now ?? Date.now()
  const files: { file: string; size: number; used: number }[] = []
  for (const dirent of await readdir(cacheDir, { withFileTypes: true }).catch(() => [])) {
    if (!dirent.isFile()) continue
    const file = path.join(cacheDir, dirent.name)
    const info = await stat(file).catch(() => null)
    if (info) files.push({ file, size: info.size, used: Math.max(info.atimeMs, info.mtimeMs) })
  }

  const stale = files.filter((item) => now - item.used >= maxAgeMs)
  const fresh = files.filter((item) => now - item.used < maxAgeMs)
  let total = fresh.reduce((sum, item) => sum + item.size, 0)
  const overflow: typeof files = []
  if (total > maxBytes) {
    for (const item of fresh.sort((left, right) => left.used - right.used)) {
      if (total <= maxBytes) break
      overflow.push(item)
      total -= item.size
    }
  }
  const doomed = [...stale, ...overflow]
  options.onPlan?.({ expired: stale.length, overflow: overflow.length, bytes: doomed.reduce((sum, item) => sum + item.size, 0) })

  let removed = 0
  let bytes = 0
  for (const item of doomed) {
    const gone = await unlink(item.file).then(() => true, () => false)
    if (!gone) continue
    removed += 1
    bytes += item.size
  }
  return { removed, bytes, kept: files.length - removed }
}
