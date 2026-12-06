import { randomUUID } from 'node:crypto'
import { constants, createReadStream, createWriteStream } from 'node:fs'
import type { Dirent } from 'node:fs'
import { appendFile, chmod, lstat, mkdir, mkdtemp, open, opendir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { FileHandle } from 'node:fs/promises'
import type { Readable } from 'node:stream'

import yazl from 'yazl'

import { copyTreeSafe } from './copy.js'
import { StorageError, cleanRel } from './layout.js'
import { openBeneath, openRoot, relativeInside } from './safe.js'
import type { DirEntry, StorageSettings } from './types.js'

export const HIDDEN_DIRS = ['.versions', '.trash']

const TEXT_EXT: Record<string, true> = {
  txt: true, md: true, markdown: true, mdx: true, json: true, jsonl: true, ndjson: true, yaml: true,
  yml: true, toml: true, ini: true, csv: true, tsv: true, ts: true, tsx: true, js: true, jsx: true,
  mjs: true, cjs: true, css: true, scss: true, html: true, htm: true, xml: true, svg: true, py: true,
  rb: true, go: true, rs: true, java: true, kt: true, c: true, h: true, cpp: true, hpp: true, sh: true,
  bash: true, zsh: true, sql: true, graphql: true, log: true, env: true, gitignore: true,
  dockerfile: true, conf: true, diff: true, patch: true,
}
const IMAGE_EXT: Record<string, true> = { png: true, jpg: true, jpeg: true, gif: true, webp: true, avif: true, bmp: true, ico: true, heic: true, heif: true }
const OFFICE_EXT: Record<string, true> = {
  doc: true, docx: true, xls: true, xlsx: true, ppt: true, pptx: true, odt: true, ods: true, odp: true, rtf: true,
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml', heic: 'image/heic', heif: 'image/heif',
  pdf: 'application/pdf', zip: 'application/zip', gz: 'application/gzip', tar: 'application/x-tar',
  mp3: 'audio/mpeg', mp4: 'video/mp4', webm: 'video/webm', wav: 'audio/wav',
  txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', csv: 'text/csv; charset=utf-8',
  json: 'application/json; charset=utf-8', html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', ts: 'text/plain; charset=utf-8',
}

const TEXT_PREVIEW_BYTES = 2 * 1024 * 1024
const SORT_KEYS = ['name', 'mtime', 'size'] as const
export type SortKey = (typeof SORT_KEYS)[number]

export function extOf(name: string): string {
  const base = name.toLowerCase()
  if (base === 'dockerfile' || base === '.gitignore' || base === '.env') return base.replace(/^\./, '')
  const dot = base.lastIndexOf('.')
  return dot < 0 ? '' : base.slice(dot + 1)
}

export function mimeOf(name: string): string {
  return MIME[extOf(name)] ?? 'application/octet-stream'
}

/** Keeps letters, numbers, common punctuation and emoji; replaces the rest. */
export function safeFilename(name: string, fallback = 'upload'): string {
  const cleaned = path.basename(name).replace(/[^\p{L}\p{N}._@+()\- \p{Extended_Pictographic}\u200D\uFE0F]+/gu, '_').slice(0, 180)
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return fallback
  return cleaned
}

export type PreviewKind = 'text' | 'image' | 'pdf' | 'office' | 'binary'

export function previewKind(name: string): PreviewKind {
  const ext = extOf(name)
  if (OFFICE_EXT[ext]) return 'office'
  if (ext === 'pdf') return 'pdf'
  if (IMAGE_EXT[ext]) return 'image'
  if (TEXT_EXT[ext]) return 'text'
  return 'binary'
}

async function chmodFile(target: string, mode: number): Promise<void> {
  await chmod(target, mode).catch(() => undefined)
}

export interface ListOptions {
  showHidden?: boolean
  sort?: SortKey
  direction?: 'asc' | 'desc'
  cursor?: string
  limit?: number
}

/** One page of a directory; cursors are the last name of the previous page. */
/** Opens the parent of `target` beneath `base`; loose symlinks are rejected. */
async function openParent(base: string, target: string): Promise<{ at: (name: string) => string; close: () => Promise<void> }> {
  const rel = relativeInside(base, target)
  if (!rel) {
    const parent = await openRoot(path.dirname(base))
    return { at: (child) => `/proc/self/fd/${parent.dir.fd}/${child}`, close: async () => { await parent.dir.close().catch(() => undefined) } }
  }
  const parts = rel.split('/')
  const name = parts.pop()!
  const root = await openRoot(base)
  try {
    let parent = root.dir
    for (const part of parts) {
      const at = `/proc/self/fd/${parent.fd}/${part}`
      try {
        const next = await open(at, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
        if (parent !== root.dir) await parent.close().catch(() => undefined)
        parent = next
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        await mkdir(at, { mode: 0o777 })
        const next = await open(at, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
        if (parent !== root.dir) await parent.close().catch(() => undefined)
        parent = next
      }
    }
    return {
      at: (child) => `/proc/self/fd/${parent.fd}/${child}`,
      close: async () => {
        if (parent !== root.dir) await parent.close().catch(() => undefined)
        await root.dir.close().catch(() => undefined)
      },
    }
  } catch (error) {
    await root.dir.close().catch(() => undefined)
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ELOOP' || code === 'ENOTDIR') throw new StorageError('escape', 'path crosses a symlink')
    throw error
  }
}

async function withParent<T>(base: string, target: string, work: (at: (name: string) => string) => Promise<T>): Promise<T> {
  const parent = await openParent(base, target)
  try {
    return await work(parent.at)
  } finally {
    await parent.close()
  }
}

export async function listDir(
  base: string,
  dir: string,
  options: ListOptions,
): Promise<{ entries: DirEntry[]; nextCursor: string | null }> {
  const opened = await openRoot(dir)
  const dirents = await opendir(`/proc/self/fd/${opened.dir.fd}`).then(async (listing) => { const all: Dirent[] = []; for await (const entry of listing) all.push(entry); return all }, async (error) => { await opened.dir.close(); throw error })
  await opened.dir.close()
  const rows: DirEntry[] = []
  for (const dirent of dirents) {
    if (!options.showHidden && dirent.name.startsWith('.')) continue
    if (dirent.name.endsWith('.part')) continue
    const absolute = path.join(dir, dirent.name)
    const info = await stat(absolute).catch(() => null)
    if (!info) continue
    rows.push({
      name: dirent.name,
      path: path.relative(base, absolute).split(path.sep).join('/'),
      type: dirent.isSymbolicLink() ? 'symlink' : dirent.isDirectory() ? 'dir' : 'file',
      size: info.size,
      mtime: info.mtime.toISOString(),
    })
  }
  const key = options.sort ?? 'name'
  const sign = options.direction === 'desc' ? -1 : 1
  rows.sort((left, right) => {
    if (left.type === 'dir' && right.type !== 'dir') return -1
    if (right.type === 'dir' && left.type !== 'dir') return 1
    const a = key === 'name' ? left.name.toLowerCase() : String(left[key])
    const b = key === 'name' ? right.name.toLowerCase() : String(right[key])
    return a < b ? -sign : a > b ? sign : 0
  })
  const start = options.cursor ? rows.findIndex((row) => row.name === options.cursor) + 1 : 0
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 500)
  const page = rows.slice(start, start + limit)
  const next = start + limit < rows.length ? (page.at(-1)?.name ?? null) : null
  return { entries: page, nextCursor: next }
}

export async function searchFiles(base: string, query: string, limit = 200): Promise<DirEntry[]> {
  const needle = query.toLowerCase()
  const out: DirEntry[] = []
  const walk = async (dir: string): Promise<void> => {
    if (out.length >= limit) return
    const dirents = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const dirent of dirents) {
      if (out.length >= limit) return
      if (dirent.name === '.versions' || dirent.name === '.trash' || dirent.name.endsWith('.part')) continue
      const absolute = path.join(dir, dirent.name)
      if (dirent.isDirectory()) {
        await walk(absolute)
        continue
      }
      if (!dirent.name.toLowerCase().includes(needle)) continue
      const info = await stat(absolute).catch(() => null)
      if (!info) continue
      out.push({
        name: dirent.name,
        path: path.relative(base, absolute).split(path.sep).join('/'),
        type: 'file',
        size: info.size,
        mtime: info.mtime.toISOString(),
      })
    }
  }
  await walk(base)
  return out
}

export async function readText(base: string, target: string, maxBytes = TEXT_PREVIEW_BYTES): Promise<{ text: string; truncated: boolean; bytes: number }> {
  const parent = await openParent(base, target)
  const handle = await open(parent.at(path.basename(target)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).finally(() => parent.close())
  const info = await handle.stat()
  if (!info.isFile()) { await handle.close(); throw new StorageError('invalid_input', 'not a file') }
  try {
    const length = Math.min(info.size, maxBytes)
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, 0)
    return { text: buffer.toString('utf8'), truncated: info.size > maxBytes, bytes: info.size }
  } finally {
    await handle.close()
  }
}

/** Streams one upload chunk-chain to a temp name, then atomically replaces. */
export async function writeFileAtomic(
  base: string,
  target: string,
  source: Readable,
  settings: Pick<StorageSettings, 'fileMode'>,
  onBytes?: (delta: number) => void,
): Promise<{ bytes: number }> {
  let bytes = 0
  return withParent(base, target, async (at) => {
    const temp = at(`${path.basename(target)}.${process.pid}.${Date.now()}.part`)
    await pipeline(
      source,
      async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          bytes += chunk.length
          onBytes?.(chunk.length)
          yield chunk
        }
      },
      createWriteStream(temp),
    )
    await chmodFile(temp, settings.fileMode)
    await rename(temp, at(path.basename(target)))
    return { bytes }
  })
}

