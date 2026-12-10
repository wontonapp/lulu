// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router'
import { forwardRef, useEffect, useImperativeHandle, useState } from 'react'

import { displayTone } from '../src/features/pets/capsule/tone'
import { setMotionEnabled } from '../src/lib/motion'
import { forgetMotionChoice, systemMotion } from './motion-system'
import { MachinePage } from '../src/features/pets/machine-page'

const world = vi.hoisted(() => ({
  webgl: true,
  stageBreaks: false,
  contextLost: false,
  kind: 'character',
  credits: 500,
  color: '#7fae7a',
  tones: [] as string[],
  plays: [] as Array<{ tier: number; portrait: string | null; owned: number; finish: () => void }>,
}))

vi.mock('../src/features/pets/capsule/support', () => ({ canRenderCapsule: () => world.webgl, resetCapsuleSupport: () => undefined }))
vi.mock('../src/features/pets/capsule/starpull', () => ({
  StarPull: forwardRef(function MockStarPull(props: { onDone: () => void; onUnavailable: () => void; onDraw: () => void; onKeep: () => void; onAction: (action: 'send' | 'trade' | 'sell') => void }, ref) {
    const [played, setPlayed] = useState(false)
    useEffect(() => { if (world.stageBreaks) props.onUnavailable() }, [])
    useImperativeHandle(ref, () => ({
      play: (prize: { rarity: string; portrait: string | null; owned: number }) => {
        setPlayed(false)
        if (world.contextLost) { props.onUnavailable(); return }
        world.plays.push({ tier: prize.rarity === 'hidden' ? 5 : prize.rarity === 'rare' ? 3 : 1, portrait: prize.portrait, owned: prize.owned, finish: () => { setPlayed(true); props.onDone() } })
      },
      reset: () => undefined,
    }))
    return <div>{played && <span>{PRIZE}<button type="button" onClick={() => props.onAction('send')}>送</button></span>}<button type="button" data-scene onClick={props.onDraw}>场景</button></div>
  }),
}))

const sys = systemMotion()

const PRICE = 37
const PRIZE = '狐狸七号'

beforeEach(() => {
  world.webgl = true
  world.stageBreaks = false
  world.contextLost = false
  world.kind = 'character'
  world.credits = 500
  world.color = '#7fae7a'
  world.tones = []
  world.plays = []
  sys.set(false)
  forgetMotionChoice()
  vi.stubGlobal('matchMedia', () => sys.list)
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
    if (url.includes('/api/mint/credits')) return json({ tradable: world.credits, bound: 0, total: world.credits })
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
  return document.body.textContent?.includes(PRIZE) === true
}

const drawButton = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('[data-track="gacha.draw"]')!
const actionButtons = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>('button:not([data-track]):not([data-scene]):not([aria-label])')]
const againButton = (): HTMLButtonElement => [...document.querySelector('[role="dialog"]')!.querySelectorAll<HTMLButtonElement>('button:not(:disabled):not([data-slot="dialog-close"])')].at(-1)!

