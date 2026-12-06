/**
 * Path-safe file access for trees that another process may rewrite.
 *
 * realpath-then-open has a race: every name between the check and the open is
 * resolved again by the kernel. Instead we open the root once, then every next
 * segment through `/proc/self/fd/<dirfd>/<name>` with O_NOFOLLOW, so the parent
 * handle pins the directory and a swapped symlink fails instead of escaping.
 * Linux-only (the deployment host is Linux).
 */
import { constants } from 'node:fs'
import { open, readlink, type FileHandle } from 'node:fs/promises'
import path from 'node:path'

const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
/** The root itself is the trust anchor; callers resolve it once. */
const ROOT_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY

export function segments(rel: string): string[] {
  const cleaned = rel.replace(/^\/+/, '')
  if (cleaned === '') return []
  const out = cleaned.split('/')
  for (const segment of out) {
    if (segment === '' || segment === '.' || segment === '..' || segment.includes('\\') || segment.includes('\0')) {
      throw Object.assign(new Error(`unsafe path segment in ${rel}`), { code: 'ESAFEPATH' })
    }
  }
  return out
}

/** Opens the pinned base directory (O_NOFOLLOW) and returns its real path. */
export async function openRoot(base: string): Promise<{ dir: FileHandle; real: string }> {
  const dir = await open(base, ROOT_FLAGS)
  const real = await readlink(`/proc/self/fd/${dir.fd}`)
  return { dir, real }
}

/** Opens `rel` under `root`; intermediate and final symlinks are refused. */
export async function openBeneath(root: FileHandle, rel: string, flags = constants.O_RDONLY): Promise<FileHandle> {
  const parts = segments(rel)
  if (parts.length === 0) throw Object.assign(new Error('empty path'), { code: 'ESAFEPATH' })
  let current = root
  let owned = false
  try {
    for (const part of parts.slice(0, -1)) {
      const next = await open(`/proc/self/fd/${current.fd}/${part}`, DIR_FLAGS)
      if (owned) await current.close().catch(() => undefined)
      current = next
      owned = true
    }
    return await open(`/proc/self/fd/${current.fd}/${parts.at(-1)}`, flags | constants.O_NOFOLLOW)
  } finally {
    if (owned) await current.close().catch(() => undefined)
  }
}

/** Reads a regular file beneath root without following links or blocking on FIFOs. */
export async function readFileBeneath(root: FileHandle, rel: string): Promise<Buffer> {
  const handle = await openBeneath(root, rel, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw Object.assign(new Error(`not a regular file: ${rel}`), { code: 'ENOTFILE' })
    return await handle.readFile()
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/** `rel` of `absolute` under `base`, or null when it escapes. */
export function relativeInside(base: string, absolute: string): string | null {
  const rel = path.relative(base, absolute)
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null
  return rel
}
