import { constants } from 'node:fs'
import { chmod, cp, lstat, mkdir, open, opendir, readdir, readlink, rm, stat } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { openBeneath, openRoot } from './safe.js'
import path from 'node:path'

import { StorageError } from './layout.js'

export interface CopyOptions {
  /** Top-level names to skip. */
  exclude?: string[]
  /** Follow links and copy the target bytes instead of the link. */
  dereference?: boolean
  /** Skip every symlink (also overrides dereference for links). */
  skipLinks?: boolean
  /** Called for each skipped link, with its source path. */
  onSkip?: (path: string) => void
  dirMode: number
  fileMode: number
}

async function fixModes(root: string, options: CopyOptions): Promise<void> {
  await chmod(root, options.dirMode).catch(() => undefined)
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const target = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        await chmod(target, options.dirMode).catch(() => undefined)
        await walk(target)
      } else {
        await chmod(target, options.fileMode).catch(() => undefined)
      }
    }
  }
  await walk(root)
}

/**
 * Copies a tree with `FICLONE_FORCE` so xfs shares blocks; unsupported
 * filesystems fall back to a full copy and report `false`.
 */
/**
 * Copies children one by one so a target inside the source is fine. Returns the
 * top-level destinations it created, for a precise fallback cleanup.
 */
async function cpChildren(source: string, target: string, options: CopyOptions, mode: number): Promise<string[]> {
  await mkdir(target, { recursive: true })
  const created: string[] = []
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (options.exclude?.includes(entry.name)) continue
    const destination = path.join(target, entry.name)
    created.push(destination)
    const sourcePath = path.join(source, entry.name)
    await cp(sourcePath, destination, {
      recursive: true,
      mode,
      dereference: options.dereference === true && options.skipLinks !== true,
      ...(options.skipLinks
        ? {
            filter: async (candidate: string) => {
              const info = await lstat(candidate).catch(() => null)
              if (!info) return false
              if (info.isSymbolicLink()) {
                options.onSkip?.(candidate)
                return false
              }
              return true
            },
          }
        : {}),
    })
  }
  return created
}

export async function copyTree(source: string, target: string, options: CopyOptions): Promise<boolean> {
  let created: string[] = []
  let reflink = true
  try {
    created = await cpChildren(source, target, options, constants.COPYFILE_FICLONE_FORCE)
  } catch (error) {
    reflink = false
    const failure = error as NodeJS.ErrnoException
    if (
      failure.code !== 'ENOTSUP' &&
      failure.code !== 'EOPNOTSUPP' &&
      failure.code !== 'EINVAL' &&
      !/reflink|clone|not supported/i.test(failure.message)
    ) {
      throw error
    }
    for (const partial of created) await rm(partial, { recursive: true, force: true })
    await cpChildren(source, target, options, constants.COPYFILE_FICLONE)
  }
  await fixModes(target, options)
  return reflink
}

/** Makes `target` match `source` exactly, deleting anything left over. */
export async function mirrorTree(source: string, target: string, options: CopyOptions): Promise<boolean> {
  const reflink = await copyTree(source, target, options)
  const keep = new Set<string>()
  const collect = async (dir: string, rel: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const entryRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      keep.add(entryRel)
      if (entry.isDirectory()) await collect(path.join(dir, entry.name), entryRel)
    }
  }
  await collect(source, '')
  const prune = async (dir: string, rel: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (rel === '' && options.exclude?.includes(entry.name)) continue
      const entryRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (!keep.has(entryRel)) {
        await rm(path.join(dir, entry.name), { recursive: true, force: true })
        continue
      }
      if (entry.isDirectory()) await prune(path.join(dir, entry.name), entryRel)
    }
  }
  await prune(target, '')
  return reflink
}

export async function copyOne(source: string, target: string, options: Pick<CopyOptions, 'fileMode'>): Promise<void> {
  const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!(await handle.stat()).isFile()) throw new StorageError('invalid_input', 'deliverables must be files')
    await pipeline(handle.createReadStream({ autoClose: false }), createWriteStream(target))
  } finally {
    await handle.close().catch(() => undefined)
  }
  await chmod(target, options.fileMode).catch(() => undefined)
}

/**
 * Copies a tree by pinning every source directory with a handle and every file
 * with O_NOFOLLOW, so a swap inside the Agent-writable source cannot redirect
 * bytes from outside. Symlinks are skipped and reported.
 */
export async function copyTreeSafe(source: string, target: string, options: CopyOptions): Promise<boolean> {
  const root = await openRoot(source)
  await mkdir(target, { recursive: true })
  const walk = async (dir: Parameters<typeof openBeneath>[0], to: string, rel: string, depth = 0): Promise<void> => {
    if (depth > 40) return
    const listing = await opendir(`/proc/self/fd/${dir.fd}`)
    try {
      for await (const entry of listing) {
        if (rel === '' && options.exclude?.includes(entry.name)) continue
        const entryRel = rel === '' ? entry.name : `${rel}/${entry.name}`
        let handle
        try {
          handle = await openBeneath(dir, entry.name, constants.O_RDONLY | constants.O_NONBLOCK)
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code !== 'ELOOP' && code !== 'ENOTDIR') throw error
          const link = await readlink(`/proc/self/fd/${dir.fd}/${entry.name}`).catch(() => null)
          const joined = link === null ? null : path.posix.normalize(path.posix.join(rel, link))
          if (joined === null || joined.startsWith('..') || path.posix.isAbsolute(joined)) {
            options.onSkip?.(path.join(source, entryRel))
            continue
          }
          handle = await openBeneath(root.dir, joined, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null)
          if (!handle) {
            options.onSkip?.(path.join(source, entryRel))
            continue
          }
        }
        const info = await handle.stat()
        const destination = path.join(to, entry.name)
        if (info.isDirectory()) {
          await mkdir(destination, { recursive: true })
          await walk(handle, destination, entryRel, depth + 1)
        } else if (info.isFile()) {
          await pipeline(handle.createReadStream({ autoClose: false }), createWriteStream(destination))
          await handle.close().catch(() => undefined)
        } else {
          await handle.close().catch(() => undefined)
        }
      }
    } finally {
      await dir.close().catch(() => undefined)
    }
  }
  await walk(root.dir, target, '')
  await fixModes(target, options)
  return false
}
