// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const alpha = { webm: '/idle.webm', hevc: '/idle.mov' }
const clip = { name: 'idle.mp4', url: '/idle.mp4', poster: '/idle.jpg', alpha }

function ua(value: string): void {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value })
}

const chromium = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36'
const safari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15'

/** The still's rendered opacity and accessibility state, independent of class names. */
function expectStill(still: Element, shown: boolean): void {
  expect((still as HTMLElement).style.opacity).toBe(shown ? '1' : '0')
  expect(still.getAttribute('aria-hidden')).toBe(shown ? null : 'true')
}

function frames(): void {
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: class {
      constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.callback([{ isIntersecting: true }])
      }
      disconnect() {
        /* nothing */
      }
    },
  })
}

beforeEach(() => {
  frames()
  ua(chromium)
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('transparent clip selection', () => {
  it('uses WebM on Chromium even when the user agent says Safari', async () => {
    vi.resetModules()
    const { alphaUrl } = await import('../src/features/pets/alpha')
    expect(alphaUrl(clip)).toBe('/idle.webm')
  })

  it('uses HEVC on Safari when the codec probe says yes', async () => {
    ua(safari)
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably')
    vi.resetModules()
    const { alphaUrl } = await import('../src/features/pets/alpha')
    expect(alphaUrl(clip)).toBe('/idle.mov')
  })

  it('has no transparent source on Safari while the HEVC file is missing', async () => {
    ua(safari)
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably')
    vi.resetModules()
    const { alphaUrl } = await import('../src/features/pets/alpha')
    expect(alphaUrl({ alpha: { webm: '/idle.webm' } })).toBeNull()
  })

  it('keeps Safari on the opaque clip, poster and plate without HEVC', async () => {
    ua(safari)
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably')
    vi.resetModules()
    const { Stage } = await import('../src/features/pets/media')
    const { container } = render(<Stage clip={{ ...clip, alpha: { webm: '/idle.webm' } }} portrait="/portrait-alpha.webp" transparent alt="小白" />)
    const video = container.querySelector('video')!
    expect(video.getAttribute('src')).toBe('/idle.mp4')
    expect(container.querySelector('img')!.getAttribute('src')).toBe('/idle.jpg')
    expect(container.querySelector('.pet-frame-alpha')).toBeNull()
    expect(container.querySelector('.pet-ground')).toBeNull()
  })

  it('hides the still under an alpha clip until the clip fails', async () => {
    vi.resetModules()
    const { Stage } = await import('../src/features/pets/media')
    const { container } = render(<Stage clip={clip} portrait="/portrait-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    const still = container.querySelector('[data-still]')!
    const video = container.querySelector('video')!
    expectStill(still, true)
    fireEvent.loadedData(video)
    await waitFor(() => expectStill(still, false))
    fireEvent.error(video)
    await waitFor(() => expect(container.querySelector('video')!.getAttribute('src')).toBe('/idle.mp4'))
    expectStill(container.querySelector('[data-still]')!, true)
  })

  it('brings the cover still back without a fade when the pointer leaves', async () => {
    vi.resetModules()
    const { Cover } = await import('../src/features/pets/media')
    const { container } = render(<Cover clip={clip} portrait="/portrait-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    const box = container.querySelector('.pet-frame')!
    const still = container.querySelector('[data-still]')!
    fireEvent.mouseEnter(box)
    const video = container.querySelector('video')!
    fireEvent.loadedData(video)
    await waitFor(() => expectStill(still, false))
    fireEvent.mouseLeave(box)
    await waitFor(() => expectStill(container.querySelector('[data-still]')!, true))
    expect(container.querySelector('[data-still]')!.className).not.toContain('transition-opacity')
  })

  it('brings the still back when the action has played out or its clip breaks', async () => {
    vi.resetModules()
    const { AgentStage } = await import('../src/features/agents/avatar')
    const { container, rerender } = render(<AgentStage clip={clip} motion portrait="/portrait-alpha.webp" fallback="/portrait.png" transparent name="小白" />)
    const video = container.querySelector('video')!
    fireEvent.loadedData(video)
    await waitFor(() => expectStill(container.querySelector('[data-still]')!, false))
    rerender(<AgentStage clip={clip} portrait="/portrait-alpha.webp" fallback="/portrait.png" transparent name="小白" />)
    // The pass on screen runs out first.
    fireEvent.ended(container.querySelector('video')!)
    await waitFor(() => expectStill(container.querySelector('[data-still]')!, true))
    rerender(<AgentStage clip={clip} motion portrait="/portrait-alpha.webp" fallback="/portrait.png" transparent name="小白" />)
    fireEvent.loadedData(container.querySelector('video')!)
    await waitFor(() => expectStill(container.querySelector('[data-still]')!, false))
    fireEvent.error(container.querySelector('video')!)
    await waitFor(() => expect(container.querySelector('video')!.getAttribute('src')).toBe('/idle.mp4'))
    expectStill(container.querySelector('[data-still]')!, true)
  })

  it('drops the transparent plate when the still falls back before any frame', async () => {
    vi.resetModules()
    const { AgentStage } = await import('../src/features/agents/avatar')
    const { container } = render(<AgentStage clip={clip} motion portrait="/portrait-alpha.webp" fallback="/portrait.png" transparent name="小白" />)
    expect(container.querySelector('.pet-frame-alpha')).not.toBeNull()
    fireEvent.error(container.querySelector('[data-still] img')!)
    await waitFor(() => expect(container.querySelector('[data-still] img')!.getAttribute('src')).toBe('/idle.jpg'))
    expect(container.querySelector('.pet-frame-alpha')).toBeNull()
  })

  it('keeps the still visible under an opaque clip', async () => {
    vi.resetModules()
    const { Stage } = await import('../src/features/pets/media')
    const { container } = render(<Stage clip={{ name: 'idle.mp4', url: '/idle.mp4', poster: '/idle.jpg' }} portrait="/portrait.png" alt="小白" />)
    const video = container.querySelector('video')!
    fireEvent.loadedData(video)
    await waitFor(() => expectStill(container.querySelector('[data-still]')!, true))
  })

  it('keeps the cover still hidden when another alpha clip is already decoded', async () => {
    vi.resetModules()
    const { Cover } = await import('../src/features/pets/media')
    const next = { name: 'working-alpha.mp4', url: '/working.mp4', poster: '/working.jpg', alpha: { webm: '/working.webm' } }
    const { container, rerender } = render(<Cover clip={clip} portrait="/portrait-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    fireEvent.mouseEnter(container.querySelector('.pet-frame')!)
    fireEvent.loadedData(container.querySelector('video')!)
    await waitFor(() => expectStill(container.querySelector('[data-still]')!, false))
    rerender(<Cover clip={clip} portrait="/other-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    expectStill(container.querySelector('[data-still]')!, false)
    Object.defineProperty(container.querySelector('video')!, 'readyState', { configurable: true, value: 2 })
    rerender(<Cover clip={next} portrait="/portrait-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    await waitFor(() => expect(container.querySelector('video')!.getAttribute('src')).toBe('/working.webm'))
    expectStill(container.querySelector('[data-still]')!, false)
  })

  it('brings the cover still back at once when another alpha clip is not decoded', async () => {
    vi.resetModules()
    const { Cover } = await import('../src/features/pets/media')
    const next = { name: 'working-alpha.mp4', url: '/working.mp4', poster: '/working.jpg', alpha: { webm: '/working.webm' } }
    const { container, rerender } = render(<Cover clip={clip} portrait="/portrait-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    fireEvent.mouseEnter(container.querySelector('.pet-frame')!)
    fireEvent.loadedData(container.querySelector('video')!)
    await waitFor(() => expectStill(container.querySelector('[data-still]')!, false))
    Object.defineProperty(container.querySelector('video')!, 'readyState', { configurable: true, value: 0 })
    rerender(<Cover clip={next} portrait="/portrait-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    await waitFor(() => expect(container.querySelector('video')!.getAttribute('src')).toBe('/working.webm'))
    const still = container.querySelector('[data-still]')!
    expectStill(still, true)
    expect(still.className).not.toContain('transition-opacity')
    Object.defineProperty(container.querySelector('video')!, 'readyState', { configurable: true, value: 0 })
    rerender(<Cover clip={clip} portrait="/portrait-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    await waitFor(() => expect(container.querySelector('video')!.getAttribute('src')).toBe('/idle.webm'))
    expectStill(container.querySelector('[data-still]')!, true)
    expect(container.querySelector('video')!.style.opacity).toBe('0')
  })

  it('restores the alpha plate after a still error when the token replays it', async () => {
    vi.resetModules()
    const { Stage } = await import('../src/features/pets/media')
    const { container, rerender } = render(<Stage clip={clip} portrait="/portrait-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    fireEvent.error(container.querySelector('[data-still] img')!)
    await waitFor(() => expect(container.querySelector('.pet-frame-alpha')).toBeNull())
    rerender(<Stage clip={clip} token={1} portrait="/portrait-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    await waitFor(() => expect(container.querySelector('.pet-frame-alpha')).not.toBeNull())
  })

  it('replays the opaque fallback and drops the transparent plate after a video error', async () => {
    vi.resetModules()
    const { Stage } = await import('../src/features/pets/media')
    const play = vi.mocked(HTMLMediaElement.prototype.play)
    const { container } = render(<Stage clip={clip} portrait="/portrait-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    const video = container.querySelector('video')!
    expect(video.getAttribute('src')).toBe('/idle.webm')
    expect(container.querySelector('.pet-ground')).not.toBeNull()
    fireEvent.error(video)
    await waitFor(() => expect(container.querySelector('video')!.getAttribute('src')).toBe('/idle.mp4'))
    expect(container.querySelector('.pet-frame-alpha')).toBeNull()
    expect(container.querySelector('.pet-ground')).toBeNull()
    expect(play.mock.calls.length).toBeGreaterThan(1)
  })

  it('replays the opaque fallback after a Cover hover error', async () => {
    vi.resetModules()
    const { Cover } = await import('../src/features/pets/media')
    const play = vi.mocked(HTMLMediaElement.prototype.play)
    const { container } = render(<Cover clip={clip} portrait="/portrait-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    fireEvent.mouseEnter(container.firstChild as Element)
    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    fireEvent.error(container.querySelector('video')!)
    await waitFor(() => expect(container.querySelector('video')!.getAttribute('src')).toBe('/idle.mp4'))
    expect(container.querySelector('.pet-frame-alpha')).toBeNull()
    expect(container.querySelector('.pet-ground')).toBeNull()
    expect(play.mock.calls.length).toBeGreaterThan(1)
  })

  it('does not loop forever when both renditions fail in AgentStage', async () => {
    vi.resetModules()
    const { AgentStage } = await import('../src/features/agents/avatar')
    const play = vi.mocked(HTMLMediaElement.prototype.play)
    const { container } = render(<AgentStage clip={clip} motion portrait="/portrait-alpha.webp" fallback="/portrait.png" transparent name="小白" />)
    const first = container.querySelector('video')!
    fireEvent.error(first)
    await waitFor(() => expect(container.querySelector('video')!.getAttribute('src')).toBe('/idle.mp4'))
    fireEvent.error(container.querySelector('video')!)
    await waitFor(() => expect(container.querySelector('video')).toBeNull())
    const calls = play.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(play.mock.calls.length).toBe(calls)
    expect(container.querySelector('.pet-frame-alpha')).toBeNull()
    expect(container.querySelector('.pet-ground')).toBeNull()
  })

  it('keeps the Cover still above the drawn head and hides the head on a static transparent portrait', async () => {
    vi.resetModules()
    const { Cover } = await import('../src/features/pets/media')
    const first = render(<Cover clip={{ ...clip, alpha: undefined }} portrait="/portrait.png" portraitFallback="/fallback.png" alt="旧角色" />)
    expect(first.container.querySelector('img')!.className).toContain('absolute')
    cleanup()
    const { container } = render(<Cover portrait="/portrait-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    fireEvent.load(container.querySelector('img')!)
    expect(container.querySelectorAll('[data-cat-head]').length).toBe(0)
  })

  it('hides the drawn head after an image loads even without the transparent prop', async () => {
    vi.resetModules()
    const { LuluImage } = await import('../src/components/cat-head')
    const { container } = render(<LuluImage src="/opaque.png" alt="旧角色" className="size-full" />)
    fireEvent.load(container.querySelector('img')!)
    expect(container.querySelector('[data-cat-head]')).toBeNull()
  })

  it('remounts the video from the retry button after both renditions fail', async () => {
    vi.resetModules()
    const { Stage } = await import('../src/features/pets/media')
    const play = vi.mocked(HTMLMediaElement.prototype.play)
    const { container } = render(<Stage clip={clip} portrait="/portrait-alpha.webp" portraitFallback="/portrait.png" transparent alt="小白" />)
    fireEvent.error(container.querySelector('video')!)
    await waitFor(() => expect(container.querySelector('video')!.getAttribute('src')).toBe('/idle.mp4'))
    fireEvent.error(container.querySelector('video')!)
    await waitFor(() => expect(container.querySelector('video')).toBeNull())
    const before = play.mock.calls.length
    fireEvent.click(container.querySelector('button')!)
    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    expect(play.mock.calls.length).toBeGreaterThan(before)
  })

  it('drops transparent styling when AgentStage falls back in the static state', async () => {
    vi.resetModules()
    const { AgentStage } = await import('../src/features/agents/avatar')
    const { container } = render(<AgentStage clip={clip} portrait="/portrait-alpha.webp" fallback="/portrait.png" transparent name="小白" />)
    fireEvent.error(container.querySelector('img')!)
    await waitFor(() => expect(container.querySelector('img')!.getAttribute('src')).toBe('/idle.jpg'))
    expect(container.querySelector('.pet-frame-alpha')).toBeNull()
    expect(container.querySelector('.pet-ground')).toBeNull()
  })

  it('keeps a loaded image visible when only the fallback prop changes', async () => {
    vi.resetModules()
    const { LuluImage } = await import('../src/components/cat-head')
    const { container, rerender } = render(<LuluImage src="/opaque.png" fallback="/first.png" alt="旧角色" className="size-full" />)
    fireEvent.load(container.querySelector('img')!)
    rerender(<LuluImage src="/opaque.png" fallback="/second.png" alt="旧角色" className="size-full" />)
    expect(container.querySelector('img')!.className).toContain('opacity-100')
    expect(container.querySelector('[data-cat-head]')).toBeNull()
  })

  it('does not flash the old fallback or head when src switches', async () => {
    vi.resetModules()
    const { LuluImage } = await import('../src/components/cat-head')
    const { container, rerender } = render(<LuluImage src="/broken.png" fallback="/old.png" alt="旧角色" className="size-full" />)
    fireEvent.error(container.querySelector('img')!)
    await waitFor(() => expect(container.querySelector('img')!.getAttribute('src')).toBe('/old.png'))
    rerender(<LuluImage src="/new.png" fallback="/old.png" alt="旧角色" className="size-full" />)
    expect(container.querySelector('img')!.getAttribute('src')).toBe('/new.png')
    expect(container.querySelector('[data-cat-head]')).toBeNull()
  })

  it('shows the head when src equals fallback and both fail', async () => {
    vi.resetModules()
    const { LuluImage } = await import('../src/components/cat-head')
    const { container } = render(<LuluImage src="/same.png" fallback="/same.png" alt="旧角色" className="size-full" />)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('[data-cat-head]')).not.toBeNull()
  })

  it('drops transparent styling when a static portrait falls back', async () => {
    vi.resetModules()
    const { AgentAvatar } = await import('../src/features/agents/avatar')
    const { container } = render(<AgentAvatar src="/portrait-alpha.webp" fallback="/portrait.png" name="小白" transparent />)
    const img = container.querySelector('img')!
    fireEvent.error(img)
    await waitFor(() => expect(container.querySelector('img')!.getAttribute('src')).toBe('/portrait.png'))
    expect(container.querySelector('.pet-frame-alpha')).toBeNull()
    expect(container.querySelector('.pet-ground')).toBeNull()
  })
})
