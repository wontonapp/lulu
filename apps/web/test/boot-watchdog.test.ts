// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const html = readFileSync('index.html', 'utf8')
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]!)
const watchdog = scripts[scripts.length - 1]!

beforeEach(() => {
  document.body.innerHTML = '<div id="boot"></div><script type="module" src="/src/main.tsx"></script>'
  sessionStorage.clear()
})

describe('the boot watchdog', () => {
  it('retries once the tab comes back to the front', async () => {
    vi.useFakeTimers()
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    new Function(watchdog)()
    const entry = document.querySelector('script[type="module"]')!
    entry.dispatchEvent(new Event('error'))
    await vi.advanceTimersByTimeAsync(200)
    expect(reload).not.toHaveBeenCalled()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(10)
    expect(reload).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
})
