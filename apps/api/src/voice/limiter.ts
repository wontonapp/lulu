/** Sliding hour window per user; a restart forgives, like the page limiter. */
export class VoiceLimiter {
  readonly #max: number
  readonly #calls = new Map<string, number[]>()

  constructor(max: number) {
    this.#max = max
  }

  /** Remaining calls after this one, or null when the hour is full. */
  take(userId: string, now = Date.now()): number | null {
    const kept = (this.#calls.get(userId) ?? []).filter((at) => at > now - 3_600_000)
    if (kept.length >= this.#max) {
      this.#calls.set(userId, kept)
      return null
    }
    kept.push(now)
    this.#calls.set(userId, kept)
    return this.#max - kept.length
  }
}
