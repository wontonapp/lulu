const ACTIVE_MS = 5 * 60_000

/** Per task and person: a web message only counts for the person who sent it. */
export class ViewingMap {
  readonly #last = new Map<string, number>()
  #key(taskId: string, userId: string): string {
    return `${taskId}\0${userId}`
  }
  mark(taskId: string, userId: string, now = Date.now()): void {
    this.#last.set(this.#key(taskId, userId), now)
    if (this.#last.size > 5_000) for (const [key, at] of this.#last) if (now - at > ACTIVE_MS) this.#last.delete(key)
  }
  active(taskId: string, userId: string, streaming: boolean, now = Date.now()): boolean {
    const last = this.#last.get(this.#key(taskId, userId))
    return streaming && last !== undefined && now - last <= ACTIVE_MS
  }
}