async function open(withPay = true): Promise<void> {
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
  if (withPay) await payButton()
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

  it('shows the server progress once, without adding a duplicate point', async () => {
    serve([() => json({ item: { manifest: { name: PRIZE }, portrait: null }, tier: 'common', duplicate: true, frame: false, repeat: false, pet: { id: 'p1', name: PRIZE }, progress: { owned: 2, total: 2 }, pity: { rareIn: null, hiddenIn: null } })])
    await open()
    fireEvent.click(await payButton())
    await waitFor(() => expect(world.plays).toHaveLength(1))
    world.plays[0]!.finish()
    expect(world.plays[0]!.owned).toBe(2)
  })

  it('says what happened and offers a retry when the scene cannot start, while draws still work', async () => {
    world.stageBreaks = true
    const asked = serve([won('common')])
    await open()
    await waitFor(() => expect(actionButtons().length).toBeGreaterThan(0))
    fireEvent.click(await payButton())
    await waitFor(() => expect(asked()).toBe(1))
  })

  it('retries the scene from the flat fallback', async () => {
    world.stageBreaks = true
    serve([won('common')])
    await open()
    await waitFor(() => expect(actionButtons().length).toBeGreaterThan(0))
    world.stageBreaks = false
    world.webgl = true
    fireEvent.click(actionButtons()[0]!)
    await waitFor(() => expect(document.querySelector('[data-scene]')).not.toBeNull(), { timeout: 3_000 })
  })

  it('blocks a new draw when points are short', async () => {
    world.credits = 0
    const asked = serve([won('common')])
    await open(false)
    await waitFor(() => expect(drawButton().disabled).toBe(true))
    expect(asked()).toBe(0)
  })

  it('opens one action dialog and returns to the result card', async () => {
    serve([won('common')])
    await open()
    fireEvent.click(await payButton())
    await waitFor(() => expect(world.plays).toHaveLength(1))
    world.plays[0]!.finish()
    await waitFor(() => expect(shown()).toBe(true))
    const before = document.querySelectorAll('button').length
    const gift = await waitFor(() => {
      const found = [...document.querySelectorAll('button')].find((button) => button.textContent === '送')
      if (!found) throw new Error('no gift')
      return found
    })
    fireEvent.click(gift)
    const dialog = await waitFor(() => {
      const found = document.querySelector('[role="dialog"]')
      if (!found) throw new Error('no dialog')
      return found
    })
    const inside = dialog.querySelectorAll('button').length
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    expect(document.querySelectorAll('button').length).toBe(before + inside)
    fireEvent.click([...document.querySelectorAll('button')].find((button) => button.textContent === '取消')!)
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
  })

  it('unlocks the button when the server reports a repeat', async () => {
    world.webgl = false
    const asked = serve([() => json({ repeat: true })])
    await open()
    fireEvent.click(await payButton())
    await waitFor(() => expect(asked()).toBe(1))
    await waitFor(() => expect(buttons().some((button) => button.textContent?.includes(String(PRICE)) && !button.disabled)).toBe(true))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('draws again from the result card', async () => {
    const asked = serve([won('common'), won('rare')])
    await open()
    fireEvent.click(await payButton())
    await waitFor(() => expect(world.plays).toHaveLength(1))
    world.plays[0]!.finish()
    await waitFor(() => expect(shown()).toBe(true))

    await clickUntilAsked([drawButton()], asked, 2)
    await waitFor(() => expect(world.plays).toHaveLength(2))
    expect(shown()).toBe(false)
    expect(world.plays[1]!.tier).toBe(3)
    world.plays[1]!.finish()
    await waitFor(() => expect(shown()).toBe(true))
  })

  it('draws when the machine itself is pressed', async () => {
    const asked = serve([won('common')])
    await open()
    await clickUntilAsked([document.querySelector<HTMLButtonElement>('[data-scene]')!], asked, 1)
    await waitFor(() => expect(world.plays).toHaveLength(1))
  })

  it('opens a potion through the old flat page, never the scene', async () => {
    world.kind = 'transform'
    serve([won('common', '/api/portrait/potion.png')])
    await open()
    fireEvent.click(await payButton())

    await waitFor(() => expect(shown()).toBe(true), { timeout: 3000 })
    expect(world.plays).toHaveLength(0)
  })

  it('never paints the machine orange, whatever the theme colour says', async () => {
    world.color = '#d98e54'
    serve([])
    await open()

    await waitFor(() => expect(world.plays).toHaveLength(0))
    for (const tone of ['#8f7cc4']) expect(orange(tone)).toBe(false)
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
    await clickUntilAsked([drawButton()], asked, 2)
    await waitFor(() => expect(shown()).toBe(true), { timeout: 4_000 })
    expect(world.plays).toHaveLength(0)
  })

  it('still hands reduced-motion results to the scene and shows them when it finishes', async () => {
    sys.set(true)
    serve([won('rare')])
    await open()
    fireEvent.click(await payButton())

    await waitFor(() => expect(world.plays).toHaveLength(1))
    world.plays[0]!.finish()
    await waitFor(() => expect(shown()).toBe(true))
  })

  it('does not warn about the missing 3D scene on a potion machine', async () => {
    world.kind = 'transform'
    world.webgl = false
    serve([won('common')])
    await open()
    expect(actionButtons()).toHaveLength(0)
  })

  it('draws a potion twice in WebGL without losing the first result or doubling the cabinet', async () => {
    world.kind = 'transform'
    const asked = serve([won('common'), won('rare')])
    await open()
    fireEvent.click(await payButton())
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
    expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain(PRIZE)
    expect(drawButton().disabled).toBe(true)
    expect(document.querySelectorAll('[title="兔子"]')).toHaveLength(1)
    await waitFor(() => expect(document.querySelector('[role="dialog"]')!.textContent).toContain(PRIZE), { timeout: 2_000 })
    const again = againButton()
    fireEvent.click(again)
    await waitFor(() => expect(asked()).toBe(2))
  })

  it('draws twice on the flat page without locking after the first', async () => {
    world.webgl = false
    const asked = serve([won('common'), won('rare')])
    await open()
    fireEvent.click(await payButton())
    await waitFor(() => expect(shown()).toBe(true), { timeout: 3000 })
    const again = await payButton()
    fireEvent.click(again)
    await waitFor(() => expect(asked()).toBe(2))
    expect(world.plays).toHaveLength(0)
  })

  it('goes straight to the prize when the in-app motion switch is off, though the system allows motion', async () => {
    setMotionEnabled(false)
    serve([won('rare')])
    await open()
    fireEvent.click(await payButton())

    await waitFor(() => expect(shown()).toBe(true))
    expect(world.plays).toHaveLength(0)
  })

  it('plays the capsule when the switch is on even if the system asks for reduced motion', async () => {
    sys.set(true)
    setMotionEnabled(true)
    serve([won('rare')])
    await open()
    fireEvent.click(await payButton())

    await waitFor(() => expect(world.plays).toHaveLength(1))
  })

  it('keeps the flat page working without WebGL2', async () => {
    world.webgl = false
    serve([won('rare')])
    await open()
    fireEvent.click(await payButton())

    await waitFor(() => expect(shown()).toBe(true), { timeout: 4_000 })
    expect(world.plays).toHaveLength(0)
  })

  it('falls back to the flat page when the scene cannot start', async () => {
    world.stageBreaks = true
    serve([won('rare')])
    await open()
    fireEvent.click(await payButton())

    await waitFor(() => expect(shown()).toBe(true), { timeout: 4_000 })
    expect(world.plays).toHaveLength(0)
  })
})
