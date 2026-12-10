import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { chmod, mkdir, readdir, realpath, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type {
  AcquireRequest,
  AcquireResponse,
  MountView,
  Needs,
  SandboxStats,
  SandboxView,
  StatsResponse,
  Tier,
} from '@atelier/sandbox'
import { DEFAULTS } from '@atelier/sandbox'
import { cleanId, Storage } from '@atelier/storage'

import type { SandboxdConfig } from './config.js'
import { DockerBox } from './docker.js'
import type { InstallEndpoint } from './install.js'
import { ContainerExec, ExecCancelled, type ExecHandle, type ExecOptions } from './exec.js'
import { L0Sandbox, classify } from './l0.js'

function id(value: string, label: string): string {
  try {
    return cleanId(value, label)
  } catch (error) {
    throw new CapacityError((error as Error).message)
  }
}

export class CapacityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CapacityError'
  }
}

export class NotFoundError extends Error {}

interface Entry {
  taskId: string
  userId: string
  tier: Tier
  sandboxId: string
  cpu: number
  memoryMb: number
  createdAt: number
  lastUsedAt: number
  state: 'starting' | 'ready' | 'running' | 'paused'
  containerId?: string
  previewPort?: number
  cdpPort?: number
  /** Bridge IP; Docker cannot publish ports on an internal network. */
  host?: string
  /** Open CDP relay connections (proxy, screencast); > 0 blocks idle reclamation. */
  activeCdp: number
  warm: boolean
  /** Host staging dir of a warm container; its symlinks are re-pointed on claim. */
  slot?: string
  l0?: L0Sandbox
  /** Host-side install broker for this container. */
  install?: InstallEndpoint
  /** Project mounted at acquire time; membership can change between turns. */
  projectId?: string
  pauseTimer?: NodeJS.Timeout
  destroyTimer?: NodeJS.Timeout
  rebuilt: boolean
}

interface Waiter {
  request: Required<Pick<AcquireRequest, 'taskId' | 'userId' | 'tier' | 'waitMs'>> & { needs: Needs; purpose?: string; projectId?: string }
  resolve: (response: AcquireResponse) => void
  reject: (error: unknown) => void
  timer: NodeJS.Timeout
}

/** Best-effort world-write for a bounded depth; the trees are task-sized. */
async function relax(root: string, depth = 0): Promise<void> {
  await chmod(root, 0o777).catch(() => undefined)
  if (depth >= 4) return
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const full = `${root}/${entry.name}`
    if (entry.isDirectory()) await relax(full, depth + 1)
    else if (entry.isFile()) await chmod(full, 0o666).catch(() => undefined)
  }
}

function hostMemory(): { total: number; available: number } {
  const text = readFileSync('/proc/meminfo', 'utf8')
  const get = (name: string): number => {
    const match = new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(text)
    return match ? Number(match[1]) * 1024 : 0
  }
  return { total: get('MemTotal'), available: get('MemAvailable') }
}

/**
 * Admission, quotas, the warm pool and idle reclamation for every sandbox.
 * A task has at most one L0 workspace and one container; both are destroyed
 * only after the idle window, never on release. Storage lives on the host.
 */
export class Pool {
  readonly #cfg: SandboxdConfig
  readonly #docker: DockerBox
  readonly #exec: ContainerExec
  readonly #entries = new Map<string, Entry>()
  readonly #queue: Waiter[] = []
  readonly #refilling = { L1: false, L2: false }
  readonly #destroyed = new Set<string>()
  readonly #storage: Storage
  #storageReady: Promise<void> | undefined
  readonly #mountCache = new Map<string, { at: number; mounts: MountView[] }>()
  /** Slots taken by containers that are still being created; admission is otherwise racy. */
  readonly #reserved = { count: 0, cpu: 0, memoryMb: 0, users: new Map<string, { count: number; cpu: number; memoryMb: number }>() }

  constructor(cfg: SandboxdConfig, docker: DockerBox) {
    this.#cfg = cfg
    this.#docker = docker
    this.#exec = new ContainerExec(docker.raw)
    this.#storage = new Storage({ root: cfg.storageRoot })
  }

  /** A3 owns the layout and the shared-grant decisions. */
  async mountsFor(userId: string, taskId: string, projectId?: string): Promise<MountView[]> {
    const uid = id(userId, 'userId')
    const tid = id(taskId, 'taskId')
    const pid = projectId ? id(projectId, 'projectId') : undefined
    const cacheKey = `${uid}/${tid}/${pid ?? ''}`
    const cached = this.#mountCache.get(cacheKey)
    if (cached && Date.now() - cached.at < 10_000) return cached.mounts
    this.#storageReady ??= this.#storage.init()
    await this.#storageReady
    const mounts = await this.#storage.mounts(uid, tid, pid, { sharedRoot: true, fixModes: false, register: false })
    const home = this.#storage.home(uid)
    // `agent` is the image's home dir in passwd; the real home is the tree
    // itself, so the link points at its own parent directory.
    await symlink('.', path.join(home, 'agent')).catch(() => undefined)
    // Existing files must be world-writable for the sandbox uid, but walking a
    // home with pip caches takes a minute on a busy disk; do it off the path.
    const project = mounts.find((one) => one.mountPath === '/project')
    if (project) void relax(project.hostPath).catch(() => undefined)
    void relax(home).then(() => relax(this.#storage.task(uid, tid))).catch(() => undefined)
    this.#mountCache.set(cacheKey, { at: Date.now(), mounts })
    return mounts
  }

  #view(entry: Entry): SandboxView {
    const view: SandboxView = {
      sandboxId: entry.sandboxId,
      taskId: entry.taskId,
      tier: entry.tier,
      state: entry.state,
      cpu: entry.cpu,
      memoryMb: entry.memoryMb,
      createdAt: entry.createdAt,
    }
    if (entry.rebuilt) view.rebuilt = true
    if (entry.cdpPort && entry.host) {
      // Callers connect through the daemon so CDP traffic counts as activity.
      view.cdpUrl = `http://127.0.0.1:${this.#cfg.port}/browser/${entry.taskId}/cdp`
      view.screenUrl = `/browser/${entry.taskId}/screencast`
    }
    return view
  }

  #limits(): { cpu: number; memoryMb: number } {
    const active = [...this.#entries.values()].filter((entry) => entry.containerId && entry.state !== 'paused')
    return {
      cpu: active.reduce((sum, entry) => sum + entry.cpu, 0),
      memoryMb: active.reduce((sum, entry) => sum + entry.memoryMb, 0),
    }
  }

  #userUsed(userId: string): { count: number; cpu: number; memoryMb: number } {
    // Paused containers hold the same CPU reservation as the global limit
    // below skips; counting them again would lock a waiting user out.
    const own = [...this.#entries.values()].filter(
      (entry) => entry.userId === userId && entry.containerId && entry.state !== 'paused',
    )
    const held = this.#reserved.users.get(userId) ?? { count: 0, cpu: 0, memoryMb: 0 }
    return {
      count: own.length + held.count,
      cpu: own.reduce((sum, entry) => sum + entry.cpu, 0) + held.cpu,
      memoryMb: own.reduce((sum, entry) => sum + entry.memoryMb, 0) + held.memoryMb,
    }
  }

