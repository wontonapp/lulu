export interface GenCapabilities {
  maxDurationSec: number
  width: number
  height: number
  fps: number
  minFrames: number
}

export interface VideoJob {
  prompt: string
  durationSec: number
  seed: string
  portrait: string
}

export interface SubmitResult {
  remoteId: string
}

export type RemoteState = 'queued' | 'running' | 'done' | 'failed'

export interface PollResult {
  state: RemoteState
  /** 0–100, as reported by the backend. */
  progress: number
  etaSeconds: number | null
  videoUrl?: string
  error?: string
}

export interface HealthProbe {
  ok: boolean
  reason?: string
}

export interface VideoBackend {
  readonly id: string
  readonly label: string
  readonly maxConcurrent: number
  /** Physical card; image backends on the same device wait their turn. */
  readonly device: string
  readonly capabilities: GenCapabilities
  probe(): Promise<HealthProbe>
  foreignQueue(): Promise<string[]>
  submit(job: VideoJob): Promise<SubmitResult>
  poll(remoteId: string): Promise<PollResult>
  fetch(remoteId: string, videoUrl: string | undefined, dest: string): Promise<void>
}

/** The network path failed (tunnel down, refused, timeout): try another box. */
export class TransportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TransportError'
  }
}

/**
 * The card is busy (or its state is unknown). The job goes back to the queue
 * and is not counted as a failure; the backend says how long to wait.
 */
export class GpuBusyError extends Error {
  readonly retryAfterMs: number

  constructor(message: string, retryAfterMs: number) {
    super(message)
    this.name = 'GpuBusyError'
    this.retryAfterMs = retryAfterMs
  }
}

export class BackendError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackendError'
  }
}

export const MAX_JOB_ATTEMPTS = 3
export const JOB_TIMEOUT_BASE_MS = 120_000
export const JOB_TIMEOUT_PER_SEC_MS = 20_000
