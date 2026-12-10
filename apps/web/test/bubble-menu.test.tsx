// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Bubble } from '../src/features/chat/bubble'

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  window.getSelection()?.removeAllRanges()
  vi.restoreAllMocks()
})

const at = new Date(2026, 11, 5, 9, 7).toISOString()

describe('the menu on a bubble', () => {
  const mount = () => {
    const copied: string[] = []
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } })
    render(
      <Bubble at={at} copy="周五见">
        周五见 <a href="https://example.com/plan">计划</a>
      </Bubble>,
    )
    return { copied, bubble: screen.getByText(/周五见/) }
  }

  it('opens on a right click and holds the browser’s menu back', () => {
    const { bubble } = mount()
    expect(fireEvent.contextMenu(bubble, { button: 2, clientX: 40, clientY: 40 })).toBe(false)
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('gives way to the browser’s menu on a second right click in the same place', () => {
    const { bubble } = mount()
    fireEvent.contextMenu(bubble, { button: 2, clientX: 40, clientY: 40 })
    fireEvent.pointerDown(bubble, { button: 2, clientX: 42, clientY: 41 })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(fireEvent.contextMenu(bubble, { button: 2, clientX: 42, clientY: 41 })).toBe(true)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('opens again for a right click somewhere else', () => {
    const { bubble } = mount()
    fireEvent.contextMenu(bubble, { button: 2, clientX: 40, clientY: 40 })
    fireEvent.pointerDown(bubble, { button: 2, clientX: 240, clientY: 140 })
    expect(fireEvent.contextMenu(bubble, { button: 2, clientX: 240, clientY: 140 })).toBe(false)
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('leaves selected text to the browser’s menu', () => {
    const { bubble } = mount()
    const range = document.createRange()
    range.selectNodeContents(bubble)
    window.getSelection()?.addRange(range)
    expect(fireEvent.contextMenu(bubble, { button: 2, clientX: 40, clientY: 40 })).toBe(true)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('closes on Escape, on a press outside and when the page scrolls', () => {
    const { bubble } = mount()
    fireEvent.contextMenu(bubble, { button: 2, clientX: 40, clientY: 40 })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.contextMenu(bubble, { button: 2, clientX: 40, clientY: 40 })
    fireEvent.pointerDown(document.body, { button: 0 })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.contextMenu(bubble, { button: 2, clientX: 40, clientY: 40 })
    fireEvent.scroll(window)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('copies the message from the keyboard and hands focus back', async () => {
    const { copied, bubble } = mount()
    const box = bubble.closest<HTMLElement>('[data-bubble]')!
    box.focus()
    fireEvent.contextMenu(box, { button: 0 })
    const items = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(items.at(-1))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[0])
    fireEvent.click(items[0]!)
    await vi.waitFor(() => expect(copied).toEqual(['周五见']))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(box)
  })

  it('offers the address of a link that was right-clicked', async () => {
    const { copied } = mount()
    fireEvent.contextMenu(screen.getByRole('link'), { button: 2, clientX: 40, clientY: 40 })
    fireEvent.click(screen.getAllByRole('menuitem')[1]!)
    await vi.waitFor(() => expect(copied).toEqual(['https://example.com/plan']))
  })

  it('opens under a resting finger', () => {
    vi.useFakeTimers()
    const { bubble } = mount()
    fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 40, clientY: 40 })
    vi.advanceTimersByTime(300)
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.pointerMove(bubble, { pointerType: 'touch', clientX: 41, clientY: 42 })
    vi.advanceTimersByTime(300)
    vi.useRealTimers()
    return screen.findByRole('menu')
  })

  const longPress = (bubble: HTMLElement) => {
    vi.useFakeTimers()
    fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 40, clientY: 40 })
    act(() => void vi.advanceTimersByTime(500))
    vi.useRealTimers()
  }

  it('copies from the menu a long press opened, though no click followed the press', async () => {
    const { copied, bubble } = mount()
    longPress(bubble)
    fireEvent.pointerUp(bubble, { pointerType: 'touch' })
    fireEvent.click(screen.getAllByRole('menuitem')[0]!)
    await vi.waitFor(() => expect(copied).toEqual(['周五见']))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('lets the next tap on the bubble through after the menu was dismissed', () => {
    vi.useFakeTimers()
    const { bubble } = mount()
    const followed = vi.fn((event: Event) => event.preventDefault())
    screen.getByRole('link').addEventListener('click', followed)
    fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 40, clientY: 40 })
    act(() => void vi.advanceTimersByTime(500))
    fireEvent.pointerUp(bubble, { pointerType: 'touch' })
    fireEvent.pointerDown(document.body, { button: 0 })
    act(() => void vi.advanceTimersByTime(1000))
    vi.useRealTimers()
    fireEvent.pointerDown(screen.getByRole('link'), { pointerType: 'touch', clientX: 40, clientY: 40 })
    fireEvent.click(screen.getByRole('link'))
    expect(followed).toHaveBeenCalledTimes(1)
  })

  it('does nothing else with the press that puts the menu away', () => {
    const { bubble } = mount()
    const followed = vi.fn((event: Event) => event.preventDefault())
    screen.getByRole('link').addEventListener('click', followed)
    fireEvent.contextMenu(bubble, { button: 2, clientX: 40, clientY: 40 })
    fireEvent.pointerDown(screen.getByRole('link'), { button: 0 })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(screen.getByRole('link'))
    expect(followed).not.toHaveBeenCalled()

    fireEvent.pointerDown(screen.getByRole('link'), { button: 0 })
    fireEvent.click(screen.getByRole('link'))
    expect(followed).toHaveBeenCalledTimes(1)
  })

  it('keeps the link shut after a second long press that came right behind the first', () => {
    vi.useFakeTimers()
    const { bubble } = mount()
    const followed = vi.fn((event: Event) => event.preventDefault())
    screen.getByRole('link').addEventListener('click', followed)
    fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 40, clientY: 40 })
    act(() => void vi.advanceTimersByTime(500))
    fireEvent.pointerUp(bubble, { pointerType: 'touch' })
    fireEvent.pointerDown(document.body, { button: 0 })

    act(() => void vi.advanceTimersByTime(50))
    fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 40, clientY: 40 })
    act(() => void vi.advanceTimersByTime(250))
    fireEvent.contextMenu(bubble, { button: 0, clientX: 40, clientY: 40 })
    act(() => void vi.advanceTimersByTime(150))
    fireEvent.pointerUp(bubble, { pointerType: 'touch' })
    fireEvent.click(screen.getByRole('link'))
    expect(followed).not.toHaveBeenCalled()
  })

  it('lets a keyboard click through after a press that put the menu away without a click', () => {
    const { bubble } = mount()
    const followed = vi.fn((event: Event) => event.preventDefault())
    screen.getByRole('link').addEventListener('click', followed)
    fireEvent.contextMenu(bubble, { button: 2, clientX: 40, clientY: 40 })
    fireEvent.pointerDown(document.body, { button: 0 })
    fireEvent.pointerCancel(document.body)
    fireEvent.keyDown(screen.getByRole('link'), { key: 'Enter' })
    fireEvent.click(screen.getByRole('link'))
    expect(followed).toHaveBeenCalledTimes(1)
  })

  it('hands focus back to the bubble without scrolling to it', () => {
    const { bubble } = mount()
    const box = bubble.closest<HTMLElement>('[data-bubble]')!
    const focus = vi.spyOn(box, 'focus')
    box.focus()
    fireEvent.keyDown(box, { key: 'F10', shiftKey: true })
    focus.mockClear()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  })

  it('stays open, and holds the browser’s menu back, when the phone sends its own long-press event', () => {
    vi.useFakeTimers()
    const { bubble } = mount()
    fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 40, clientY: 40 })
    act(() => void vi.advanceTimersByTime(500))
    const held = !fireEvent.contextMenu(bubble, { button: 0, clientX: 40, clientY: 40 })
    vi.useRealTimers()
    expect(held).toBe(true)
    expect(screen.getAllByRole('menu')).toHaveLength(1)
  })

  it('opens once when the phone’s long-press event comes before the timer', () => {
    vi.useFakeTimers()
    const { bubble } = mount()
    fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 40, clientY: 40 })
    act(() => void vi.advanceTimersByTime(300))
    expect(fireEvent.contextMenu(bubble, { button: 0, clientX: 40, clientY: 40 })).toBe(false)
    act(() => void vi.advanceTimersByTime(600))
    vi.useRealTimers()
    expect(screen.getAllByRole('menu')).toHaveLength(1)
  })

  it('opens from the keyboard where no context menu event is sent for the keys', () => {
    const { bubble } = mount()
    const box = bubble.closest<HTMLElement>('[data-bubble]')!
    box.focus()
    expect(fireEvent.keyDown(box, { key: 'F10', shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[0])
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(box)
  })

  it('stays shut when the finger was scrolling', () => {
    vi.useFakeTimers()
    const { bubble } = mount()
    fireEvent.pointerDown(bubble, { pointerType: 'touch', clientX: 40, clientY: 40 })
    fireEvent.pointerMove(bubble, { pointerType: 'touch', clientX: 40, clientY: 90 })
    vi.advanceTimersByTime(1000)
    vi.useRealTimers()
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