export async function writeTextFile(base: string, target: string, content: string, settings: Pick<StorageSettings, 'fileMode'>): Promise<{ bytes: number }> {
  return withParent(base, target, async (at) => {
    const temp = at(`${path.basename(target)}.${process.pid}.${Date.now()}.part`)
    await writeFile(temp, content)
    await chmodFile(temp, settings.fileMode)
    await rename(temp, at(path.basename(target)))
    return { bytes: Buffer.byteLength(content) }
  })
}

export async function makeDir(base: string, target: string, settings: Pick<StorageSettings, 'dirMode'>): Promise<void> {
  return withParent(base, target, async (at) => {
    await mkdir(at(path.basename(target)), { recursive: true })
    await chmodFile(at(path.basename(target)), settings.dirMode)
  })
}

export async function renameEntry(base: string, from: string, to: string, overwrite: boolean): Promise<void> {
  const source = await openParent(base, from)
  const target = await openParent(base, to)
  try {
    const at = target.at(path.basename(to))
    if (!overwrite && (await stat(at).then(() => true, () => false))) {
      throw new StorageError('conflict', `"${path.basename(to)}" already exists`)
    }
    await rename(source.at(path.basename(from)), at)
  } finally {
    await source.close()
    await target.close()
  }
}

export interface TrashEntry {
  id: string
  name: string
  path: string
  deletedAt: string
}

