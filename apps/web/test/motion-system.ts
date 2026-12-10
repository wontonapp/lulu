/** A system "reduce motion" setting that tests can flip, announced the way a browser does. */
export function systemMotion() {
  const listeners = new Set<(event: { matches: boolean }) => void>()
  let reduces = false
  const list = {
    get matches(): boolean {
      return reduces
    },
    media: '(prefers-reduced-motion: reduce)',
    onchange: null,
    addEventListener: (_type: string, listener: (event: { matches: boolean }) => void): void => void listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: { matches: boolean }) => void): void => void listeners.delete(listener),
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }
  return {
    list: list as unknown as MediaQueryList,
    set(value: boolean): void {
      reduces = value
      for (const listener of listeners) listener({ matches: value })
    },
  }
}

/** What another tab clearing storage looks like from this page. */
export function forgetMotionChoice(): void {
  localStorage.clear()
  window.dispatchEvent(new StorageEvent('storage', { key: null }))
}
