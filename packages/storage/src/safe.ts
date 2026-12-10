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
import { lstat, open, readlink, realpath, type FileHandle } from 'node:fs/promises'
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

export async function openRoot(base: string): Promise<{ dir: FileHandle; real: string }> {
  const dir = await open(base, ROOT_FLAGS)
  const real = await readlink(`/proc/self/fd/${dir.fd}`)
  return { dir, real }
}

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

export function relativeInside(base: string, absolute: string): string | null {
  const rel = path.relative(base, absolute)
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null
  return rel
}

/**
 * Resolves an existing (or, with `allowMissing`, a creatable) relative path
 * beneath `base` and proves every existing hop stays inside. A dotfile such as
 * `..notes.txt` is allowed; only a real `..` segment climbs out.
 */
export async function resolveRealBeneath(base: string, relative: string | undefined, allowMissing = false): Promise<string> {
  const baseReal = await realpath(base).catch(() => {
    throw Object.assign(new Error(`directory does not exist: ${base}`), { code: 'ENOENT' })
  })
  const raw = (relative ?? '').trim().replace(/^\/+/, '')
  if (raw.includes('\0') || raw.includes('\\')) throw Object.assign(new Error(`unsafe path segment in ${raw}`), { code: 'ESAFEPATH' })
  const cleaned = path.posix.normalize(raw || '.')
  const target = path.resolve(baseReal, cleaned)
  if (relativeInside(baseReal, target) === null && target !== baseReal) {
    throw Object.assign(new Error(`unsafe path: ${relative}`), { code: 'ESAFEPATH' })
  }
  let probe = target
  const tail: string[] = []
  for (;;) {
    try {
      const real = await realpath(probe)
      if (relativeInside(baseReal, real) === null && real !== baseReal) {
        throw Object.assign(new Error(`"${real}" escapes ${baseReal}`), { code: 'ESAFEPATH' })
      }
      return tail.length === 0 ? real : path.join(real, ...tail.reverse())
    } catch (error) {
      const failure = error as NodeJS.ErrnoException
      if (failure.code === 'ESAFEPATH' || failure.code === 'ENOTDIR') throw error
      if (failure.code !== 'ENOENT' || !allowMissing || probe === baseReal) throw error
      if ((await lstat(probe).catch(() => undefined))?.isSymbolicLink()) {
        throw Object.assign(new Error(`dangling symlink "${probe}" escapes ${baseReal}`), { code: 'ESAFEPATH' })
      }
      tail.push(path.basename(probe))
      probe = path.dirname(probe)
    }
  }
}
