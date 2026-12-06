import { HttpError } from './tasks.js'

export interface TakeoverState {
  userId: string
  username: string
  since: number
}

const TAKEOVER_MS = 15 * 60_000

interface Held {
  state: TakeoverState
  waiters: Set<() => void>
  timer: NodeJS.Timeout
}

/**
 * One human at a time operates the task's browser. Agent browser tools wait on
 * the entry instead of racing the user; a timer releases a forgotten takeover.
 */
export class Takeovers {
  readonly #held = new Map<string, Held>()

  active(taskId: string): boolean {
    return this.#held.has(taskId)
  }

  get(taskId: string): TakeoverState | null {
    return this.#held.get(taskId)?.state ?? null
  }

  claim(taskId: string, userId: string, username: string, onExpire?: (state: TakeoverState) => void): TakeoverState {
    const held = this.#held.get(taskId)
    if (held) {
      if (held.state.userId === userId) return held.state
      throw new HttpError(409, 'conflict', `${held.state.username} 正在操作这个任务的浏览器`)
    }
    const state: TakeoverState = { userId, username, since: Date.now() }
    const timer = setTimeout(() => {
      const current = this.#held.get(taskId)
      if (!current) return
      this.release(taskId)
      onExpire?.(current.state)
    }, TAKEOVER_MS)
    timer.unref()
    this.#held.set(taskId, { state, waiters: new Set(), timer })
    return state
  }

  /** Ends the takeover and wakes every waiting browser call. */
  release(taskId: string): boolean {
    const held = this.#held.get(taskId)
    if (!held) return false
    clearTimeout(held.timer)
    this.#held.delete(taskId)
    for (const wake of held.waiters) wake()
    return true
  }

  /** Resolves when the takeover ends; the caller treats `false` as "still busy". */
  waitClear(taskId: string, signal?: AbortSignal, timeoutMs = 120_000): Promise<boolean> {
    const held = this.#held.get(taskId)
    if (!held) return Promise.resolve(true)
    if (signal?.aborted) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (value: boolean): void => {
        if (settled) return
        settled = true
        held.waiters.delete(wake)
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        resolve(value)
      }
      const wake = (): void => finish(true)
      const abort = (): void => finish(false)
      const timer = setTimeout(() => finish(false), timeoutMs)
      timer.unref()
      held.waiters.add(wake)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }
}
