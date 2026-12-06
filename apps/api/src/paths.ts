import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { chmod, lstat, mkdir, open as openFile, readdir, readFile, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

import { openBeneath, openRoot, relativeInside } from '@atelier/storage'

import { safeFilename } from '@atelier/storage'
import type { ApiConfig } from './config.js'

/** A path that exists, but its real target sits outside the allowed tree. */
export class PathEscapeError extends Error {
  constructor(candidate: string, base: string) {
    super(`"${candidate}" points outside ${base} through a symlink`)
    this.name = 'PathEscapeError'
  }
}

function assertInside(candidate: string, base: string): void {
  const rel = path.relative(base, candidate)
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return
  throw new PathEscapeError(candidate, base)
}

function skipLink(target: string): void {
  console.warn(`[paths] skip symlink ${target}: points outside the task or project`)
}

/**
 * Resolves `relative` under `base` and returns the canonical path. Every
 * existing component is checked after `realpath`, so a symlink cannot pull a
 * read or write onto the host. With `allowMissing` the deepest existing
 * ancestor is resolved and the remaining names are appended, so a new file
 * lands in a directory that was verified to stay inside.
 */
/**
 * Opens a regular file inside `base` without following a final symlink, then
 * proves via /proc that the opened inode still lives inside the base. Callers
 * stream from the fd, so a swap between check and use cannot redirect the read.
 */
export async function openRegularInside(base: string, relative: string): Promise<{ handle: FileHandle; path: string; size: number }> {
  const baseReal = await realpath(base)
  const root = await openRoot(baseReal)
  let handle: FileHandle | undefined
  try {
    handle = await openBeneath(root.dir, relative.trim().replace(/^\/+/, ''), constants.O_RDONLY | constants.O_NONBLOCK)
    const info = await handle.stat()
    if (!info.isFile()) throw new Error(`"${relative}" is not a regular file`)
    const real = await readlink(`/proc/self/fd/${handle.fd}`)
    assertInside(real, baseReal)
    return { handle, path: real, size: info.size }
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined)
    throw error
  } finally {
    await root.dir.close().catch(() => undefined)
  }
}

export async function resolveRealWithin(base: string, relative: string | undefined, allowMissing = false): Promise<string> {
  const baseReal = await realpath(base).catch(() => {
    throw new Error(`directory does not exist: ${base}`)
  })
  const cleaned = (relative ?? '').trim().replace(/^\/+/, '')
  const target = path.resolve(baseReal, cleaned)
  assertInside(target, baseReal)

  let probe = target
  const tail: string[] = []
  for (;;) {
    try {
      const real = await realpath(probe)
      assertInside(real, baseReal)
      return tail.length === 0 ? real : path.join(real, ...tail.reverse())
    } catch (error) {
      if (error instanceof PathEscapeError) throw error
      const failure = error as NodeJS.ErrnoException
      if (failure.code !== 'ENOENT' && failure.code !== 'ENOTDIR') throw error
      if (!allowMissing || probe === baseReal) throw new Error(`"${cleaned || '.'}" does not exist`)
      tail.push(path.basename(probe))
      probe = path.dirname(probe)
    }
  }
}

/**
 * Host layout owned by the storage layer (A3). Mirrors `packages/storage` so the
 * API keeps working before that package is wired in; every path is resolved
 * under the user's task root. `resolve` is the lexical fast path (sandbox
 * cwd); anything that touches bytes uses `resolveReal`.
 */
export class Paths {
  readonly #root: string

  constructor(config: ApiConfig) {
    this.#root = path.resolve(config.storageRoot)
  }

  get root(): string {
    return this.#root
  }

