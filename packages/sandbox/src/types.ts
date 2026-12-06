/**
 * Wire contract between the API (A1) and sandboxd (3022). Every field the
 * daemon accepts or returns is here; `docs/sandbox-api.md` is the prose copy.
 */

/** L0: in-process mirage workspace. L1: gVisor container. L2: Kata VM with Chromium. */
export type Tier = 'L0' | 'L1' | 'L2'
/** `auto` lets the daemon classify the line: builtins stay on L0, the rest escalates. */
export type RequestedTier = Tier | 'auto'

export interface Needs {
  cpu?: number
  memoryMb?: number
}

export interface MountView {
  hostPath: string
  mountPath: string
  mode: 'ro' | 'rw'
}

export interface SandboxView {
  sandboxId: string
  taskId: string
  tier: Tier
  state: 'starting' | 'ready' | 'running' | 'paused'
  cpu: number
  memoryMb: number
  createdAt: number
  /** Present for L2: Playwright `connectOverCDP` target, loopback only. */
  cdpUrl?: string
  /** Present for L2: screencast WebSocket (`/browser/:taskId/screencast`). */
  screenUrl?: string
  /** Set when the caller asked for a higher tier and the daemon had to grant a lower one. */
  downgraded?: string
  /** True when the task's previous container was destroyed and this one is a fresh build. */
  rebuilt?: boolean
}

export interface QueueView {
  queuePosition: number
  /** Why the request waits: project cap, user quota or host pressure. */
  reason: string
  /** Milliseconds the daemon already waited before answering. */
  waitedMs: number
}

export interface AcquireRequest {
  taskId: string
  userId: string
  tier?: RequestedTier
  needs?: Needs
  purpose?: string
  /** Project the task belongs to; mounted read-only at /project. */
  projectId?: string
  /** How long to queue before answering 202; default 20s. */
  waitMs?: number
}

export type AcquireResponse =
  | { status: 'ready'; sandbox: SandboxView }
  | { status: 'queued'; queue: QueueView }

export interface ExecRequest {
  taskId: string
  userId?: string
  callId?: string
  command: string
  cwd?: string
  env?: Record<string, string>
  timeoutMs?: number
  /** Escalate policy: default `auto`. */
  tier?: RequestedTier
  /** Project mounted read-only at /project when the sandbox is created. */
  projectId?: string
  stream?: boolean
}

export interface ExecResult {
  callId: string
  exitCode: number
  stdout: string
  stderr: string
  truncated: boolean
  timedOut: boolean
  /** Tier the line actually ran on. */
  tier: Tier
}

export type ExecStreamEvent =
  | { type: 'start'; callId: string; tier: Tier }
  | { type: 'chunk'; callId: string; stream: 'stdout' | 'stderr'; chunk: string }
  | { type: 'end'; callId: string; exitCode: number; truncated: boolean; timedOut: boolean; tier: Tier }

export interface ReleaseRequest {
  taskId: string
  tier?: Tier
  reason?: string
}

export interface ResizeRequest {
  taskId: string
  cpu?: number
  memoryMb?: number
}

export interface ResizeResponse {
  applied: boolean
  sandbox?: SandboxView
  /** Why it did not apply; `recreate` says a rebuilt sandbox would take the size. */
  reason?: string
  recreate?: boolean
}

export interface SandboxStats {
  sandboxId: string
  taskId: string
  userId: string
  tier: Tier
  state: string
  cpu: number
  memoryMb: number
  cpuPercent: number
  memoryBytes: number
  ageMs: number
  idleMs: number
  paused: boolean
}

export interface HostStats {
  memTotalBytes: number
  memAvailableBytes: number
  load1: number
  load5: number
  cpus: number
}

export interface PoolStats {
  warm: Record<Tier, number>
  queue: number
  limits: {
    maxSandboxes: number
    maxTotalCpu: number
    maxTotalMemoryMb: number
  }
  used: {
    sandboxes: number
    cpu: number
    memoryMb: number
  }
}

export interface StatsResponse {
  host: HostStats
  pool: PoolStats
  sandboxes: SandboxStats[]
}

export interface ErrorBody {
  error: { code: string; message: string }
}

export interface HealthResponse {
  status: 'ok' | 'degraded' | 'pending'
  version: string
  docker: boolean
  runtimes: Record<string, boolean>
  mirage: boolean
  sandboxes: number
  queue: number
  now: string
}

export const TIMES = {
  /** Pause after this much tool inactivity. */
  pauseMs: 180_000,
  /** Destroy after this much total inactivity; storage survives. */
  destroyMs: 900_000,
} as const

export const DEFAULTS = {
  l1Cpu: 1,
  l1MemoryMb: 1024,
  l2Cpu: 2,
  l2MemoryMb: 2048,
  maxSandboxes: 12,
  maxTotalCpu: 16,
  maxTotalMemoryMb: 32 * 1024,
  maxUserSandboxes: 3,
  maxUserCpu: 4,
  maxUserMemoryMb: 8 * 1024,
  warmL1: 1,
  warmL2: 1,
  waitMs: 20_000,
  hostReserveMemoryMb: 8 * 1024,
  hostMaxLoadRatio: 3,
} as const