function trashIndex(trashDir: string): string {
  return path.join(trashDir, '.index.jsonl')
}

/** Moves the entry under `.trash/` and remembers where it came from. */
export async function trashEntry(taskDir: string, trashDir: string, target: string): Promise<TrashEntry> {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const name = path.basename(target)
  const stash = path.join(trashDir, `${id}-${name}`)
  await mkdir(trashDir, { recursive: true })
  await chmod(trashDir, 0o700).catch(() => undefined)
  await withParent(taskDir, target, async (at) => {
    await rename(at(path.basename(target)), stash)
  })
  const entry: TrashEntry = {
    id,
    name,
    path: path.relative(taskDir, target).split(path.sep).join('/'),
    deletedAt: new Date().toISOString(),
  }
  await appendFile(trashIndex(trashDir), `${JSON.stringify(entry)}\n`)
  return entry
}

const TRASH_ID = /^\d{13}-[a-z0-9]{1,8}$/

interface TrashRow extends TrashEntry {
  bad?: boolean
}

function readTrash(raw: string): TrashRow[] {
  const out: TrashRow[] = []
  for (const line of raw.split('\n')) {
    if (!line) continue
    try {
      const value = JSON.parse(line) as Partial<TrashEntry>
      if (
        typeof value.id !== 'string' || !TRASH_ID.test(value.id) ||
        typeof value.name !== 'string' || value.name === '' || value.name.includes('/') || value.name.includes('\\') ||
        typeof value.path !== 'string' || value.path === '' || typeof value.deletedAt !== 'string'
      ) {
        out.push({ ...(value as TrashEntry), bad: true })
        continue
      }
      out.push(value as TrashEntry)
    } catch {
      // A broken line is skipped, the rest of the index still works.
    }
  }
  return out.reverse()
}

