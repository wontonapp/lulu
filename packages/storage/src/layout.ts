import { randomBytes } from 'node:crypto'
import { chmod, copyFile, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import type { MountSpec, SharedGrant, SharedMode, SharedSpace, StorageSettings } from './types.js'

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const SHARED_NAME_RE = /^[a-z0-9][a-z0-9-]{0,40}$/

export type StorageErrorCode =
  | 'internal'
  | 'invalid_input'
  | 'not_found'
  | 'conflict'
  | 'forbidden'
  | 'escape'
  | 'quota_exceeded'

export class StorageError extends Error {
  readonly code: StorageErrorCode
  readonly status: number

  constructor(code: StorageErrorCode, message: string, status?: number) {
    super(message)
    this.code = code
    this.status = status ?? STATUS[code]
  }
}

const STATUS: Record<StorageErrorCode, number> = {
  internal: 500,
  invalid_input: 400,
  not_found: 404,
  forbidden: 403,
  conflict: 409,
  escape: 400,
  quota_exceeded: 429,
}


export const DEFAULT_SETTINGS: Omit<StorageSettings, 'root'> = {
  userQuotaBytes: 20 * 1024 * 1024 * 1024,
  versionRetention: 20,
  trashRetentionDays: 30,
  // Containers run as uid 10001, the API as the host user; the other side must
  // be able to read and replace either one, so both trees are group/other wide.
  fileMode: 0o666,
  dirMode: 0o777,
}

export function cleanId(value: string, label: string): string {
  const trimmed = value.trim()
  if (!ID_RE.test(trimmed)) throw new StorageError('invalid_input', `${label} "${value}" is not a valid id`)
  return trimmed
}

export function cleanSharedName(value: string): string {
  const trimmed = value.trim()
  if (!SHARED_NAME_RE.test(trimmed)) {
    throw new StorageError('invalid_input', `shared space "${value}" must match ${SHARED_NAME_RE.source}`)
  }
  return trimmed
}

/**
 * Strips leading slashes and rejects NUL, backslashes and `..` segments before
 * touching disk; the realpath pass in {@link Storage.resolve} is the real gate.
 */
export function cleanRel(raw: string | undefined, fallback = ''): string {
  const value = (raw ?? fallback).trim()
  if (value.includes('\0') || value.includes('\\')) throw new StorageError('invalid_input', 'path contains NUL or backslash')
  const segments = value.split('/').filter((segment) => segment !== '' && segment !== '.')
  if (segments.includes('..')) throw new StorageError('escape', 'path escapes its root')
  return segments.join('/')
}

/** Copies `source` into `target` without replacing anything already there. */
async function mergeDir(source: string, target: string): Promise<void> {
  await mkdir(target, { recursive: true })
  const entries = await readdir(source, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const entry of entries) {
    const from = path.join(source, entry.name)
    const to = path.join(target, entry.name)
    if (entry.isDirectory()) {
      await mergeDir(from, to)
    } else if (entry.isFile()) {
      await copyFile(from, to, 1).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
    }
  }
}

async function exists(target: string): Promise<boolean> {
  return stat(target).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    },
  )
}

/**
 * Every durable tree. Nothing here knows about sandboxes: callers pass ids and
 * get host paths or mount specs, so a recreated container picks the same files
 * back up.
 */
export class Storage {
  readonly settings: StorageSettings
  #rootReal: string | undefined
  #grants: Map<string, SharedSpace> | undefined
  #owners: Map<string, string> | undefined

  constructor(settings: Pick<StorageSettings, 'root'> & Partial<StorageSettings>) {
    this.settings = { ...DEFAULT_SETTINGS, ...settings }
  }

  get root(): string {
    if (!this.#rootReal) throw new StorageError('internal', 'storage not initialised')
    return this.#rootReal
  }

  get metaDir(): string {
    return path.join(this.root, '.meta')
  }

  async init(): Promise<void> {
    await mkdir(this.settings.root, { recursive: true })
    this.#rootReal = await realpath(this.settings.root)
    for (const dir of ['users', 'shared', 'projects', 'deliverables', 'cobuild', '.cache']) {
      await this.#ensureDir(path.join(this.root, dir))
    }
    await this.#ensureMetaDir(this.metaDir)
    for (const dir of ['versions', 'trash', 'schedules']) {
      await this.#ensureMetaDir(path.join(this.metaRoot(), dir))
    }
  }

  /** 0700 metadata: UMask=0000 on the API unit must not open it up. */
  async #ensureMetaDir(target: string): Promise<string> {
    await mkdir(target, { recursive: true })
    await chmod(target, 0o700).catch(() => undefined)
    return target
  }

