const LIMIT = 2

/** Caps visual self-check rounds after a page preview is published. */
export class SelfCheck {
  #published = false
  #rounds = 0
  #shots = 0

  published(): void {
    this.#published = true
  }

  /** A browser tool is about to run; returns the stop hint when it is over budget. */
  guard(name: string): string | null {
    if (!this.#published || !name.startsWith('browser_')) return null
    if (name === 'browser_open') {
      if (this.#rounds >= LIMIT) {
        return `预览已经发布、也自检了 ${LIMIT} 轮。别再开页面了：把还没解决的问题写进回复，交文件，收尾。`
      }
      this.#rounds += 1
      return null
    }
    if (this.#rounds === 0) this.#rounds = 1
    if (name === 'browser_screenshot') {
      if (this.#shots >= LIMIT) return `这次发布的截图已经看过 ${LIMIT} 张，够了：改完还没别的问题就交付。`
      this.#shots += 1
    }
    return null
  }
}

/** Warns once when the step budget is nearly spent. */
export function stepNotice(remaining: number): string | null {
  return remaining > 0 && remaining <= 20 ? `步数快用完了（还剩 ${remaining} 步）：停止打磨，把还没解决的问题写进回复，尽快交付收尾。` : null
}
