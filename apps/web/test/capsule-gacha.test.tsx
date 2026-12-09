// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router'

import { displayTone } from '../src/features/pets/capsule/tone'
import { MachinePage } from '../src/features/pets/machine-page'

const world = vi.hoisted(() => ({
  webgl: true,
  stageBreaks: false,
  calm: false,
  contextLost: false,
  kind: 'character',
  color: '#7fae7a',
  tones: [] as string[],
  plays: [] as Array<{ tier: number; portrait: string | null; finish: () => void }>,
}))

vi.mock('../src/features/pets/capsule/support', () => ({ canRenderCapsule: () => world.webgl }))
vi.mock('../src/features/pets/capsule/stage', () => ({
  mountStage: (_host: HTMLElement, tone: string, onLost: () => void) => {
    if (world.stageBreaks) throw new Error('no context')
    world.tones.push(tone)
    return {
      play: (tier: number, portrait: string | null) => {
        if (world.contextLost) {
          onLost()
          return Promise.resolve()
        }
        return new Promise<void>((finish) => { world.plays.push({ tier, portrait, finish }) })
      },
      reset: () => undefined,
      setTone: () => undefined,
      release: () => undefined,
    }
  },
}))

const PRICE = 37
const PRIZE = '狐狸七号'

beforeEach(() => {
  world.webgl = true
  world.stageBreaks = false
  world.calm = false
  world.contextLost = false
  world.kind = 'character'
  world.color = '#7fae7a'
  world.tones = []
  world.plays = []
  vi.stubGlobal('matchMedia', () => ({ matches: world.calm, addEventListener: () => undefined, removeEventListener: () => undefined }))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** Serves the page; `opens` answers each draw in turn. Returns how many draws were asked for. */
function serve(opens: Array<() => Response>): () => number {
  let asked = 0
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/api/mint/machines/m1/open')) return (opens[asked++] ?? (() => json({ error: { code: 'unavailable', message: 'x' } }, 500)))()
    if (url.endsWith('/api/mint/machines/m1')) {
      return json({
        machine: {
          id: 'm1', title: '森林', kind: world.kind, category: 'theme', color: world.color, price: PRICE, ownedFrame: false,
          pity: { rareIn: 10, hiddenIn: null }, total: 2,
          entries: [
            { id: 'bunny', tier: 'common', name: '兔子', material: true, portrait: null, clip: null, probability: 80, owned: false },
            { id: 'fox', tier: 'rare', name: '狐狸', material: true, portrait: null, clip: null, probability: 20, owned: false },
          ],
        },
      })
    }
    if (url.includes('/api/mint/credits')) return json({ tradable: 500, bound: 0, total: 500 })
    if (url.endsWith('/api/mint/opens')) return json({ opens: [] })
    return json({})
  }))
  return () => asked
}

const won = (tier: string, portrait: string | null = '/api/portrait/fox.webp') => (): Response => json({
  item: { manifest: { name: PRIZE }, portrait },
  tier, duplicate: false, frame: false, repeat: false, pet: { id: 'p1', name: PRIZE },
  progress: { owned: 1, total: 2 },
  pity: { rareIn: 10, hiddenIn: null },
})
const broken = (): Response => json({ error: { code: 'upstream_error', message: 'boom' } }, 502)

function buttons(): HTMLButtonElement[] {
  return screen.getAllByRole<HTMLButtonElement>('button')
}

/** The pay button is the one that names the price. */
async function payButton(): Promise<HTMLButtonElement> {
  return waitFor(() => {
    const found = buttons().find((button) => button.textContent?.includes(String(PRICE)) && !button.disabled)
    if (!found) throw new Error('no enabled pay button')
    return found
  })
}

/** Hue in degrees and saturation of a #rrggbb colour. */
function hueOf(color: string): { hue: number; saturation: number } {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255) as [number, number, number]
  const max = Math.max(r, g, b)
  const spread = max - Math.min(r, g, b)
  const light = max - spread / 2
  const hue = spread === 0 ? 0 : 60 * (max === r ? ((g - b) / spread + 6) % 6 : max === g ? (b - r) / spread + 2 : (r - g) / spread + 4)
  return { hue, saturation: spread === 0 ? 0 : spread / (1 - Math.abs(2 * light - 1)) }
}
const orange = (color: string): boolean => hueOf(color).hue >= 15 && hueOf(color).hue <= 45 && hueOf(color).saturation > 0.25

/** Clicks each candidate until one of them asks for another draw. */
async function clickUntilAsked(candidates: HTMLButtonElement[], asked: () => number, want: number): Promise<void> {
  for (const button of candidates) {
    if (!button.isConnected || button.disabled) continue
    fireEvent.click(button)
    const done = await waitFor(() => { if (asked() < want) throw new Error('not yet') }, { timeout: 300 }).then(() => true, () => false)
    if (done) return
  }
  throw new Error('no button asked for another draw')
}

function shown(): boolean {
  return screen.queryByRole('dialog')?.textContent?.includes(PRIZE) === true
}

async function open(): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/pets/machines/m1']}>
        <Routes>
          <Route path="/pets/machines/:id" element={<MachinePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await payButton()
}