  #reserve(userId: string, size: { cpu: number; memoryMb: number }): void {
    this.#reserved.count += 1
    this.#reserved.cpu += size.cpu
    this.#reserved.memoryMb += size.memoryMb
    const held = this.#reserved.users.get(userId) ?? { count: 0, cpu: 0, memoryMb: 0 }
    held.count += 1
    held.cpu += size.cpu
    held.memoryMb += size.memoryMb
    this.#reserved.users.set(userId, held)
  }

  #release(userId: string, size: { cpu: number; memoryMb: number }): void {
    this.#reserved.count -= 1
    this.#reserved.cpu -= size.cpu
    this.#reserved.memoryMb -= size.memoryMb
    const held = this.#reserved.users.get(userId)
    if (!held) return
    held.count -= 1
    held.cpu -= size.cpu
    held.memoryMb -= size.memoryMb
    if (held.count <= 0) this.#reserved.users.delete(userId)
  }

  /** Why a container of this size cannot start now, or null when it can. */
  #refusal(userId: string, wants: { cpu: number; memoryMb: number }, warm?: Entry): string | null {
    // A warm container disappears from the pool when it is claimed, so its
    // own slot counts as free for this admission.
    const containers = [...this.#entries.values()].filter((entry) => entry.containerId).length - (warm ? 1 : 0) + this.#reserved.count
    if (containers >= this.#cfg.limits.maxSandboxes) return 'project sandbox cap'
    const totals = this.#limits()
    const usedCpu = totals.cpu - (warm?.cpu ?? 0)
    const usedMemory = totals.memoryMb - (warm?.memoryMb ?? 0)
    if (usedCpu + this.#reserved.cpu + wants.cpu > this.#cfg.limits.maxTotalCpu) return 'project cpu cap'
    if (usedMemory + this.#reserved.memoryMb + wants.memoryMb > this.#cfg.limits.maxTotalMemoryMb) return 'project memory cap'
    const user = this.#userUsed(userId)
    if (user.count >= this.#cfg.limits.maxUserSandboxes) return 'user sandbox quota'
    if (user.cpu + wants.cpu > this.#cfg.limits.maxUserCpu) return 'user cpu quota'
    if (user.memoryMb + wants.memoryMb > this.#cfg.limits.maxUserMemoryMb) return 'user memory quota'
    const mem = hostMemory()
    if (mem.available - this.#cfg.limits.hostReserveMemoryMb * 1024 * 1024 < wants.memoryMb * 1024 * 1024) {
      return 'host memory low'
    }
    if ((os.loadavg()[0] ?? 0) > os.cpus().length * this.#cfg.limits.hostMaxLoadRatio) return 'host load high'
    return null
  }

  #size(tier: 'L1' | 'L2', needs: Needs | undefined): { cpu: number; memoryMb: number } {
    const base = tier === 'L2' ? { cpu: DEFAULTS.l2Cpu, memoryMb: DEFAULTS.l2MemoryMb } : { cpu: DEFAULTS.l1Cpu, memoryMb: DEFAULTS.l1MemoryMb }
    const cpu = Math.min(Math.max(needs?.cpu ?? base.cpu, 0.25), this.#cfg.limits.maxUserCpu)
    const memoryMb = Math.min(Math.max(needs?.memoryMb ?? base.memoryMb, 256), this.#cfg.limits.maxUserMemoryMb)
    return { cpu, memoryMb }
  }

  #key(tier: Tier, taskId: string): string {
    return `${tier}:${taskId}`
  }

  find(taskId: string, tier?: Tier): Entry | undefined {
    if (tier) return this.#entries.get(this.#key(tier, taskId))
    return this.#entries.get(this.#key('L2', taskId)) ?? this.#entries.get(this.#key('L1', taskId))
  }

  findBySandbox(sandboxId: string): Entry | undefined {
    return [...this.#entries.values()].find((entry) => entry.sandboxId === sandboxId)
  }

  #scheduleIdle(entry: Entry): void {
    clearTimeout(entry.pauseTimer)
    clearTimeout(entry.destroyTimer)
    const idle = Date.now() - entry.lastUsedAt
    // A warm container is claimed cold; let it expire instead of keeping a pause/resume cycle alive.
    if (entry.warm) {
      entry.destroyTimer = setTimeout(() => {
        void this.destroy(entry.taskId, entry.tier, 'idle')
      }, Math.max(0, this.#cfg.idleDestroyMs - idle))
      entry.destroyTimer.unref()
      return
    }
    // While a CDP connection is open the idle clock is frozen; releaseCdp re-arms.
    if (entry.activeCdp > 0) {
      entry.pauseTimer = undefined
      entry.destroyTimer = undefined
      return
    }
    const pauseIn = Math.max(0, this.#cfg.idlePauseMs - idle)
    const destroyIn = Math.max(0, this.#cfg.idleDestroyMs - idle)
    entry.pauseTimer = setTimeout(() => {
      if (entry.activeCdp > 0) {
        this.#scheduleIdle(entry)
        return
      }
      void this.#pause(entry)
    }, pauseIn)
    entry.destroyTimer = setTimeout(() => {
      if (entry.activeCdp > 0) {
        this.#scheduleIdle(entry)
        return
      }
      void this.destroy(entry.taskId, entry.tier, 'idle')
    }, destroyIn)
    entry.pauseTimer.unref()
    entry.destroyTimer.unref()
  }

  async #pause(entry: Entry): Promise<void> {
    if (!entry.containerId || entry.state !== 'ready' || entry.activeCdp > 0) return
    if (Date.now() - entry.lastUsedAt < this.#cfg.idlePauseMs) return
    if (await this.#docker.pause(entry.containerId)) entry.state = 'paused'
  }

  async #unpause(entry: Entry): Promise<void> {
    if (!entry.containerId) return
    if (entry.state === 'paused') await this.#docker.unpause(entry.containerId)
    entry.state = 'ready'
  }

  #warm(tier: Tier): Entry | undefined {
    return [...this.#entries.values()].find((entry) => entry.warm && entry.tier === tier && entry.state === 'ready')
  }

  /** Takes one ready warm container out of the pool, or undefined. */
  #claimWarm(tier: Tier): Entry | undefined {
    const warm = this.#warm(tier)
    if (!warm) return undefined
    this.#entries.delete(this.#key(tier, warm.taskId))
    return warm
  }

  async #createContainer(
    taskId: string,
    userId: string,
    tier: 'L1' | 'L2',
    needs?: Needs,
    warm = false,
    projectId?: string,
    /** The caller already reserved this slot and will release it. */
    reserved = false,
    /** Host staging dir for a warm container (its symlinks are re-pointed later). */
    slot?: string,
  ): Promise<Entry> {
    const size = this.#size(tier, needs)
    if (!reserved) this.#reserve(userId, size)
    try {
    const mounts = slot ? [] : await this.mountsFor(userId, taskId, projectId)
    const started = Date.now()
    const container = await this.#docker.create({
      taskId,
      userId,
      tier,
      cpu: size.cpu,
      memoryMb: size.memoryMb,
      mounts,
      ...(slot ? { slot } : {}),
      publishPreview: true,
    })
    const entry: Entry = {
      taskId,
      userId,
      tier,
      sandboxId: `sbx-${taskId}-${Date.now().toString(36)}`,
      cpu: size.cpu,
      memoryMb: size.memoryMb,
      createdAt: started,
      lastUsedAt: Date.now(),
      state: 'starting',
      containerId: container.id,
      previewPort: container.previewPort ?? undefined,
      cdpPort: container.cdpPort ?? undefined,
      ...(container.host ? { host: container.host } : {}),
      ...(container.install ? { install: container.install } : {}),
      warm,
      activeCdp: 0,
      ...(slot ? { slot } : {}),
      ...(projectId ? { projectId } : {}),
      rebuilt: false,
    }
    this.#entries.set(this.#key(tier, entry.taskId), entry)
    // A live container is only handed out once its exec path answers.
    let alive = false
    for (let attempt = 0; attempt < 120 && !alive; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 500))
      alive = await this.#exec.probe(container.id)
    }
    if (!alive) {
      await container.install?.close()
      await this.#docker.remove(container.id)
      this.#entries.delete(this.#key(tier, entry.taskId))
      throw new CapacityError(`sandbox ${tier} never answered after create`)
    }
    entry.state = 'ready'
    this.#scheduleIdle(entry)
    return entry
    } finally {
      if (!reserved) this.#release(userId, size)
    }
  }

  /** Fresh host staging dir for a warm container. */
  async #slotDir(): Promise<string> {
    this.#storageReady ??= this.#storage.init()
    await this.#storageReady
    const slot = path.join(this.#storage.root, 'warm', `w-${randomUUID().slice(0, 12)}`)
    const placeholder = path.join(slot, 'placeholder')
    await mkdir(placeholder, { recursive: true, mode: 0o777 })
    await chmod(slot, 0o777).catch(() => undefined)
    await chmod(placeholder, 0o777).catch(() => undefined)
    await symlink('.', path.join(placeholder, 'agent'))
    for (const name of ['task', 'home', 'venv', 'project']) await symlink('/slot/placeholder', path.join(slot, name))
    return slot
  }

  /** The user's writable package tree inside the storage root. */
  async #envDir(userId: string): Promise<string> {
    this.#storageReady ??= this.#storage.init()
    await this.#storageReady
    const env = path.join(this.#storage.root, 'cache', 'envs', userId)
    const site = path.join(env, 'lib', 'python3.11', 'site-packages')
    await mkdir(site, { recursive: true, mode: 0o777 })
    for (const dir of [path.join(this.#storage.root, 'cache', 'envs'), env, path.join(env, 'lib'), path.join(env, 'lib', 'python3.11'), site]) {
      await chmod(dir, 0o777).catch(() => undefined)
    }
    return env
  }

  /** Host path as the container sees it through the /storage mount. */
  #containerPath(hostPath: string): string {
    return `/storage/${path.relative(this.#storage.root, hostPath)}`
  }

  async #linkSlot(slot: string, name: string, target: string): Promise<void> {
    await rm(path.join(slot, name), { force: true })
    await symlink(target, path.join(slot, name))
  }

  /** Project mount host path for a set of mounts, when the caller has one. */
  async #projectHost(userId: string, taskId: string, projectId: string | undefined): Promise<string | undefined> {
    if (!projectId) return undefined
    const mounts = await this.mountsFor(userId, taskId, projectId)
    return mounts.find((mount) => mount.mountPath === '/project')?.hostPath
  }

  /** Points one slot link at a claimed tree; undefined falls back to the placeholder. */
  async #pointSlot(entry: Entry, name: 'task' | 'home' | 'venv' | 'project', hostPath: string | undefined): Promise<void> {
    if (!entry.slot) return
    await this.#linkSlot(entry.slot, name, hostPath ? this.#containerPath(hostPath) : '/slot/placeholder')
  }

  /**
   * Takes a claimed warm container as-is: the slot links are re-pointed at the
   * task's tree, so nothing is recreated. Every await happens before the entry
   * is renamed, which keeps a failed adopt restorable to the warm pool.
   */
  async #adopt(warm: Entry, taskId: string, userId: string, projectId: string | undefined, needs: Needs | undefined): Promise<Entry> {
    const mounts = await this.mountsFor(userId, taskId, projectId)
    const byPath = new Map(mounts.map((mount) => [mount.mountPath, mount.hostPath]))
    await this.#pointSlot(warm, 'task', byPath.get('/task'))
    await this.#pointSlot(warm, 'home', byPath.get('/home'))
    await this.#pointSlot(warm, 'venv', await this.#envDir(userId))
    await this.#pointSlot(warm, 'project', byPath.get('/project'))
    // The self-check hostname carries the task id, which a warm container
    // cannot know at create time.
    const host = `s-${taskId}.${this.#cfg.hostIp}.sslip.io`
    await this.#exec.run(warm.containerId as string, `grep -q "${host}" /etc/hosts || echo "${host} ${this.#cfg.networkGateway}" >> /etc/hosts`, {
      timeoutMs: 5_000,
      maxBytes: 4_096,
    })
    const want = this.#size(warm.tier === 'L2' ? 'L2' : 'L1', needs)
    if (want.cpu !== warm.cpu || want.memoryMb !== warm.memoryMb) {
      await this.#docker.resize(warm.containerId as string, want.cpu, want.memoryMb).catch(() => undefined)
      warm.cpu = want.cpu
      warm.memoryMb = want.memoryMb
    }
    warm.taskId = taskId
    warm.userId = userId
    warm.warm = false
    if (projectId) warm.projectId = projectId
    else delete warm.projectId
    warm.lastUsedAt = Date.now()
    warm.rebuilt = false
    this.#entries.set(this.#key(warm.tier, taskId), warm)
    return warm
  }
  /** Removes one container entry and its processes, keeping the pool consistent. */
  async #removeEntry(entry: Entry): Promise<void> {
    clearTimeout(entry.pauseTimer)
    clearTimeout(entry.destroyTimer)
    this.#entries.delete(this.#key(entry.tier, entry.taskId))
    if (entry.containerId) {
      if (entry.state === 'paused') await this.#docker.unpause(entry.containerId)
      await entry.install?.close()
      await this.#docker.remove(entry.containerId)
    }
  }

  /** One task, one container: the browser tier replaces the shell tier. */
  async #dropTier(taskId: string, tier: 'L1' | 'L2'): Promise<void> {
    const entry = this.#entries.get(this.#key(tier, taskId))
    if (entry) {
      await this.#removeEntry(entry)
      this.#drainQueue()
    }
  }

  async #acquireNow(taskId: string, userId: string, tier: RequestedTierish, needs: Needs | undefined, projectId?: string): Promise<SandboxView> {
    if (tier === 'auto') {
      // A container warmed for this task (page open) beats starting another L0.
      const ready = this.find(taskId)
      if (ready && ready.projectId === projectId) {
        ready.lastUsedAt = Date.now()
        this.#scheduleIdle(ready)
        return this.#view(ready)
      }
    }
    if (tier === 'L0' || tier === 'auto') {
      const existing = this.#entries.get(this.#key('L0', taskId))
      if (existing?.l0 && !existing.l0.closed) {
        if (existing.projectId === projectId) {
          existing.lastUsedAt = Date.now()
          return this.#view(existing)
        }
        await existing.l0.close().catch(() => undefined)
        this.#entries.delete(this.#key('L0', taskId))
      }
      const mounts = await this.mountsFor(userId, taskId, projectId)
      const l0 = await L0Sandbox.create({ mounts, config: this.#cfg })
      const l0entry: Entry = {
        taskId,
        userId,
        tier: 'L0',
        sandboxId: l0.name,
        cpu: 0,
        memoryMb: 0,
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
        state: 'ready',
        warm: false,
        activeCdp: 0,
        l0,
        ...(projectId ? { projectId } : {}),
        rebuilt: false,
      }
      this.#entries.set(this.#key('L0', taskId), l0entry)
      this.#scheduleIdle(l0entry)
      return this.#view(l0entry)
    }

    const wanted: 'L1' | 'L2' = tier === 'L2' ? 'L2' : 'L1'
    const existing = this.find(taskId, wanted)
    if (existing) {
      if (existing.projectId === projectId) {
        await this.#unpause(existing)
        existing.lastUsedAt = Date.now()
        this.#scheduleIdle(existing)
        return this.#view(existing)
      }
      if (existing.slot) {
        await this.#pointSlot(existing, 'project', await this.#projectHost(userId, taskId, projectId))
        if (projectId) existing.projectId = projectId
        else delete existing.projectId
        await this.#unpause(existing)
        existing.lastUsedAt = Date.now()
        this.#scheduleIdle(existing)
        return this.#view(existing)
      }
      await this.#removeEntry(existing)
    }
    // A shell request on a task whose browser tier already runs stays there.
    if (wanted === 'L1') {
      const l2 = this.#entries.get(this.#key('L2', taskId))
      if (l2?.containerId) {
        if (l2.projectId === projectId) {
          await this.#unpause(l2)
          l2.lastUsedAt = Date.now()
          this.#scheduleIdle(l2)
          return this.#view(l2)
        }
        if (l2.slot) {
          await this.#pointSlot(l2, 'project', await this.#projectHost(userId, taskId, projectId))
          if (projectId) l2.projectId = projectId
          else delete l2.projectId
          await this.#unpause(l2)
          l2.lastUsedAt = Date.now()
          this.#scheduleIdle(l2)
          return this.#view(l2)
        }
        await this.#removeEntry(l2)
      }
    }
    const warm = this.#warm(wanted)
    const size = warm ? { cpu: warm.cpu, memoryMb: warm.memoryMb } : this.#size(wanted, needs)
    const refusal = this.#refusal(userId, size, warm)
    if (refusal) throw new CapacityError(refusal)
    const claimed = this.#claimWarm(wanted)
    // Reserve synchronously after the check and the warm claim (which already
    // removed its entry from the accounting), before any await: every other
    // acquire of this tick sees the slot. Without this the create window let
    // 60 concurrent first uses start 65 containers against a limit of 12.
    this.#reserve(userId, size)
    let entry: Entry
    try {
      if (!claimed) {
        entry = await this.#createContainer(taskId, userId, wanted, needs, false, projectId, true)
      } else {
        try {
          entry = await this.#adopt(claimed, taskId, userId, projectId, needs)
        } catch {
          // Somebody removed the warm container out from under us (host
          // sweep, manual `docker rm`); one fresh container is the answer.
          await claimed.install?.close()
          await this.#docker.remove(claimed.containerId as string)
          entry = await this.#createContainer(taskId, userId, wanted, needs, false, projectId, true)
        }
      }
    } catch (error) {
      this.#release(userId, size)
      throw error
    }
    this.#release(userId, size)
    void this.refill(wanted)
    if (wanted === 'L2') await this.#dropTier(taskId, 'L1')
    // A task that escalates gets its L0 workspace closed: the container mounts
    // the same trees and owns the shell from here on.
    const l0 = this.#entries.get(this.#key('L0', taskId))
    if (l0?.l0) {
      void l0.l0.close()
      l0.l0 = undefined
    }
    // Playwright connects over CDP as soon as this answers; the proxy and the
    // page target lag container start by up to a couple of seconds.
    if (entry.cdpPort && entry.host) {
      const cdp = `http://${entry.host}:${entry.cdpPort}/json/version`
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const ready = await fetch(cdp, { signal: AbortSignal.timeout(1_000) }).then(
          (response) => response.ok,
          () => false,
        )
        if (ready) break
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
    this.#scheduleIdle(entry)
    if (this.#destroyed.has(taskId)) {
      entry.rebuilt = true
      this.#destroyed.delete(taskId)
    }
    return this.#view(entry)
  }

  /** Queues or creates; answers `queued` after `waitMs` without capacity. */
  async acquire(request: AcquireRequest): Promise<AcquireResponse> {
    const taskId = id(request.taskId, 'taskId')
    const userId = id(request.userId, 'userId')
    const projectId = request.projectId === undefined ? undefined : id(request.projectId, 'projectId')
    const tier = request.tier ?? 'auto'
    if (tier === 'auto' || tier === 'L0') {
      return { status: 'ready', sandbox: await this.#acquireNow(taskId, userId, tier, request.needs, projectId) }
    }
    const warm = this.#warm(tier)
    const size = warm ? { cpu: warm.cpu, memoryMb: warm.memoryMb } : this.#size(tier, request.needs)
    const refusal = this.#refusal(userId, size, warm)
    if (refusal === null || this.find(taskId, tier)) {
      return { status: 'ready', sandbox: await this.#acquireNow(taskId, userId, tier, request.needs, projectId) }
    }
    const waitMs = Math.max(0, request.waitMs ?? DEFAULTS.waitMs)
    const waited = Promise.withResolvers<AcquireResponse>()
    const waiter: Waiter = {
      request: { taskId, userId, tier, waitMs, needs: request.needs ?? {}, purpose: request.purpose, ...(projectId ? { projectId } : {}) },
      resolve: waited.resolve,
      reject: waited.reject,
      timer: setTimeout(() => {
        const index = this.#queue.indexOf(waiter)
        if (index >= 0) this.#queue.splice(index, 1)
        waited.resolve({
          status: 'queued',
          queue: {
            queuePosition: Math.max(1, index + 1),
            reason: this.#refusal(userId, size) ?? 'capacity',
            waitedMs: waitMs,
          },
        })
      }, waitMs),
    }
    waiter.timer.unref()
    this.#queue.push(waiter)
    const position = this.#queue.indexOf(waiter) + 1
    return Promise.race([
      waited.promise,
      new Promise<AcquireResponse>((resolve) => {
        setTimeout(
          () => resolve({ status: 'queued', queue: { queuePosition: position, reason: refusal, waitedMs: waitMs } }),
          waitMs,
        ).unref()
      }),
    ])
  }

  #drainQueue(): void {
    while (this.#queue.length > 0) {
      const waiter = this.#queue[0] as Waiter
      const tier = waiter.request.tier === 'L2' ? 'L2' : 'L1'
      const warm = this.#warm(tier)
      if (this.#refusal(waiter.request.userId, warm ? { cpu: warm.cpu, memoryMb: warm.memoryMb } : this.#size(tier, waiter.request.needs), warm)) break
      this.#queue.shift()
      clearTimeout(waiter.timer)
      void this.#acquireNow(waiter.request.taskId, waiter.request.userId, tier, waiter.request.needs, waiter.request.projectId).then(
        (sandbox) => waiter.resolve({ status: 'ready', sandbox }),
        (error: unknown) => waiter.reject(error),
      )
    }
  }

  counts(): { sandboxes: number; queue: number } {
    return { sandboxes: this.#entries.size, queue: this.#queue.length }
  }

  queuePosition(taskId: string): number | null {
    const index = this.#queue.findIndex((waiter) => waiter.request.taskId === taskId)
    return index >= 0 ? index + 1 : null
  }

  /** Touch on use, unpausing on demand; returns the live entry. */
  async touch(taskId: string, tier: Tier): Promise<Entry> {
    const entry = this.#entries.get(this.#key(tier, taskId))
    if (!entry) throw new NotFoundError(`no ${tier} sandbox for task ${taskId}`)
    if (entry.state === 'paused') await this.#unpause(entry)
    entry.lastUsedAt = Date.now()
    this.#scheduleIdle(entry)
    return entry
  }

  /** Registers one open CDP relay connection; unpauses on the way in. */
  async holdCdp(taskId: string, tier: Tier = 'L2'): Promise<Entry> {
    const entry = await this.touch(taskId, tier)
    entry.activeCdp += 1
    this.#scheduleIdle(entry)
    return entry
  }

  /** Closes one CDP relay connection; the idle window starts over. */
  releaseCdp(entry: Entry): void {
    entry.activeCdp = Math.max(0, entry.activeCdp - 1)
    entry.lastUsedAt = Date.now()
    this.#scheduleIdle(entry)
  }

  async l0For(taskId: string, userId: string, mounts?: MountView[], projectId?: string): Promise<L0Sandbox> {
    const existing = this.#entries.get(this.#key('L0', taskId))
    if (existing?.l0 && !existing.l0.closed && existing.projectId === projectId) return existing.l0
    if (existing?.l0 && !existing.l0.closed) {
      await existing.l0.close().catch(() => undefined)
      this.#entries.delete(this.#key('L0', taskId))
    }
    const l0 = await L0Sandbox.create({ mounts: mounts ?? (await this.mountsFor(userId, taskId, projectId)), config: this.#cfg })
    const entry: Entry = {
      taskId,
      userId,
      tier: 'L0',
      sandboxId: l0.name,
      cpu: 0,
      memoryMb: 0,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      state: 'ready',
      warm: false,
      activeCdp: 0,
      l0,
      ...(projectId ? { projectId } : {}),
      rebuilt: false,
    }
    this.#entries.set(this.#key('L0', taskId), entry)
    this.#scheduleIdle(entry)
    return l0
  }

  /** A1 sends host paths; containers and L0 know /task, /home and /shared. */
  async fixCwd(userId: string, taskId: string, cwd: string | undefined): Promise<string | undefined> {
    if (!cwd) return undefined
    this.#storageReady ??= this.#storage.init()
    await this.#storageReady
    const task = path.join(this.#storage.root, 'users', userId, 'tasks', taskId)
    const home = path.join(this.#storage.root, 'users', userId, 'home')
    const real = await realpath(cwd).catch(async () => path.join(await realpath(path.dirname(cwd)).catch(() => path.dirname(cwd)), path.basename(cwd)))
    if (real === task) return '/task'
    if (real.startsWith(`${task}/`)) return `/task/${real.slice(task.length + 1)}`
    if (real === home) return '/home'
    if (real.startsWith(`${home}/`)) return `/home/${real.slice(home.length + 1)}`
    // A1 prefixes the host path with /task/: /task/<root>/users/<u>/tasks/<t>/...
    const taskMark = `${task}/`
    const taskAt = cwd.indexOf(taskMark)
    if (taskAt >= 0) return `/task/${cwd.slice(taskAt + taskMark.length)}`
    const homeMark = `${home}/`
    const homeAt = cwd.indexOf(homeMark)
    if (homeAt >= 0) return `/home/${cwd.slice(homeAt + homeMark.length)}`
    return cwd
  }

  async exec(
    taskId: string,
    userId: string,
    tier: RequestedTierish,
    command: string,
    options: Omit<ExecOptions, 'timeoutMs' | 'maxBytes'> & { timeoutMs?: number; projectId?: string },
  ): Promise<{ exitCode: number; stdout: string; stderr: string; truncated: boolean; timedOut: boolean; tier: Tier }> {
    const { projectId, ...execOptions } = options
    // One task, one container: the browser tier, when it lives, owns every
    // shell line so `127.0.0.1` is the same host for servers and pages.
    const live = this.find(taskId)
    const chosen: Tier = tier !== 'auto' ? tier : live ? live.tier : classify(command).tier === 'L1' ? 'L1' : 'L0'
    if (chosen === 'L0') {
      const l0 = await this.l0For(taskId, userId, undefined, projectId)
      try {
        const result = await l0.exec(command, execOptions)
        const miss = result.exitCode === 127 && /command not found/.test(result.stderr)
        if (!miss && !(result.exitCode === 126 && /Permission denied/.test(result.stderr))) {
          // The L0 shell answers whole; replay it into the stream contract.
          if (result.stdout !== '') options.onChunk?.('stdout', result.stdout)
          if (result.stderr !== '') options.onChunk?.('stderr', result.stderr)
          return { ...result, truncated: false, timedOut: false, tier: 'L0' }
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') throw new ExecCancelled()
        if (!(error instanceof Error) || !/abort/i.test(error.message)) throw error
        throw new ExecCancelled()
      }
      const result = await this.#execContainer(taskId, userId, 'L1', command, execOptions, projectId)
      return { ...result, tier: result.tier }
    }
    const result = await this.#execContainer(taskId, userId, chosen as 'L1' | 'L2', command, execOptions, projectId)
    return { ...result, tier: result.tier }
  }

  async #execContainer(
    taskId: string,
    userId: string,
    tier: 'L1' | 'L2',
    command: string,
    options: Omit<ExecOptions, 'timeoutMs' | 'maxBytes'> & { timeoutMs?: number },
    projectId?: string,
  ): Promise<{ exitCode: number; stdout: string; stderr: string; truncated: boolean; timedOut: boolean; tier: Tier }> {
    let entry = this.find(taskId, tier) ?? (tier === 'L1' ? this.find(taskId, 'L2') : undefined)
    if (!entry) {
      await this.#acquireNow(taskId, userId, tier, undefined, projectId)
      entry = this.find(taskId, tier) ?? (tier === 'L1' ? this.find(taskId, 'L2') : undefined)
      if (!entry) throw new NotFoundError(`no ${tier} sandbox for task ${taskId}`)
      entry.rebuilt = true
    }
    await this.touch(taskId, entry.tier)
    const outcome = await this.#exec.run(entry.containerId as string, command, {
      ...options,
      timeoutMs: options.timeoutMs ?? this.#cfg.execTimeoutMs,
      maxBytes: this.#cfg.maxOutputBytes,
    })
    return { ...outcome, tier: entry.tier }
  }

  /** Ensures a shell-capable container exists and reports its bridge IP. */
  async ensure(taskId: string, userId: string, projectId?: string): Promise<{ host: string }> {
    let entry = this.find(taskId)
    if (!entry) {
      await this.#acquireNow(taskId, userId, 'L1', undefined, projectId)
      entry = this.find(taskId) as Entry
      entry.rebuilt = true
    }
    const ready = await this.touch(taskId, entry.tier)
    return { host: ready.host ?? '' }
  }

  /**
   * Long-lived stdin/stdout process in the task's L1 container (connector MCP
   * servers). The process owns its session, so closing kills its children.
   */
  async openStdio(
    taskId: string,
    userId: string,
    spec: { command: string; cwd?: string; env?: Record<string, string>; user?: number; timeoutMs: number; projectId?: string; onChunk?: (stream: 'stdout' | 'stderr', chunk: string) => void },
  ): Promise<{ host: string; handle: ExecHandle }> {
    let entry = this.find(taskId)
    if (!entry) {
      await this.#acquireNow(taskId, userId, 'L1', undefined, spec.projectId)
      entry = this.find(taskId) as Entry
      entry.rebuilt = true
    }
    const ready = await this.touch(taskId, entry.tier)
    this.#storageReady ??= this.#storage.init()
    await this.#storageReady
    const home = path.join(this.#storage.root, 'users', userId, 'home')
    const name = `demo-atelier-con-${this.#cfg.instance}-${taskId.slice(0, 24)}-${Date.now().toString(36)}`
    const container = await this.#docker.raw.createContainer({
      name,
      Image: this.#cfg.image,
      Cmd: ['sleep', 'infinity'],
      User: '10002:10002',
      WorkingDir: '/home',
      Env: ['HOME=/home', 'PATH=/opt/sandbox/bin:/opt/node/bin:/usr/local/bin:/usr/bin:/bin'],
      HostConfig: {
        NetworkMode: this.#cfg.connectorNetwork,
        ReadonlyRootfs: true,
        Tmpfs: { '/tmp': 'rw,exec,size=64m', '/run/connector': 'rw,exec,size=16m' },
        Binds: [`${home}:/home:rw`],
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
        Memory: 512 * 1024 * 1024,
        PidsLimit: 256,
      },
      Labels: { 'demo-atelier.instance': this.#cfg.instance },
    })
    try {
      await container.start()
      const handle = await this.#exec.open(container.id, spec.command, {
        cwd: spec.cwd,
        env: spec.env,
        user: spec.user,
        stdin: true,
        timeoutMs: spec.timeoutMs,
        maxBytes: this.#cfg.maxOutputBytes,
        onChunk: spec.onChunk,
      })
      void handle.outcome.finally(() => container.remove({ force: true }).catch(() => undefined))
      return { host: ready.host ?? '', handle }
    } catch (error) {
      await container.remove({ force: true }).catch(() => undefined)
      throw error
    }
  }

  /** Squid reload after the connector ACL files changed; best effort. */
  async reloadEgress(): Promise<boolean> {
    try {
      const container = this.#docker.raw.getContainer(this.#cfg.egressContainer)
      for (const args of [['/usr/sbin/squid', '-k', 'parse'], ['/usr/sbin/squid', '-k', 'reconfigure']]) {
        const exec = await container.exec({ Cmd: args, AttachStdout: true, AttachStderr: true })
        const stream = await exec.start({ hijack: true, stdin: false })
        stream.resume()
        const done = Promise.withResolvers<void>()
        const timer = setTimeout(done.resolve, 5_000)
        const settle = (): void => {
          clearTimeout(timer)
          done.resolve()
        }
        stream.on('end', settle)
        stream.on('close', settle)
        stream.on('error', settle)
        await done.promise
        const info = await exec.inspect()
        if (info.ExitCode !== 0) return false
      }
      return true
    } catch {
      return false
    }
  }

  async release(taskId: string, tier?: Tier): Promise<void> {
    const tiers: Tier[] = tier ? [tier] : ['L1', 'L2']
    for (const item of tiers) {
      const entry = this.#entries.get(this.#key(item, taskId))
      if (!entry) continue
      entry.lastUsedAt = Date.now()
      this.#scheduleIdle(entry)
    }
    this.#drainQueue()
  }

  async destroy(taskId: string, tier?: Tier, _reason = 'release'): Promise<void> {
    const tiers: Tier[] = tier ? [tier] : ['L0', 'L1', 'L2']
    for (const item of tiers) {
      const entry = this.#entries.get(this.#key(item, taskId))
      if (!entry) continue
      clearTimeout(entry.pauseTimer)
      clearTimeout(entry.destroyTimer)
      if (entry.l0) await entry.l0.close()
      if (entry.containerId) {
        // A paused gVisor container can sit in "removal in progress" forever;
        // wake it first.
        if (entry.state === 'paused') await this.#docker.unpause(entry.containerId)
        await entry.install?.close()
        await this.#docker.remove(entry.containerId)
      }
      this.#entries.delete(this.#key(item, taskId))
      if (item !== 'L0') this.#destroyed.add(taskId)
    }
    this.#drainQueue()
  }

  /** Pause now (task is waiting on the user) instead of waiting for the idle timer. */
  async pause(taskId: string): Promise<void> {
    for (const tier of ['L1', 'L2'] as const) {
      const entry = this.#entries.get(this.#key(tier, taskId))
      if (!entry?.containerId || entry.state !== 'ready' || entry.activeCdp > 0) continue
      clearTimeout(entry.pauseTimer)
      entry.lastUsedAt = Date.now()
      if (await this.#docker.pause(entry.containerId)) entry.state = 'paused'
    }
  }

  async resize(taskId: string, cpu: number | undefined, memoryMb: number | undefined): Promise<{ applied: boolean; reason?: string; recreate?: boolean; sandbox?: SandboxView }> {
    const entry = this.find(taskId)
    if (!entry || !entry.containerId) throw new NotFoundError(`no container for task ${taskId}`)
    if (entry.tier === 'L0') return { applied: false, reason: 'L0 has no resource limits', recreate: true }
    const want = {
      cpu: Math.min(Math.max(cpu ?? entry.cpu, 0.25), this.#cfg.limits.maxUserCpu),
      memoryMb: Math.min(Math.max(memoryMb ?? entry.memoryMb, 256), this.#cfg.limits.maxUserMemoryMb),
    }
    const totals = this.#limits()
    if (totals.cpu - entry.cpu + want.cpu > this.#cfg.limits.maxTotalCpu) {
      return { applied: false, reason: 'project cpu cap', recreate: false }
    }
    if (totals.memoryMb - entry.memoryMb + want.memoryMb > this.#cfg.limits.maxTotalMemoryMb) {
      return { applied: false, reason: 'project memory cap', recreate: false }
    }
    try {
      await this.#docker.resize(entry.containerId, want.cpu, want.memoryMb)
    } catch (error) {
      return { applied: false, reason: error instanceof Error ? error.message : String(error), recreate: true }
    }
    entry.cpu = want.cpu
    entry.memoryMb = want.memoryMb
    return { applied: true, sandbox: this.#view(entry) }
  }

  async stats(): Promise<StatsResponse> {
    const mem = hostMemory()
    const used = { sandboxes: 0, cpu: 0, memoryMb: 0 }
    const entries = [...this.#entries.values()]
    const lives = await Promise.all(
      entries.map((entry) =>
        entry.containerId
          ? Promise.race([
              this.#docker.stats(entry.containerId),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000)),
            ])
          : Promise.resolve(null),
      ),
    )
    const sandboxes: SandboxStats[] = []
    for (const [index, entry] of entries.entries()) {
      if (entry.containerId) {
        used.sandboxes += 1
        used.cpu += entry.cpu
        used.memoryMb += entry.memoryMb
      }
      const live = lives[index] ?? null
      sandboxes.push({
        sandboxId: entry.sandboxId,
        taskId: entry.taskId,
        userId: entry.userId,
        tier: entry.tier,
        state: entry.state,
        cpu: entry.cpu,
        memoryMb: entry.memoryMb,
        cpuPercent: live?.cpuPercent ?? 0,
        memoryBytes: live?.memoryBytes ?? 0,
        ageMs: Date.now() - entry.createdAt,
        idleMs: Date.now() - entry.lastUsedAt,
        paused: entry.state === 'paused',
      })
    }
    return {
      host: {
        memTotalBytes: mem.total,
        memAvailableBytes: mem.available,
        load1: os.loadavg()[0] ?? 0,
        load5: os.loadavg()[1] ?? 0,
        cpus: os.cpus().length,
      },
      pool: {
        warm: {
          L0: 0,
          L1: [...this.#entries.values()].filter((entry) => entry.warm && entry.tier === 'L1').length,
          L2: [...this.#entries.values()].filter((entry) => entry.warm && entry.tier === 'L2').length,
        },
        queue: this.#queue.length,
        limits: {
          maxSandboxes: this.#cfg.limits.maxSandboxes,
          maxTotalCpu: this.#cfg.limits.maxTotalCpu,
          maxTotalMemoryMb: this.#cfg.limits.maxTotalMemoryMb,
        },
        used,
      },
      sandboxes,
    }
  }

  async refill(tier: 'L1' | 'L2'): Promise<void> {
    const target = tier === 'L1' ? this.#cfg.warm.L1 : this.#cfg.warm.L2
    if (this.#refilling[tier]) return
    this.#refilling[tier] = true
    try {
      while (target > 0) {
        const warm = [...this.#entries.values()].filter((entry) => entry.warm && entry.tier === tier).length
        if (warm >= target) return
        if (this.#refusal('warm', this.#size(tier, undefined))) return
        // Every slot needs its own key; a fixed name leaked containers as soon
        // as the target went above one.
        await this.#createContainer(`warm-${randomUUID().slice(0, 8)}`, 'warm', tier, undefined, true, undefined, false, await this.#slotDir())
      }
    } catch (error) {
      // Next claim retries synchronously.
      console.error('sandboxd warm refill failed', error)
    } finally {
      this.#refilling[tier] = false
    }
  }

  async warmUp(): Promise<void> {
    await this.refill('L1')
    await this.refill('L2')
  }

  /**
   * Kills containers of this instance that the daemon does not track (startup
   * sweep). Containers without the label predate it and belong to no live
   * namespace, so they are cleaned up too.
   */
  async sweep(): Promise<void> {
    const list = await this.#docker.raw.listContainers({ all: true, filters: { label: ['demo-atelier.component=sandbox'] } })
    const own = new Set([...this.#entries.values()].map((entry) => entry.containerId))
    for (const container of list) {
      if (own.has(container.Id)) continue
      const instance = container.Labels?.['demo-atelier.instance']
      if (instance !== undefined && instance !== this.#cfg.instance) continue
      await this.#docker.remove(container.Id)
    }
  }

  async shutdown(): Promise<void> {
    for (const entry of this.#entries.values()) {
      clearTimeout(entry.pauseTimer)
      clearTimeout(entry.destroyTimer)
      if (entry.l0) await entry.l0.close()
      if (entry.containerId) {
        // A paused gVisor container can sit in "removal in progress" forever;
        // wake it first.
        if (entry.state === 'paused') await this.#docker.unpause(entry.containerId)
        await entry.install?.close()
        await this.#docker.remove(entry.containerId)
      }
    }
    this.#entries.clear()
  }
}

type RequestedTierish = Tier | 'auto'
