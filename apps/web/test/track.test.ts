import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ROUTES } from '../src/routes'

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

  it('collapses everything under a wildcard route into the route, so no path segment below it is sent', async () => {
    listeners()
    const beacon = vi.fn((_url: string, _blob: Blob) => true)
    vi.stubGlobal('navigator', { sendBeacon: beacon })
    const source = 'smithery'
    const nestedEncoded = `/settings/connect/${source}/%E6%97%85%E8%A1%8C%20%231/%E7%A7%81%E5%AF%86%E7%A8%8E%E5%8D%95`
    vi.stubGlobal('location', { pathname: nestedEncoded })
    vi.resetModules()
    const { track, flushTrack, routePattern } = await import('../src/lib/track')

    expect(routePattern(`/settings/connect/${source}`)).toBe('/settings/connect/:source/*')
    expect(routePattern(`/settings/connect/${source}/`)).toBe('/settings/connect/:source/*')
    expect(routePattern(nestedEncoded)).toBe('/settings/connect/:source/*')
    expect(routePattern(`/settings/connect/${source}/旅行 #1/私密税单`)).toBe('/settings/connect/:source/*')

    // The other wildcard route in ROUTES and the static/specific routes next to them.
    expect(routePattern('/settings/connect/smithery/owner/repo')).toBe('/settings/connect/:source/*')
    expect(routePattern('/settings/connect/install/smithery/owner/repo')).toBe('/settings/connect/install/:source/*')
    expect(routePattern('/settings/connect/oauth')).toBe('/settings/connect/oauth')
    expect(routePattern('/settings/connect/catalog/github')).toBe('/settings/connect/catalog/:id')
    expect(routePattern('/settings/connect/catalog/github/install')).toBe('/settings/connect/catalog/:id/install')

    const route = routePattern(location.pathname)
    expect(route.length).toBeLessThanOrEqual(80)
    track('page.view', { route })
    flushTrack()

    expect(beacon).toHaveBeenCalledTimes(1)
    const raw = await beacon.mock.calls[0]![1].text()
    const payload = JSON.parse(raw) as { events: { path: string; props: { route: string } }[] }
    expect(payload.events[0]?.path).toBe('/settings/connect/:source/*')
    expect(payload.events[0]?.props.route).toBe('/settings/connect/:source/*')
    expect(raw).not.toContain(source)
    expect(raw).not.toContain('%E6%97%85%E8%A1%8C')
    expect(raw).not.toContain('%E7%A7%81%E5%AF%86')
    expect(raw).not.toContain('旅行')
    expect(raw).not.toContain('私密税单')
  })
  it('reports an address outside every route as one fixed value, and reads a trailing slash the way the router does', async () => {
    listeners()
    vi.resetModules()
    const { routePattern } = await import('../src/lib/track')

    const unknown = routePattern('/no-such-page')
    expect(unknown.startsWith('/')).toBe(true)
    expect(ROUTES.some((route) => route.path === unknown)).toBe(false)
    for (const address of ['/settings/devices/550e8400-e29b-41d4-a716-446655440000', '/旅行/私密税单', '/t', '']) {
      expect(routePattern(address)).toBe(unknown)
    }

    expect(routePattern('/')).toBe('/')
    expect(routePattern('//')).toBe('/')
    expect(routePattern('///')).toBe('/')
    expect(routePattern('/login/')).toBe('/login')
    expect(routePattern('/t/abc/')).toBe('/t/:taskId')
    expect(routePattern('/settings/connect/oauth/')).toBe('/settings/connect/oauth')
    expect(routePattern('/settings/connect/catalog/github//')).toBe('/settings/connect/catalog/:id')

    // An encoded slash and a broken escape are still one segment's worth of text under the wildcard.
    expect(routePattern('/settings/connect/smithery/owner%2frepo')).toBe('/settings/connect/:source/*')
    expect(routePattern('/settings/connect/smithery/%ZZ')).toBe('/settings/connect/:source/*')
    expect(routePattern('/settings/connect/install/smithery/owner%2Frepo/%ZZ')).toBe('/settings/connect/install/:source/*')
  })
})
