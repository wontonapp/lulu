// @vitest-environment jsdom
import fc from 'fast-check'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const reply = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
const APP = 'https://lan.zing.atelier.test'
const path = fc.tuple(fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/), fc.boolean()).map(([file, query]) => `/api/tasks/t1/files/${file}.bin${query ? '?download=1' : ''}`)

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  vi.resetModules()
})

describe('direct download tickets', () => {
  it('an empty task id always stays on the same-origin path', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/config') return reply({ direct: { app: APP, preview: 'https://lan.page.atelier.test', box: 'b1' } })
      if (url.startsWith('/api/direct/ticket')) return reply({ ticket: 'tk' })
      return reply({ box: 'b1' })
    }))
    const direct = await import('../src/lib/direct')
    await direct.startDirect()
    await fc.assert(
      fc.asyncProperty(path, async (target) => {
        expect(await direct.directDownload(target, '')).toBe(target)
      }),
      { numRuns: RUNS },
    )
  })

  it('a real task id appends one encoded ticket with the right separator', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/config') return reply({ direct: { app: APP, preview: 'https://lan.page.atelier.test', box: 'b1' } })
      if (url.startsWith('/api/direct/ticket')) return reply({ ticket: 'tk+/=' })
      return reply({ box: 'b1' })
    })
    vi.stubGlobal('fetch', fetchMock)
    const direct = await import('../src/lib/direct')
    await direct.startDirect()
    await fc.assert(
      fc.asyncProperty(path, async (target) => {
        const out = await direct.directDownload(target, 't1')
        expect(out.startsWith(`${APP}${target}`)).toBe(true)
        expect(out.endsWith(`${target.includes('?') ? '&' : '?'}ticket=${encodeURIComponent('tk+/=')}`)).toBe(true)
        expect(out.split('ticket=')).toHaveLength(2)
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 4)) },
    )
  })

  it('before the lane is ready the path is untouched', async () => {
    const direct = await import('../src/lib/direct')
    await fc.assert(
      fc.asyncProperty(path, async (target) => {
        expect(await direct.directDownload(target, 't1')).toBe(target)
      }),
      { numRuns: RUNS },
    )
  })
})
