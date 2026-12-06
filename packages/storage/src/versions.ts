import { chmod, lstat, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { copyTreeSafe, mirrorTree } from './copy.js'
import { StorageError } from './layout.js'
import type { VersionInfo } from './types.js'

const run = promisify(execFile)
const META_DIR = '.meta'
const SNAPSHOT_EXCLUDE = ['.versions', '.trash', '.git', '.cobuild-check']

interface VersionMeta extends VersionInfo {
  reason: string
}

function versionDir(versionsRoot: string, n: number): string {
  return path.join(versionsRoot, String(n))
}

function metaPath(versionsRoot: string, n: number): string {
  return path.join(versionsRoot, META_DIR, `${n}.json`)
}

export async function listVersions(versionsRoot: string): Promise<VersionInfo[]> {
  const names = await readdir(versionsRoot).catch(() => [] as string[])
  const out: VersionInfo[] = []
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    const meta = await readFile(metaPath(versionsRoot, Number(name)), 'utf8').catch(() => null)
    if (!meta) continue
    out.push(JSON.parse(meta) as VersionInfo)
  }
  return out.sort((left, right) => right.n - left.n)
}

/** Versions are plain reflink copies; unsupported filesystems record `reflink: false`. */
async function cloneTree(source: string, dest: string, options: SnapshotterOptions): Promise<boolean> {
  return copyTreeSafe(source, dest, {
    exclude: SNAPSHOT_EXCLUDE,
    dirMode: 0o700,
    fileMode: 0o600,
  })
}

async function treeBytes(target: string): Promise<number> {
  const { stdout } = await run('du', ['-sb', '--apparent-size', target], { maxBuffer: 1024 * 1024 })
  return Number.parseInt(stdout.split('\t')[0] ?? '0', 10) || 0
}

export interface SnapshotterOptions {
  dirMode: number
  fileMode: number
  retention: number
}

const locks = new Map<string, Promise<unknown>>()

function serialise<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(work)
  locks.set(key, next)
  return next.finally(() => {
    if (locks.get(key) === next) locks.delete(key)
  })
}

/** Writes one version of the task tree and prunes the oldest beyond retention. */
export async function snapshotTask(
  taskDir: string,
  versionsRoot: string,
  reason: string,
  options: SnapshotterOptions,
): Promise<VersionInfo> {
  return serialise(taskDir, async () => {
    const names = await readdir(versionsRoot).catch(() => [] as string[])
    const next = names.filter((name) => /^\d+$/.test(name)).reduce((max, name) => Math.max(max, Number(name)), 0) + 1
    const dest = versionDir(versionsRoot, next)
    await mkdir(dest, { recursive: true })
    await chmod(versionsRoot, 0o700).catch(() => undefined)
    await chmod(dest, 0o700).catch(() => undefined)
    const reflink = await cloneTree(taskDir, dest, options)
    const info: VersionMeta = {
      n: next,
      createdAt: new Date().toISOString(),
      reason,
      reflink,
      bytes: await treeBytes(dest),
    }
    await mkdir(path.join(versionsRoot, META_DIR), { recursive: true })
    await writeFile(metaPath(versionsRoot, next), `${JSON.stringify(info)}\n`)
    const all = await listVersions(versionsRoot)
    for (const stale of all.slice(options.retention)) {
      await rm(versionDir(versionsRoot, stale.n), { recursive: true, force: true })
      await rm(metaPath(versionsRoot, stale.n), { force: true })
    }
    return info
  })
}

/** Restores `n` after first snapshotting whatever is live right now. */
export async function restoreVersion(
  taskDir: string,
  versionsRoot: string,
  n: number,
  options: SnapshotterOptions,
): Promise<VersionInfo> {
  const source = versionDir(versionsRoot, n)
  const info = await lstat(source).catch(() => null)
  if (!info?.isDirectory()) throw new StorageError('not_found', `version ${n} does not exist`)
  await snapshotTask(taskDir, versionsRoot, `before-restore-${n}`, options)
  await mirrorTree(source, taskDir, {
    exclude: SNAPSHOT_EXCLUDE,
    dirMode: 0o700,
    fileMode: 0o600,
  })
  return JSON.parse(await readFile(metaPath(versionsRoot, n), 'utf8')) as VersionInfo
}

export async function readVersionFile(versionsRoot: string, n: number, rel: string): Promise<string> {
  const target = path.join(versionDir(versionsRoot, n), rel)
  return target
}