export async function listTrash(trashDir: string): Promise<TrashEntry[]> {
  const raw = await readFile(trashIndex(trashDir), 'utf8').catch(() => '')
  return readTrash(raw).filter((entry) => !entry.bad).map(({ bad: _bad, ...entry }) => entry)
}

export async function restoreTrash(taskDir: string, trashDir: string, id: string): Promise<TrashEntry> {
  if (!TRASH_ID.test(id)) throw new StorageError('invalid_input', 'bad trash id')
  const entries = await listTrash(trashDir)
  const entry = entries.find((candidate) => candidate.id === id)
  if (!entry) throw new StorageError('not_found', 'trash entry not found')
  const stash = path.join(trashDir, `${entry.id}-${entry.name}`)
  let rel: string
  try {
    rel = cleanRel(entry.path)
  } catch {
    throw new StorageError('escape', 'trash path escapes task')
  }
  if (rel === '') throw new StorageError('escape', 'trash path escapes task')
  const parts = rel.split('/')
  const name = parts.pop()!
  const root = await openRoot(taskDir)
  let parent = root.dir
  let own = false
  try {
    if (parts.length > 0) {
      parent = await openBeneath(root.dir, parts.join('/'), constants.O_RDONLY | constants.O_DIRECTORY)
      own = true
    }
    const at = (suffix: string): string => `/proc/self/fd/${parent.fd}/${suffix}`
    let unique = name
    for (let n = 2; await stat(at(unique)).then(() => true, () => false); n += 1) unique = `${name} (${n})`
    await rename(stash, at(unique))
    return { ...entry, path: [...parts, unique].join('/') }
  } catch (error) {
    if (error instanceof StorageError) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ELOOP' || code === 'ENOTDIR') throw new StorageError('escape', 'trash path crosses a symlink')
    throw error
  } finally {
    if (own) await parent.close().catch(() => undefined)
    await root.dir.close().catch(() => undefined)
  }
}

export async function purgeTrash(trashDir: string, olderThanDays: number): Promise<number> {
  await mkdir(trashDir, { recursive: true })
  const entries = readTrash(await readFile(trashIndex(trashDir), 'utf8').catch(() => ''))
  const cutoff = Date.now() - olderThanDays * 24 * 60 * 60 * 1000
  const keep: TrashEntry[] = []
  let purged = 0
  for (const entry of entries) {
    if (entry.bad) continue
    const deleted = Date.parse(entry.deletedAt)
    if (Number.isNaN(deleted)) continue
    if (deleted >= cutoff) {
      keep.push(entry)
      continue
    }
    await rm(path.join(trashDir, `${entry.id}-${entry.name}`), { recursive: true, force: true })
    purged += 1
  }
  const rewritten = keep.reverse().map((entry) => `${JSON.stringify(entry)}\n`).join('')
  await writeFile(trashIndex(trashDir), rewritten)
  return purged
}

