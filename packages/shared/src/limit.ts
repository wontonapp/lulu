/** Thrown when the wait queue is full; callers turn it into a busy error. */
export class LimitBusy extends Error {
  constructor() {
    super('too many waiters')
  }
}

/**
 * Bounded, timeouted semaphore. A released slot is handed directly to the
 * oldest live waiter (its timer is cleared), so no new caller can slip into
 * the gap and exceed `max`. Timed-out waiters are spliced out at once.
 */
export function createLimit(max: number, maxQueue: number, timeoutMs: number) {
  let active = 0
  const waiters: { grant: () => void; timer: ReturnType<typeof setTimeout> }[] = []
  const release = (): void => {
    const next = waiters.shift()
    if (next) {
      clearTimeout(next.timer)
      next.grant()
      return
    }
    active -= 1
  }
  return async function run<T>(work: () => Promise<T>): Promise<T> {
    if (active >= max) {
      if (waiters.length >= maxQueue) throw new LimitBusy()
      await new Promise<void>((resolve, reject) => {
        const entry = {
          grant: resolve,
          timer: setTimeout(() => {
            const index = waiters.indexOf(entry)
            if (index >= 0) waiters.splice(index, 1)
            reject(new LimitBusy())
          }, timeoutMs),
        }
        waiters.push(entry)
      })
      // The releaser handed over its slot; active is unchanged.
    } else {
      active += 1
    }
    try {
      return await work()
    } finally {
      release()
    }
  }
}
