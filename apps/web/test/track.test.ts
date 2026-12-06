import { beforeEach, describe, expect, it, vi } from 'vitest'

interface Listeners {
  visibility?: () => void
  pagehide?: () => void
  hide: () => void
}

function listeners(): Listeners {
  const doc = {
    visibilityState: 'visible',
    addEventListener: (name: string, fn: () => void) => {
      if (name === 'visibilitychange') events.visibility = fn
    },
  }
  const events: Listeners = { hide: () => { (doc as { visibilityState: string }).visibilityState = 'hidden' } }
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', {
    addEventListener: (name: string, fn: () => void) => {
      if (name === 'pagehide') events.pagehide = fn
    },
  })
  vi.stubGlobal('location', { pathname: '/tasks' })
  return events
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('track', () => {
  it('sends only when the batch fills or the page hides', async () => {
    const events = listeners()
    const beacon = vi.fn((_url: string, _blob: Blob) => true)
    vi.stubGlobal('navigator', { sendBeacon: beacon })
    // Fresh module per case: the queue is module state.
    vi.resetModules()
    const { track, routePattern } = await import('../src/lib/track')

    for (let i = 0; i < 19; i += 1) track('page.view', { route: '/' })
    expect(beacon).not.toHaveBeenCalled()
    track('page.view', { route: '/' })
    expect(beacon).toHaveBeenCalledTimes(1)

    track('nav.click', { tab: 'me' })
    expect(beacon).toHaveBeenCalledTimes(1)
    events.hide()
    events.visibility!()
    expect(beacon).toHaveBeenCalledTimes(2)
    expect(await beacon.mock.calls[0]![1].text()).toContain('"route":"/"')
    expect(routePattern('/t/abc')).toBe('/t/:taskId')
  })
})