/** Streams a zip of `target` (a file or a directory tree) for download. */
/**
 * Adds one regular file without following a symlink: open O_NOFOLLOW, fstat the
 * handle, then read from that same handle. A link swapped in after traversal
 * fails to open instead of leaking its target into the zip.
 */
export async function addFileSafe(zip: yazl.ZipFile, absolute: string, name: string, mtime?: Date): Promise<boolean> {
  let handle
  try {
    handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch {
    return false
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) return false
    const read = handle.createReadStream()
    // yazl pipes read streams without listening for their errors; surface them
    // as zip errors so the HTTP stream fails instead of the process.
    read.on('error', (error) => zip.emit('error', error))
    zip.addReadStream(read, name, {
      mtime: mtime ?? info.mtime,
      compress: info.size <= 8 * 1024 * 1024,
    })
    return true
  } finally {
    // The read stream keeps the handle alive; a failed add must not leak it.
    if (!zip.outputStream.readable) await handle.close().catch(() => undefined)
  }
}

/**
 * Zips a directory or one regular file. The tree is first copied through
 * pinned handles into a staging dir, so the zip does not have to keep one fd
 * per file open and cannot read through a swapped link later.
 */
export async function zipStream(base: string, target: string): Promise<Readable> {
  const root = await openRoot(base)
  let rel: string | null
  let top: FileHandle | undefined
  let staging = ''
  try {
    rel = relativeInside(root.real, target)
    if (rel === null && path.resolve(target) === path.resolve(base)) {
      top = root.dir
    } else {
      if (rel === null) throw new StorageError('escape', 'target escapes base')
      top = await openBeneath(root.dir, rel, constants.O_RDONLY | constants.O_NONBLOCK)
    }
    const opened = top
    const info = await opened.stat()
    staging = await mkdtemp(path.join(tmpdir(), 'atelier-zip-'))
    const zip = new yazl.ZipFile()
    const output = zip.outputStream as Readable
    const cleanup = (): void => void rm(staging, { recursive: true, force: true }).catch(() => undefined)
    output.on('close', cleanup)
    output.on('error', cleanup)
    zip.on('error', (error) => output.destroy(error))
    if (info.isDirectory()) {
      const skipped: string[] = []
      await copyTreeSafe(`/proc/self/fd/${opened.fd}`, path.join(staging, 'tree'), {
        dirMode: 0o700,
        fileMode: 0o600,
        onSkip: (absolute) => skipped.push(absolute.replace(`/proc/self/fd/${opened.fd}/`, '')),
      })
      if (skipped.length > 0) await writeFile(path.join(staging, 'tree', '链接未打包.txt'), `${skipped.join('\n')}\n`)
      await addTree(zip, path.join(staging, 'tree'), '')
    } else if (info.isFile()) {
      const file = path.join(staging, path.basename(target))
      await pipeline(opened.createReadStream({ autoClose: false }), createWriteStream(file))
      zip.addFile(file, path.basename(target))
    } else {
      zip.end()
      return output
    }
    zip.end()
    return output
  } finally {
    if (top) await top.close().catch(() => undefined)
    if (top !== root.dir) await root.dir.close().catch(() => undefined)
  }
}

async function addTree(zip: yazl.ZipFile, dir: string, prefix: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) await addTree(zip, path.join(dir, entry.name), name)
    else if (entry.isFile()) zip.addFile(path.join(dir, entry.name), name)
  }
}


export function readStream(target: string): Readable {
  return createReadStream(target)
}

export function cleanListPath(raw: string | undefined): string {
  return cleanRel(raw)
}