  async #ensureDir(target: string): Promise<string> {
    await mkdir(target, { recursive: true })
    await rm(target, { recursive: false, force: true }).catch(() => undefined)
    const mode = (await stat(target)).isDirectory() ? this.settings.dirMode : this.settings.fileMode
    await chmod(target, mode).catch(() => undefined)
    return target
  }

  userRoot(userId: string): string {
    return path.join(this.root, 'users', cleanId(userId, 'userId'))
  }

  home(userId: string): string {
    return path.join(this.userRoot(userId), 'home')
  }

  tasksRoot(userId: string): string {
    return path.join(this.userRoot(userId), 'tasks')
  }

  task(userId: string, taskId: string): string {
    return path.join(this.tasksRoot(userId), cleanId(taskId, 'taskId'))
  }

  /** API-only metadata lives outside the sandbox-mounted user tree. */
  metaRoot(): string {
    return path.join(this.root, '.meta')
  }

  versions(userId: string, taskId: string): string {
    return path.join(this.metaRoot(), 'versions', cleanId(userId, 'userId'), cleanId(taskId, 'taskId'))
  }

  trash(userId: string, taskId: string): string {
    return path.join(this.metaRoot(), 'trash', cleanId(userId, 'userId'), cleanId(taskId, 'taskId'))
  }

  scheduleRoot(): string {
    return path.join(this.metaRoot(), 'schedules')
  }

  deliverable(taskId: string): string {
    return path.join(this.root, 'deliverables', cleanId(taskId, 'taskId'))
  }

  projectsRoot(): string {
    return path.join(this.root, 'projects')
  }

  project(projectId: string): string {
    return path.join(this.projectsRoot(), cleanId(projectId, 'projectId'))
  }

  cobuildRoot(): string {
    return path.join(this.root, 'cobuild')
  }

  cobuild(buildId: string): string {
    return path.join(this.cobuildRoot(), cleanId(buildId, 'buildId'))
  }

  /** The build template is a normal repository the API owns. */
  template(buildId: string): string {
    return path.join(this.cobuild(buildId), 'template')
  }

  worktrees(buildId: string): string {
    return path.join(this.cobuild(buildId), 'worktrees')
  }

  async createCobuild(buildId: string): Promise<string> {
    const dir = this.cobuild(buildId)
    for (const part of [dir, this.template(buildId), this.worktrees(buildId)]) await this.#ensureDir(part)
    return dir
  }

  /** Idempotent; project files are shared read-only into every project sandbox. */
  async createProject(projectId: string): Promise<string> {
    const dir = this.project(projectId)
    await this.#ensureDir(dir)
    return dir
  }

  sharedRoot(): string {
    return path.join(this.root, 'shared')
  }

  shared(space: string): string {
    return path.join(this.sharedRoot(), cleanSharedName(space))
  }

  async createUser(userId: string): Promise<void> {
    await this.#ensureDir(this.home(userId))
    await this.#ensureDir(this.tasksRoot(userId))
  }


  async #moveTaskDirs(fromId: string, toId: string, taskIds: string[]): Promise<void> {
    const from = this.userRoot(fromId)
    const to = this.userRoot(toId)
    await this.#ensureDir(this.tasksRoot(toId))
    for (const taskId of taskIds) {
      const cleanTask = cleanId(taskId, 'taskId')
      const source = path.join(from, 'tasks', cleanTask)
      if (!(await exists(source))) continue
      const target = path.join(to, 'tasks', cleanTask)
      if (await exists(target)) await mergeDir(source, target)
      else await rename(source, target)
      for (const meta of ['versions', 'trash']) {
        const fromMeta = path.join(this.metaRoot(), meta, fromId, cleanTask)
        if (!(await exists(fromMeta))) continue
        await this.#ensureMetaDir(path.join(this.metaRoot(), meta, toId))
        const toMeta = path.join(this.metaRoot(), meta, toId, cleanTask)
        if (await exists(toMeta)) await mergeDir(fromMeta, toMeta)
        else await rename(fromMeta, toMeta)
      }
      await this.registerTask(toId, cleanTask)
    }
  }

  async removeUser(userId: string): Promise<void> {
    // A settle snapshot can still be writing inside while this runs.
    const retry = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 } as const
    await Promise.all(['versions', 'trash', 'schedules'].map((meta) => rm(path.join(this.metaRoot(), meta, cleanId(userId, 'userId')), retry)))
    await rm(this.userRoot(userId), retry)
  }

  /** Idempotent: a resumed task keeps its workspace, a new id gets an empty one. */
  async createTask(userId: string, taskId: string): Promise<string> {
    await this.createUser(userId)
    const dir = this.task(userId, taskId)
    await this.#ensureDir(dir)
    await this.#ensureDir(path.join(dir, 'uploads'))
    await this.#ensureDir(path.join(dir, 'public'))
    await this.registerTask(userId, taskId)
    return dir
  }

  // --- task ownership index -------------------------------------------------

  #ownersPath(): string {
    return path.join(this.metaDir, 'task-owners.json')
  }

  async #loadOwners(): Promise<Map<string, string>> {
    if (this.#owners) return this.#owners
    const raw = await readFile(this.#ownersPath(), 'utf8').catch(() => '{}')
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>
    } catch {
      parsed = {}
    }
    this.#owners = new Map(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    )
    return this.#owners
  }

  async registerTask(userId: string, taskId: string): Promise<void> {
    const owners = await this.#loadOwners()
    const cleanUser = cleanId(userId, 'userId')
    const cleanTask = cleanId(taskId, 'taskId')
    if (owners.get(cleanTask) === cleanUser) return
    owners.set(cleanTask, cleanUser)
    await this.#writeOwners()
  }

  async #writeOwners(): Promise<void> {
    const owners = await this.#loadOwners()
    const body = Object.fromEntries([...owners.entries()].sort(([a], [b]) => a.localeCompare(b)))
    // Concurrent tasks in this process must not share the temporary name.
    const tmp = `${this.#ownersPath()}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    await writeFile(tmp, `${JSON.stringify(body, null, 2)}\n`)
    await rename(tmp, this.#ownersPath())
  }

  /** Falls back to a scan so tasks created before the index still resolve. */
  async ownerOf(taskId: string): Promise<string | null> {
    const cleanTask = cleanId(taskId, 'taskId')
    const indexed = (await this.#loadOwners()).get(cleanTask)
    if (indexed) return indexed
    const users = await readdir(path.join(this.root, 'users')).catch(() => [] as string[])
    for (const user of users) {
      if (await exists(path.join(this.root, 'users', user, 'tasks', cleanTask))) {
        await this.registerTask(user, cleanTask).catch(() => undefined)
        return user
      }
    }
    return null
  }

  // --- shared spaces --------------------------------------------------------

  #grantsPath(): string {
    return path.join(this.metaDir, 'shared-grants.json')
  }

  async #loadGrants(): Promise<Map<string, SharedSpace>> {
    if (this.#grants) return this.#grants
    const raw = await readFile(this.#grantsPath(), 'utf8').catch(() => '{}')
    let parsed: Record<string, { grants?: unknown; createdAt?: unknown }>
    try {
      parsed = JSON.parse(raw) as typeof parsed
    } catch {
      parsed = {}
    }
    const map = new Map<string, SharedSpace>()
    for (const [name, value] of Object.entries(parsed)) {
      const grants = Array.isArray(value?.grants)
        ? value.grants.filter(
            (grant): grant is SharedGrant =>
              typeof grant === 'object' &&
              grant !== null &&
              typeof (grant as SharedGrant).userId === 'string' &&
              ((grant as SharedGrant).mode === 'ro' || (grant as SharedGrant).mode === 'rw'),
          )
        : []
      map.set(name, { name, grants, createdAt: typeof value?.createdAt === 'string' ? value.createdAt : new Date().toISOString() })
    }
    this.#grants = map
    return map
  }

  async #writeGrants(): Promise<void> {
    const grants = await this.#loadGrants()
    const body = Object.fromEntries([...grants.entries()].sort(([a], [b]) => a.localeCompare(b)))
    const tmp = `${this.#grantsPath()}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    await writeFile(tmp, `${JSON.stringify(body, null, 2)}\n`)
    await rename(tmp, this.#grantsPath())
  }

  async createShared(name: string, grants: SharedGrant[]): Promise<SharedSpace> {
    const clean = cleanSharedName(name)
    const map = await this.#loadGrants()
    if (map.has(clean)) throw new StorageError('conflict', `shared space "${clean}" exists`)
    const space: SharedSpace = {
      name: clean,
      grants: grants.map((grant) => ({ userId: cleanId(grant.userId, 'userId'), mode: grant.mode })),
      createdAt: new Date().toISOString(),
    }
    await this.#ensureDir(this.shared(clean))
    map.set(clean, space)
    await this.#writeGrants()
    return space
  }

  async setSharedGrants(name: string, grants: SharedGrant[]): Promise<SharedSpace> {
    const clean = cleanSharedName(name)
    const map = await this.#loadGrants()
    const space = map.get(clean)
    if (!space) throw new StorageError('not_found', `shared space "${clean}" does not exist`)
    space.grants = grants.map((grant) => ({ userId: cleanId(grant.userId, 'userId'), mode: grant.mode }))
    await this.#writeGrants()
    return space
  }

  async removeShared(name: string): Promise<void> {
    const clean = cleanSharedName(name)
    const map = await this.#loadGrants()
    map.delete(clean)
    await this.#writeGrants()
    await rm(this.shared(clean), { recursive: true, force: true })
  }

  async sharedSpaces(userId?: string): Promise<SharedSpace[]> {
    const all = [...(await this.#loadGrants()).values()]
    const visible = userId === undefined ? all : all.filter((space) => space.grants.some((grant) => grant.userId === userId))
    return visible.sort((a, b) => a.name.localeCompare(b.name))
  }

  async sharedMode(name: string, userId: string): Promise<SharedMode | null> {
    const space = (await this.#loadGrants()).get(cleanSharedName(name))
    if (!space) return null
    return space.grants.find((grant) => grant.userId === userId)?.mode ?? null
  }

  // --- resolution -----------------------------------------------------------

  /**
   * `base` must already be an absolute path inside the root. Returns the real
   * path, or throws `not_found` / `escape`. With `allowMissing` the deepest
   * existing ancestor is resolved and the rest is appended, so creates cannot
   * land behind a symlink that points outside.
   */
  async resolve(base: string, rel: string | undefined, options: { allowMissing?: boolean } = {}): Promise<string> {
    if (!path.isAbsolute(base)) throw new StorageError('invalid_input', 'base path must be absolute')
    const relClean = cleanRel(rel)
    const baseReal = await this.resolveExistingDir(base)
    const target = path.join(baseReal, relClean)

    let probe = target
    const tail: string[] = []
    for (;;) {
      try {
        const real = await realpath(probe)
        this.#assertInside(real, baseReal)
        return tail.length === 0 ? real : path.join(real, ...tail.reverse())
      } catch (error) {
        const failure = error as NodeJS.ErrnoException
        if (failure.code !== 'ENOENT') throw error
        if (!options.allowMissing) throw new StorageError('not_found', `"${relClean}" does not exist`)
        if (probe === baseReal) throw new StorageError('not_found', `"${relClean}" does not exist`)
        tail.push(path.basename(probe))
        probe = path.dirname(probe)
      }
    }
  }

  async resolveExistingDir(base: string): Promise<string> {
    const real = await realpath(base).catch(() => {
      throw new StorageError('not_found', `storage directory "${base}" does not exist`)
    })
    this.#assertInside(real, this.root)
    return real
  }

  #assertInside(candidate: string, base: string): void {
    const rel = path.relative(base, candidate)
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new StorageError('escape', `"${candidate}" escapes ${base}`)
    }
    const fromRoot = path.relative(this.root, candidate)
    if (fromRoot.startsWith('..') || path.isAbsolute(fromRoot)) {
      throw new StorageError('escape', `"${candidate}" escapes the storage root`)
    }
  }

  // --- mounts ---------------------------------------------------------------

  /**
   * Sandboxes run as uid 10001 while the API runs as the host user, so every
   * mounted tree is forced to the shared modes first; umask-dependent files
   * written by either side would otherwise lock the other one out.
   */
  async #fixTree(target: string): Promise<void> {
    const walk = async (dir: string): Promise<void> => {
      await chmod(dir, this.settings.dirMode).catch(() => undefined)
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const child = path.join(dir, entry.name)
        if (entry.isDirectory()) await walk(child)
        else await chmod(child, this.settings.fileMode).catch(() => undefined)
      }
    }
    await walk(target)
  }

  /** What a sandbox mounts: home rw, task rw, granted shared spaces, project ro. */
  async mounts(userId: string, taskId: string, projectId?: string | null): Promise<MountSpec[]> {
    await this.createTask(userId, taskId)
    const specs: MountSpec[] = [
      { hostPath: await this.resolveExistingDir(this.home(userId)), mountPath: '/home', mode: 'rw' },
      { hostPath: await this.resolveExistingDir(this.task(userId, taskId)), mountPath: '/task', mode: 'rw' },
    ]
    if (projectId) {
      const project = await this.createProject(projectId)
      specs.push({ hostPath: await this.resolveExistingDir(project), mountPath: '/project', mode: 'ro' })
    }
    for (const space of await this.sharedSpaces(userId)) {
      const mode = await this.sharedMode(space.name, userId)
      if (!mode) continue
      specs.push({
        hostPath: await this.resolveExistingDir(this.shared(space.name)),
        mountPath: `/shared/${space.name}`,
        mode,
      })
    }
    for (const spec of specs) await this.#fixTree(spec.hostPath)
    return specs
  }

  /** Both durable paths, resolved; the shape A1's tools import. */
  async paths(userId: string, taskId: string, projectId?: string | null): Promise<{ home: string; task: string; versions: string; mounts: MountSpec[] }> {
    await this.createTask(userId, taskId)
    return {
      home: await this.resolveExistingDir(this.home(userId)),
      task: await this.resolveExistingDir(this.task(userId, taskId)),
      versions: await this.resolveExistingDir(this.versions(userId, taskId)),
      mounts: await this.mounts(userId, taskId, projectId),
    }
  }
}