describe('capsule machine draw', () => {
  it.each([['common', 1], ['rare', 3], ['hidden', 5]])('plays a %s result in shell palette %i and shows the prize only once the capsule is open', async (tier, palette) => {
    serve([won(tier)])
    await open()
    fireEvent.click(await payButton())

    await waitFor(() => expect(world.plays).toHaveLength(1))
    expect(world.plays[0]).toMatchObject({ tier: palette, portrait: '/api/portrait/fox.webp' })
    expect(shown()).toBe(false)

    world.plays[0]!.finish()
    await waitFor(() => expect(shown()).toBe(true))
  })

  it('starts no animation when the draw fails and lets the same page try again', async () => {
    const asked = serve([broken, won('rare')])
    await open()
    const before = new Set(buttons())
    fireEvent.click(await payButton())

    await waitFor(() => expect(buttons().some((button) => !before.has(button))).toBe(true))
    expect(asked()).toBe(1)
    expect(world.plays).toHaveLength(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect((await payButton()).disabled).toBe(false)

    await clickUntilAsked(buttons().filter((button) => !before.has(button)), asked, 2)
    await waitFor(() => expect(world.plays).toHaveLength(1))
    expect(buttons().every((button) => before.has(button))).toBe(true)
    world.plays[0]!.finish()
    await waitFor(() => expect(shown()).toBe(true))
  })

  it('does not start a second draw while a capsule is still opening', async () => {
    const asked = serve([won('common'), won('common')])
    await open()
    const pay = await payButton()
    fireEvent.click(pay)
    await waitFor(() => expect(world.plays).toHaveLength(1))

    for (const button of buttons()) fireEvent.click(button)
    expect(asked()).toBe(1)
    world.plays[0]!.finish()
    await waitFor(() => expect(shown()).toBe(true))
  })

  it('draws again from the result card', async () => {
    const asked = serve([won('common'), won('rare')])
    await open()
    fireEvent.click(await payButton())
    await waitFor(() => expect(world.plays).toHaveLength(1))
    world.plays[0]!.finish()
    await waitFor(() => expect(shown()).toBe(true))

    const card = screen.getByRole('dialog')
    await clickUntilAsked([...card.querySelectorAll<HTMLButtonElement>('button')].filter((button) => button.textContent?.includes(String(PRICE))), asked, 2)
    await waitFor(() => expect(world.plays).toHaveLength(2))
    expect(shown()).toBe(false)
    expect(world.plays[1]!.tier).toBe(3)
    world.plays[1]!.finish()
    await waitFor(() => expect(shown()).toBe(true))
  })

  it('draws when the machine itself is pressed', async () => {
    const asked = serve([won('common')])
    await open()
    await clickUntilAsked(buttons().filter((button) => !button.textContent), asked, 1)
    await waitFor(() => expect(world.plays).toHaveLength(1))
  })

  it('opens a potion capsule without a portrait even when the item carries one', async () => {
    world.kind = 'transform'
    serve([won('common', '/api/portrait/potion.png')])
    await open()
    fireEvent.click(await payButton())

    await waitFor(() => expect(world.plays).toHaveLength(1))
    expect(world.plays[0]!.portrait).toBeNull()
  })

  it('never paints the machine orange, whatever the theme colour says', async () => {
    world.color = '#d98e54'
    serve([])
    await open()

    await waitFor(() => expect(world.tones).toHaveLength(1))
    expect(orange(world.tones[0]!)).toBe(false)
    for (const color of ['#d98e54', '#c9a06a', '#ff8a00', '#e07b39']) expect(orange(displayTone(color))).toBe(false)
    for (const color of ['#8f7cc4', '#7fae7a', '#6fa8c9', '#d96b6b', '#e8a0b4']) expect(displayTone(color)).toBe(color)
  })

  it('falls back to the flat page and still shows the prize when the GL context is gone', async () => {
    world.contextLost = true
    const asked = serve([won('rare'), won('rare')])
    await open()
    fireEvent.click(await payButton())

    await waitFor(() => expect(shown()).toBe(true))
    expect(asked()).toBe(1)
    expect(world.plays).toHaveLength(0)

    world.contextLost = false
    const card = screen.getByRole('dialog')
    await clickUntilAsked([...card.querySelectorAll<HTMLButtonElement>('button')].filter((button) => button.textContent?.includes(String(PRICE))), asked, 2)
    await waitFor(() => expect(shown()).toBe(true), { timeout: 4_000 })
    expect(world.plays).toHaveLength(0)
  })

  it('goes straight to the prize under reduced motion', async () => {
    world.calm = true
    serve([won('rare')])
    await open()
    fireEvent.click(await payButton())

    await waitFor(() => expect(shown()).toBe(true))
    expect(world.plays).toHaveLength(0)
  })

  it('keeps the flat page working without WebGL2', async () => {
    world.webgl = false
    serve([won('rare')])
    await open()
    fireEvent.click(await payButton())

    await waitFor(() => expect(shown()).toBe(true), { timeout: 4_000 })
    expect(world.plays).toHaveLength(0)
  })

  it('falls back to the flat page when the stage cannot start', async () => {
    world.stageBreaks = true
    serve([won('rare')])
    await open()
    fireEvent.click(await payButton())

    await waitFor(() => expect(shown()).toBe(true), { timeout: 4_000 })
    expect(world.plays).toHaveLength(0)
  })
})
