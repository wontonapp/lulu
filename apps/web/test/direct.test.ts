// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function setPermission(state: 'granted' | 'prompt' | 'denied' | null): void {
  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: state
      ? { query: async () => ({ state, addEventListener: () => undefined }) }
      : undefined,
  })
}

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  vi.resetModules()
})

describe('direct fast lane', () => {
  it('auto-probes when the browser has no local-network permission', async () => {
    setPermission(null)
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/config') return reply({ direct: { app: 'https://lan.zing.atelier.test', preview: 'https://lan.page.atelier.test', box: 'b1' } })
      return reply({ box: 'b1' })
    })
    vi.stubGlobal('fetch', fetchMock)
    const direct = await import('../src/lib/direct')
    await direct.startDirect()
    expect(direct.directState().status).toBe('ready')
  })

  it('stays on the relay from the prompt state until the offer is accepted', async () => {
    setPermission('prompt')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/config') return reply({ direct: { app: 'https://lan.zing.atelier.test', preview: 'https://lan.page.atelier.test', box: 'b1' } })
      return reply({ box: 'b1' })
    })
    vi.stubGlobal('fetch', fetchMock)
    const direct = await import('../src/lib/direct')
    await direct.startDirect()
    expect(direct.directState().status).toBe('ask')
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('https://lan'))).toBe(false)
    await direct.enableDirect()
    expect(direct.directState().status).toBe('ready')
  })

  it('remembers "不用了" so the offer does not come back', async () => {
    setPermission('prompt')
    vi.stubGlobal('fetch', vi.fn(async () => reply({ direct: { app: 'https://lan.zing.atelier.test', preview: 'https://lan.page.atelier.test', box: 'b1' } })))
    const first = await import('../src/lib/direct')
    await first.startDirect()
    first.disableDirect()
    vi.resetModules()
    const second = await import('../src/lib/direct')
    await second.startDirect()
    expect(second.directState().status).toBe('off')
  })

  it('retries a failed heavy request on the relay and parks the lane', async () => {
    setPermission('granted')
    const relay = vi.fn(async () => reply({ files: [] }))
    let ping = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/config') return reply({ direct: { app: 'https://lan.zing.atelier.test', preview: 'https://lan.page.atelier.test', box: 'b1' } })
      if (url.endsWith('/ping')) return ping++ === 0 ? reply({ box: 'b1' }) : reply({}, 500)
      if (url.endsWith('/api/direct/ticket')) return reply({ ticket: 't', expiresAt: new Date(Date.now() + 600_000).toISOString() })
      if (url.startsWith('https://lan.')) throw new TypeError('fetch failed')
      return relay()
    }))
    vi.stubGlobal('AbortSignal', Object.assign(AbortSignal, { timeout: () => new AbortController().signal }))
    const direct = await import('../src/lib/direct')
    await direct.startDirect()
    expect(direct.directState().status).toBe('ready')
    const response = await direct.directFetch('/api/tasks/t1/files/upload', 't1', { method: 'POST' })
    expect(response.ok).toBe(true)
    expect(relay).toHaveBeenCalledTimes(1)
    expect(direct.directState().status).toBe('unavailable')
  })


  it('joins a ticket with & and leaves the path alone without a task id', async () => {
    setPermission('granted')
    const ticketCalls = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/config') return reply({ direct: { app: 'https://lan.zing.atelier.test', preview: 'https://lan.page.atelier.test', box: 'b1' } })
      if (url.endsWith('/ping')) return reply({ box: 'b1' })
      if (url.endsWith('/api/direct/ticket')) {
        ticketCalls()
        return reply({ ticket: 'tk', expiresAt: new Date(Date.now() + 600_000).toISOString() })
      }
      return reply({})
    }))
    vi.stubGlobal('AbortSignal', Object.assign(AbortSignal, { timeout: () => new AbortController().signal }))
    const direct = await import('../src/lib/direct')
    await direct.startDirect()
    const path = '/api/deliverables/id/x/download?token=share'
    expect(await direct.directDownload(path, 't1')).toBe(`https://lan.zing.atelier.test${path}&ticket=tk`)
    expect(await direct.directDownload(path, '')).toBe(path)
    expect(ticketCalls).toHaveBeenCalledTimes(1)
  })
})
