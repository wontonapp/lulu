interface Seen {
  mtimeMs: number
  size: number
  step: number
  lines: number
}

/** Remembers whole-file reads in one turn so an unchanged repeat is one line. */
export class ReadMemo {
  readonly #seen = new Map<string, Seen>()

  hit(path: string, info: { mtimeMs: number; size: number }): Seen | null {
    const seen = this.#seen.get(path)
    return seen && seen.mtimeMs === info.mtimeMs && seen.size === info.size ? seen : null
  }

  put(path: string, info: { mtimeMs: number; size: number }, step: number, lines: number): void {
    this.#seen.set(path, { mtimeMs: info.mtimeMs, size: info.size, step, lines })
  }

  invalidate(path: string): void {
    this.#seen.delete(path)
  }

  clear(): void {
    this.#seen.clear()
  }
}
