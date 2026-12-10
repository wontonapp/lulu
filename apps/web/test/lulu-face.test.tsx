// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LuluFace } from '../src/features/auth/lulu-face'

let reduced = false
let state: DocumentReadyState = 'complete'
let play = vi.fn(() => Promise.resolve())
let pause = vi.fn()
let hidden = false
let saveData = false
let visible: ((on: boolean) => void) | null = null

beforeEach(() => {
  reduced = false
  state = 'complete'
  play = vi.fn(() => Promise.resolve())
  HTMLMediaElement.prototype.play = play
  pause = vi.fn()
  HTMLMediaElement.prototype.pause = pause
  HTMLMediaElement.prototype.load = () => undefined
  hidden = false
  saveData = false
  visible = null
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  Object.defineProperty(navigator, 'connection', { configurable: true, get: () => ({ saveData }) })
  Object.defineProperty(document, 'readyState', { configurable: true, get: () => state })
  window.matchMedia = ((query: string) => ({
    matches: query.includes('reduced-motion') && reduced,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  delete (document as { readyState?: unknown }).readyState
  delete (document as { hidden?: unknown }).hidden
  delete (navigator as { connection?: unknown }).connection
  vi.unstubAllGlobals()
})

const clip = () => document.querySelector('video')
const still = () => document.querySelector('img')!
const mount = () => {
  render(<LuluFace />)
  fireEvent.load(still())
}

describe('the lulu on the sign-in pages', () => {
  it('shows only the still until the page has finished loading, then plays the clip', () => {
    state = 'loading'
    mount()
    expect(still().getAttribute('src')).toBeTruthy()
    expect(clip()).toBeNull()

    state = 'complete'
    act(() => void window.dispatchEvent(new Event('load')))
    const video = clip()!
    expect(video.getAttribute('src')).toBeTruthy()
    expect(play).toHaveBeenCalled()
    expect(video.muted).toBe(true)
    expect(video.loop).toBe(true)
    expect(video.controls).toBe(false)
    expect(video.hasAttribute('playsinline')).toBe(true)
  })

  it('waits for the still to arrive before asking for the clip', () => {
    render(<LuluFace />)
    expect(clip()).toBeNull()
    fireEvent.load(still())
    expect(clip()).not.toBeNull()
  })

  it('keeps the still in view until the clip has a frame on screen', () => {
    mount()
    expect(still().hidden).toBe(false)
    const video = clip()!
    Object.defineProperty(video, 'currentTime', { configurable: true, get: () => 0.1 })
    fireEvent.timeUpdate(video)
    expect(still().hidden).toBe(true)
  })

  it('never asks for the clip when the reader wants less motion', () => {
    reduced = true
    mount()
    expect(clip()).toBeNull()
    expect(play).not.toHaveBeenCalled()
  })

  it('stays on the still when the clip cannot be loaded', () => {
    mount()
    fireEvent.error(clip()!)
    expect(clip()).toBeNull()
    expect(still().hidden).toBe(false)
  })

  it('takes the clip away when the browser refuses to play', async () => {
    play = vi.fn(() => Promise.reject(new DOMException('no', 'NotAllowedError')))
    HTMLMediaElement.prototype.play = play
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mount()
    await act(() => Promise.resolve())
    expect(clip()).toBeNull()
    expect(still().hidden).toBe(false)
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
  })

  it('never asks for the clip when the reader saves data', () => {
    saveData = true
    mount()
    expect(clip()).toBeNull()
  })

  it('plays only while it is on screen', () => {
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {
        visible = (on) => this.report([{ isIntersecting: on }])
      }
      observe() {}
      disconnect() {}
    })
    mount()
    expect(clip()).toBeNull()
    act(() => visible!(true))
    expect(clip()).not.toBeNull()
    act(() => visible!(false))
    expect(clip()).toBeNull()
    expect(pause).toHaveBeenCalled()
  })

  it('pauses in a background tab and goes on when the tab comes back', () => {
    mount()
    expect(play).toHaveBeenCalledTimes(1)
    hidden = true
    fireEvent(document, new Event('visibilitychange'))
    expect(pause).toHaveBeenCalledTimes(1)
    hidden = false
    fireEvent(document, new Event('visibilitychange'))
    expect(play).toHaveBeenCalledTimes(2)
  })

  it('stops the clip and lets go of it when the page is left', () => {
    const view = render(<LuluFace />)
    fireEvent.load(still())
    const video = clip()!
    view.unmount()
    expect(pause).toHaveBeenCalled()
    expect(video.hasAttribute('src')).toBe(false)
  })
})
