// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AgentStage } from '../src/features/agents/avatar'
import { Stage } from '../src/features/pets/media'

type Notify = (entries: { isIntersecting: boolean }[]) => void
let notify: Notify | null = null

beforeEach(() => {
  HTMLMediaElement.prototype.play = () => Promise.resolve()
  HTMLMediaElement.prototype.pause = () => undefined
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
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: class {
      constructor(callback: Notify) {
        notify = callback
      }
      observe() {
        notify?.([])
      }
      disconnect() {
        /* nothing */
      }
    },
  })
})

afterEach(() => {
  cleanup()
  notify = null
  Object.defineProperty(navigator, 'connection', { configurable: true, value: undefined })
})

const clip = { name: 'idle', url: '/clip.mp4', poster: '/frame.jpg' }
const seen = (value: boolean) => act(() => notify?.([{ isIntersecting: value }]))

describe('video only where it pays', () => {
  it('chat avatar shows the first frame instead of a video', () => {
    render(<AgentStage clip={clip} portrait="/portrait.png" name="小灰" />)
    expect(document.querySelector('video')).toBeNull()
    expect(screen.getByAltText('小灰').getAttribute('src')).toBe('/frame.jpg')
  })

  it('pet stage waits until it is on screen', async () => {
    render(<Stage clip={clip} alt="小灰" />)
    expect(document.querySelector('video')).toBeNull()

    seen(true)
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull())
  })

  it('save-data keeps the poster until a tap', async () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } })
    render(<Stage clip={clip} alt="小灰" />)
    seen(true)
    await Promise.resolve()
    expect(document.querySelector('video')).toBeNull()

    fireEvent.click(screen.getByAltText('小灰'))
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull())
  })
})
