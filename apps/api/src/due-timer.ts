/** Node clamps longer delays to 1 ms; 24 hours is safe and bounded. */
const MAX_DELAY_MS = 24 * 60 * 60_000

/**
 * One `setTimeout` at the earliest requested instant; idle means no timer.
 * Beyond `MAX_DELAY_MS` it re-arms itself without running, so a month-away
 * session expiry does not spin. `run` fires once and the owner arms again if
 * work is left.
 */
export class DueTimer {
  readonly #run: () => unknown
  readonly #minMs: number
  #timer: NodeJS.Timeout | undefined
  #at = Number.POSITIVE_INFINITY
  #running: Promise<void> | undefined

  constructor(run: () => unknown, minMs = 0) {
    this.#run = run
    this.#minMs = minMs
  }

  get armed(): boolean {
    return this.#timer !== undefined
  }

  /** Moves the wake-up earlier; a later instant is ignored. */
  at(at: number): void {
    const target = Math.max(Date.now() + this.#minMs, at)
    if (target >= this.#at) return
    clearTimeout(this.#timer)
    this.#at = target
    this.#schedule()
  }

  #schedule(): void {
    const delay = this.#at - Date.now()
    if (delay > MAX_DELAY_MS) {
      this.#timer = setTimeout(() => this.#schedule(), MAX_DELAY_MS)
      this.#timer.unref()
      return
    }
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      this.#at = Number.POSITIVE_INFINITY
      this.#running = Promise.resolve(this.#run())
        .then(() => undefined, () => undefined)
        .finally(() => {
          this.#running = undefined
        })
    }, Math.max(0, delay))
    this.#timer.unref()
  }

  in(ms: number): void {
    this.at(Date.now() + ms)
  }

  /** The callback in flight, so shutdown can wait before closing the database. */
  async settle(): Promise<void> {
    await this.#running
  }

  cancel(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#at = Number.POSITIVE_INFINITY
  }
}
