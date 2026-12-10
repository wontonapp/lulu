/**
 * Thrash protection for automatic compaction: an ineffective pass suspends it
 * for a few rounds, and after three in a row it waits for the prompt to halve
 * or the window to grow. The guard lives on the manager per task, so the hold
 * survives the throwaway runner of each turn.
 */
export const HOLD_ROUNDS = 6
export const MAX_INEFFECTIVE = 3
const RESET_RATIO = 0.5
const WINDOW_GROWTH = 1.1

export class CompactionGuard {
  #hold = 0
  #ineffective = 0
  /** Uncovered rows last evaluated; `can` only burns a hold on a new turn. */
  #rounds = -1
  #threshold = 0

  /** Called before the gate: a big drop or a grown window releases the hold. */
  observe(estimate: number, threshold: number): void {
    if (threshold > this.#threshold * WINDOW_GROWTH) {
      this.#ineffective = 0
      this.#hold = 0
    }
    this.#threshold = threshold
    if (estimate < threshold * RESET_RATIO) {
      this.#hold = 0
      this.#ineffective = 0
    }
  }

  can(estimate: number, threshold: number, rounds: number, force = false): boolean {
    if (force) return true
    const fresh = rounds !== this.#rounds
    this.#rounds = rounds
    if (this.#hold > 0) {
      if (fresh) this.#hold -= 1
      return this.#hold === 0
    }
    return true
  }

  settled(post: number, threshold: number): void {
    if (post < threshold) {
      this.#hold = 0
      this.#ineffective = 0
      return
    }
    this.#ineffective += 1
    this.#hold = this.#ineffective >= MAX_INEFFECTIVE ? Number.MAX_SAFE_INTEGER : HOLD_ROUNDS
  }
}
