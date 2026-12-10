// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { forgetImages } from '../src/components/cat-head/blur'
import { AgentStage } from '../src/features/agents/avatar'
import { Cover } from '../src/features/pets/media'

const play = vi.fn(() => Promise.resolve())
let ready = 0

beforeEach(() => {
  play.mockReset()
  play.mockImplementation(() => Promise.resolve())
  ready = 0
  HTMLMediaElement.prototype.play = play
  HTMLMediaElement.prototype.pause = () => undefined
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { configurable: true, get: () => ready })
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  forgetImages()
})

const clip = { name: 'idle', url: '/clip.mp4', poster: '/frame.jpg', kind: 'video' as const }
const other = { name: 'idle', url: '/other.mp4', poster: '/frame.jpg', kind: 'video' as const }
const head = () => document.querySelector('[data-cat-head]')
const still = (src: string) => document.querySelector(`img[src="${src}"]`)
const video = () => document.querySelector('video')
/** What the eye gets: the clip is in the frame, or the still under it is. */
const clipVisible = () => video() !== null && video()!.style.opacity === '1'
const settle = () => act(async () => { await Promise.resolve() })

describe('a pet clip that is still loading', () => {
  it('keeps the still picture and draws no stand-in head from hover until the first frame, and after leaving', () => {
    const { container } = render(<Cover clip={clip} portrait="/portrait.png" alt="小白" />)
    const frame = container.firstElementChild!
    fireEvent.load(still('/frame.jpg')!)
    expect(head()).toBeNull()

    fireEvent.mouseEnter(frame)
    expect(video()).not.toBeNull()
    expect(clipVisible()).toBe(false)
    expect(still('/frame.jpg')).not.toBeNull()
    expect(head()).toBeNull()

    fireEvent.loadedData(video()!)
    expect(clipVisible()).toBe(true)
    expect(head()).toBeNull()

    fireEvent.mouseLeave(frame)
    expect(video()).toBeNull()
    expect(still('/frame.jpg')).not.toBeNull()
    expect(head()).toBeNull()
  })

  it.each([
    ['canplay', (node: HTMLVideoElement) => fireEvent.canPlay(node)],
    ['playing', (node: HTMLVideoElement) => fireEvent.playing(node)],
    ['timeupdate', (node: HTMLVideoElement) => fireEvent.timeUpdate(node)],
  ])('shows a clip that plays without ever announcing its first frame (%s)', (_name, announce) => {
    const { container } = render(<Cover clip={clip} portrait="/portrait.png" alt="小白" />)
    fireEvent.mouseEnter(container.firstElementChild!)
    expect(clipVisible()).toBe(false)
    announce(video()!)
    expect(clipVisible()).toBe(true)
  })

  it('shows a clip that already has its frame when it is asked for', () => {
    ready = 4
    const { container } = render(<Cover clip={clip} portrait="/portrait.png" alt="小白" />)
    fireEvent.mouseEnter(container.firstElementChild!)
    expect(clipVisible()).toBe(true)
  })

  it('hides the clip again when another one takes its place, until that one has a frame', () => {
    const { container, rerender } = render(<Cover clip={clip} portrait="/portrait.png" alt="小白" />)
    fireEvent.mouseEnter(container.firstElementChild!)
    fireEvent.loadedData(video()!)
    expect(clipVisible()).toBe(true)

    rerender(<Cover clip={other} portrait="/portrait.png" alt="小白" />)
    expect(video()!.getAttribute('src')).toBe('/other.mp4')
    expect(clipVisible()).toBe(false)
    expect(still('/frame.jpg')).not.toBeNull()

    fireEvent.playing(video()!)
    expect(clipVisible()).toBe(true)
  })

  it('hides a clip that comes back before the one in between had a frame', () => {
    const { container, rerender } = render(<Cover clip={clip} portrait="/portrait.png" alt="小白" />)
    fireEvent.mouseEnter(container.firstElementChild!)
    fireEvent.loadedData(video()!)
    rerender(<Cover clip={other} portrait="/portrait.png" alt="小白" />)
    rerender(<Cover clip={clip} portrait="/portrait.png" alt="小白" />)
    expect(clipVisible()).toBe(false)
    fireEvent.loadedData(video()!)
    expect(clipVisible()).toBe(true)
  })

  it('does not take a late answer from a clip it already left for playing', async () => {
    let answer: () => void = () => undefined
    play.mockImplementationOnce(() => new Promise<void>((resolve) => { answer = resolve }))
    const { container } = render(<Cover clip={clip} portrait="/portrait.png" alt="小白" />)
    const frame = container.firstElementChild!
    fireEvent.mouseEnter(frame)
    fireEvent.mouseLeave(frame)
    answer()
    await settle()

    // Were it taken for playing, this press would pause instead of asking for the clip.
    fireEvent.click(screen.getByRole('button'))
    await settle()
    expect(play).toHaveBeenCalledTimes(2)
  })

  it('falls back to the still, not the head, when the clip cannot be played', () => {
    const { container } = render(<Cover clip={clip} portrait="/portrait.png" alt="小白" />)
    fireEvent.load(still('/frame.jpg')!)
    fireEvent.mouseEnter(container.firstElementChild!)
    fireEvent.error(video()!)
    expect(video()).toBeNull()
    expect(still('/frame.jpg')).not.toBeNull()
    expect(head()).toBeNull()
  })

  it('tries the clip again on the next hover after it failed', () => {
    const { container } = render(<Cover clip={clip} portrait="/portrait.png" alt="小白" />)
    const frame = container.firstElementChild!
    fireEvent.mouseEnter(frame)
    fireEvent.error(video()!)
    fireEvent.mouseLeave(frame)
    play.mockClear()

    fireEvent.mouseEnter(frame)
    expect(video()).not.toBeNull()
    expect(play).toHaveBeenCalledTimes(1)
  })

  it('lets the play button be pressed again after the browser refused to play', async () => {
    play.mockImplementation(() => Promise.reject(new DOMException('refused', 'NotAllowedError')))
    render(<Cover clip={clip} portrait="/portrait.png" alt="小白" />)
    fireEvent.click(screen.getByRole('button'))
    await settle()
    expect(play).toHaveBeenCalledTimes(1)

    play.mockImplementation(() => Promise.resolve())
    fireEvent.click(screen.getByRole('button'))
    await settle()
    expect(play).toHaveBeenCalledTimes(2)
    fireEvent.playing(video()!)
    expect(clipVisible()).toBe(true)
  })

  it('tries the portrait when the first frame is missing, and draws the head only when no picture loads', () => {
    render(<Cover clip={clip} portrait="/portrait.png" alt="小白" />)
    fireEvent.error(still('/frame.jpg')!)
    expect(still('/portrait.png')).not.toBeNull()
    expect(head()).toBeNull()
    fireEvent.error(still('/portrait.png')!)
    expect(head()).not.toBeNull()
  })

  it('draws the head when there is no picture at all', () => {
    render(<Cover alt="还没有" />)
    expect(head()).not.toBeNull()
  })

  it('keeps the still under the moving avatar until its clip has a frame', () => {
    render(<AgentStage clip={clip} portrait="/portrait.png" name="小白" motion />)
    expect(clipVisible()).toBe(false)
    expect(still('/frame.jpg')).not.toBeNull()
    expect(head()).toBeNull()
    fireEvent.loadedData(video()!)
    expect(clipVisible()).toBe(true)
  })
})