  home(userId: string): string {
    return path.join(this.#root, 'users', userId, 'home')
  }

  task(userId: string, taskId: string): string {
    return path.join(this.#root, 'users', userId, 'tasks', taskId)
  }

  deliverable(taskId: string): string {
    return path.join(this.#root, 'deliverables', taskId)
  }

  /** Schedule-owned copy of source-task uploads; survives deleting the task. */
  schedule(userId: string, scheduleId: string): string {
    return path.join(this.#root, '.meta', 'schedules', userId, scheduleId)
  }

  scheduleFiles(userId: string, scheduleId: string): string {
    return path.join(this.schedule(userId, scheduleId), 'uploads')
  }
  shared(): string {
    return path.join(this.#root, 'shared')
  }

  project(projectId: string): string {
    return path.join(this.#root, 'projects', projectId)
  }

  async ensure(userId: string, taskId: string): Promise<string> {
    const dir = this.task(userId, taskId)
    await Promise.all([
      mkdir(path.join(dir, 'uploads'), { recursive: true, mode: 0o777 }),
      mkdir(this.home(userId), { recursive: true, mode: 0o777 }),
    ])
    return dir
  }

  /** Lexical-only resolution; refuses `..` escapes but follows no symlinks. */
  resolve(userId: string, taskId: string, relative: string | undefined): string {
    const cleaned = (relative ?? '').trim().replace(/^\/+/, '')
    const base = this.task(userId, taskId)
    const target = path.resolve(base, cleaned)
    if (target !== base && !target.startsWith(`${base}${path.sep}`)) throw new Error('path escapes the task workspace')
    return target
  }

  /** Canonical resolution; a symlink that leaves the task is refused. */
  async resolveReal(userId: string, taskId: string, relative: string | undefined, allowMissing = false): Promise<string> {
    return resolveRealWithin(this.task(userId, taskId), relative, allowMissing)
  }

  async sizeOf(userId: string): Promise<number> {
    const dir = path.join(this.#root, 'users', userId)
    let total = 0
    const walk = async (current: string): Promise<void> => {
      const entries = await readdir(current, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        const full = path.join(current, entry.name)
        if (entry.isDirectory()) await walk(full)
        else total += (await stat(full).catch(() => ({ size: 0 }))).size
      }
    }
    await walk(dir)
    return total
  }

  async list(userId: string, taskId: string, relative: string | undefined): Promise<{ name: string; path: string; type: 'file' | 'dir'; size: number; mtime: string }[]> {
    const base = this.task(userId, taskId)
    const baseReal = await realpath(base)
    const dir = await this.resolveReal(userId, taskId, relative)
    const prefix = (relative ?? '').trim().replace(/^\/+/, '').replace(/\/+$/, '')
    const entries = await readdir(dir, { withFileTypes: true })
    const out = []
    for (const entry of entries) {
      if (entry.name === '.versions' || entry.name === '.trash' || entry.name.endsWith('.part')) continue
      const full = path.join(dir, entry.name)
      let target = full
      if (entry.isSymbolicLink()) {
        try {
          target = await realpath(full)
          assertInside(target, baseReal)
        } catch {
          skipLink(full)
          continue
        }
      }
      const info = await stat(target).catch(() => undefined)
      if (!info) continue
      out.push({
        name: entry.name,
        path: `${prefix ? `${prefix}/` : ''}${entry.name}`,
        type: info.isDirectory() ? ('dir' as const) : ('file' as const),
        size: info.size,
        mtime: info.mtime.toISOString(),
      })
    }
    return out.sort((left, right) => (left.type === right.type ? left.name.localeCompare(right.name) : left.type === 'dir' ? -1 : 1))
  }

  async read(userId: string, taskId: string, relative: string | undefined, offset = 1, limit = 2_000): Promise<{ text: string; totalLines: number; truncated: boolean }> {
    const file = await this.resolveReal(userId, taskId, relative)
    const info = await lstat(file)
    if (!info.isFile()) throw new Error('not a regular file')
    if (info.size > 4 * 1024 * 1024) throw new Error('file is larger than 4 MiB; use shell.run with head/tail')
    const content = await readFile(file, 'utf8')
    const lines = content.split('\n')
    const start = Math.max(1, Math.floor(offset)) - 1
    const take = Math.min(Math.max(1, Math.floor(limit)), 2_000)
    return {
      text: lines.slice(start, start + take).join('\n'),
      totalLines: lines.length,
      truncated: start + take < lines.length || start > 0,
    }
  }

  /**
   * Writes beside the verified parent and renames onto the lexical name, so a
   * symlink at the destination is replaced instead of followed onto the host.
   */
  async #writeThrough(baseReal: string, file: string, content: string | Uint8Array): Promise<void> {
    const parent = path.dirname(file)
    await mkdir(parent, { recursive: true, mode: 0o777 })
    const parentReal = await realpath(parent)
    assertInside(parentReal, baseReal)
    // The process umask is 077; the sandbox runs as another uid and must read
    // what the model wrote, so open the new path up explicitly.
    for (let dir = parentReal; dir.startsWith(`${baseReal}${path.sep}`); dir = path.dirname(dir)) {
      await chmod(dir, 0o777).catch(() => undefined)
    }
    const name = path.basename(file)
    const temp = path.join(parentReal, `.${name}.${randomUUID()}.part`)
    try {
      await writeFile(temp, content, { mode: 0o666 })
      await rename(temp, path.join(parentReal, name))
      await chmod(path.join(parentReal, name), 0o666)
    } finally {
      await rm(temp, { force: true })
    }
  }

  async write(userId: string, taskId: string, relative: string, content: string): Promise<number> {
    const baseReal = await realpath(this.task(userId, taskId))
    await this.#writeThrough(baseReal, this.resolve(userId, taskId, relative), content)
    return Buffer.byteLength(content)
  }

  async writeBuffer(userId: string, taskId: string, relative: string, content: Uint8Array): Promise<number> {
    const baseReal = await realpath(this.task(userId, taskId))
    await this.#writeThrough(baseReal, this.resolve(userId, taskId, relative), content)
    return content.byteLength
  }

  async edit(userId: string, taskId: string, relative: string, oldText: string, newText: string): Promise<number> {
    const file = await this.resolveReal(userId, taskId, relative)
    const content = await readFile(file, 'utf8').catch(() => {
      throw new Error(`file does not exist: ${relative}`)
    })
    const first = content.indexOf(oldText)
    if (first < 0) throw new Error('oldText not found')
    if (content.indexOf(oldText, first + 1) >= 0) throw new Error('oldText is ambiguous; include more context')
    const next = content.slice(0, first) + newText + content.slice(first + oldText.length)
    const baseReal = await realpath(this.task(userId, taskId))
    await this.#writeThrough(baseReal, this.resolve(userId, taskId, relative), next)
    return next.length
  }

  async remove(userId: string, taskId: string, relative: string): Promise<void> {
    const target = this.resolve(userId, taskId, relative)
    const trash = this.resolve(userId, taskId, '.trash')
    await mkdir(trash, { recursive: true, mode: 0o777 })
    await rename(target, path.join(trash, `${Date.now()}-${path.basename(target)}`))
  }

  /** Reflink copy of a regular workspace file into the immutable deliverable tree. */
  async deliver(userId: string, taskId: string, relative: string, name: string): Promise<{ path: string; size: number }> {
    const source = await this.resolveReal(userId, taskId, relative)
    const info = await lstat(source)
    if (!info.isFile()) throw new Error('deliverables must be regular files')
    const dir = this.deliverable(taskId)
    await mkdir(dir, { recursive: true, mode: 0o777 })
    const safeName = safeFilename(name, 'file')
    const target = path.join(dir, `${Date.now()}-${safeName}`)
    const taskRoot = await openRoot(this.task(userId, taskId))
    try {
      const inner = relativeInside(taskRoot.real, source)
      if (inner === null) throw new Error('deliverable escapes task')
      const from = await openBeneath(taskRoot.dir, inner, constants.O_RDONLY | constants.O_NONBLOCK)
      try {
        if (!(await from.stat()).isFile()) throw new Error('deliverables must be regular files')
        const to = await openFile(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o444)
        try {
          await pipeline(from.createReadStream(), to.createWriteStream())
        } finally {
          await to.close().catch(() => undefined)
        }
      } finally {
        await from.close().catch(() => undefined)
      }
    } finally {
      await taskRoot.dir.close().catch(() => undefined)
    }
    return { path: target, size: info.size }
  }

  async removeDeliverable(file: string): Promise<void> {
    await rm(file, { force: true })
  }
}
