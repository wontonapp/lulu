// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MemoryRouter } from 'react-router'

import { FoldLong } from '../src/features/agents/fold-long'
import { Bubble } from '../src/features/chat/bubble'
import type { Round } from '../src/features/agents/model'
import { RoundBlock } from '../src/features/agents/round'

let height = 0

beforeEach(() => {
  // jsdom lays nothing out: the text's height is whatever the test says it is.
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => height)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} })
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  window.getSelection()?.removeAllRanges()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const folded = (box: HTMLElement): boolean => box.querySelector('[data-folded]') !== null

describe('a long message', () => {
  it('is cut short until the reader opens it', () => {
    height = 3000
    const { container } = render(<FoldLong>很长的一段话</FoldLong>)
    expect(folded(container)).toBe(true)

    fireEvent.click(screen.getByRole('button'))
    expect(folded(container)).toBe(false)
  })

  it('is cut short again the next time it is shown', () => {
    height = 3000
    const first = render(<FoldLong>很长的一段话</FoldLong>)
    fireEvent.click(screen.getByRole('button'))
    first.unmount()

    const { container } = render(<FoldLong>很长的一段话</FoldLong>)
    expect(folded(container)).toBe(true)
  })

  it('stays whole while it is still being written', () => {
    height = 3000
    const { container, rerender } = render(<FoldLong hold>很长的一段话</FoldLong>)
    expect(folded(container)).toBe(false)
    expect(screen.queryByRole('button')).toBeNull()

    rerender(<FoldLong hold={false}>很长的一段话</FoldLong>)
    expect(folded(container)).toBe(true)
  })

  it('leaves a short message alone', () => {
    height = 200
    const { container } = render(<FoldLong>一句话</FoldLong>)
    expect(folded(container)).toBe(false)
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('a folded bubble', () => {
  const mount = (onRetry: () => void = () => undefined) => {
    height = 3000
    const view = render(
      <Bubble copy="很长的一段话" at={new Date(2026, 11, 5, 9, 7).toISOString()}>
        <FoldLong>
          <p>很长的一段话</p>
          <a href="#plan">计划</a>
          <button type="button" onClick={onRetry}>
            重试
          </button>
        </FoldLong>
      </Bubble>,
    )
    return { ...view, text: screen.getByText('很长的一段话'), toggle: () => screen.getByRole('button', { expanded: !folded(view.container) }) }
  }
  const select = (node: HTMLElement): void => {
    const range = document.createRange()
    range.selectNodeContents(node)
    window.getSelection()?.addRange(range)
  }

  it('opens on a click anywhere on its text', () => {
    const { container, text } = mount()
    fireEvent.click(text)
    expect(folded(container)).toBe(false)
  })

  it('stays open when its text is clicked, and folds from the bar at the bottom', () => {
    const { container, text, toggle } = mount()
    fireEvent.click(text)
    fireEvent.click(text)
    expect(folded(container)).toBe(false)

    fireEvent.click(toggle())
    expect(folded(container)).toBe(true)
  })

  it('neither opens nor folds when a finger lifts after a long press', () => {
    vi.useFakeTimers()
    const { container, text, toggle } = mount()
    const press = (target: HTMLElement): void => {
      fireEvent.pointerDown(target, { pointerType: 'touch', clientX: 40, clientY: 40 })
      act(() => void vi.advanceTimersByTime(500))
      fireEvent.pointerUp(target, { pointerType: 'touch', clientX: 40, clientY: 40 })
      fireEvent.click(target)
    }
    press(text)
    expect(screen.getByRole('menu')).toBeTruthy()
    expect(folded(container)).toBe(true)

    fireEvent.pointerDown(document.body)
    fireEvent.pointerDown(text, { pointerType: 'touch', clientX: 40, clientY: 40 })
    fireEvent.pointerUp(text, { pointerType: 'touch', clientX: 40, clientY: 40 })
    fireEvent.click(text)
    expect(folded(container)).toBe(false)

    press(toggle())
    expect(folded(container)).toBe(false)
  })

  it('stays folded through a right click, and through the second one that asks for the browser’s menu', () => {
    const { container, text } = mount()
    expect(fireEvent.contextMenu(text, { button: 2, clientX: 40, clientY: 40 })).toBe(false)
    expect(screen.getByRole('menu')).toBeTruthy()
    expect(folded(container)).toBe(true)

    fireEvent.pointerDown(text, { button: 2, clientX: 41, clientY: 41 })
    expect(fireEvent.contextMenu(text, { button: 2, clientX: 41, clientY: 41 })).toBe(true)
    expect(folded(container)).toBe(true)
  })

  it('stays folded when the tap on it only puts a menu away', () => {
    const { container, text } = mount()
    fireEvent.contextMenu(text, { button: 2, clientX: 40, clientY: 40 })
    fireEvent.pointerDown(text, { button: 0, clientX: 200, clientY: 200 })
    fireEvent.click(text)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(folded(container)).toBe(true)

    fireEvent.pointerDown(text, { button: 0 })
    fireEvent.click(text)
    expect(folded(container)).toBe(false)
  })

  it('stays folded when the click ends a text selection', () => {
    const { container, text } = mount()
    select(text)
    fireEvent.pointerDown(text)
    fireEvent.click(text)
    expect(folded(container)).toBe(true)
  })

  it('stays folded when the click only clears a selection made earlier', () => {
    const { container, text } = mount()
    select(text)
    fireEvent.pointerDown(text)
    window.getSelection()?.removeAllRanges()
    fireEvent.click(text)
    expect(folded(container)).toBe(true)

    fireEvent.pointerDown(text)
    fireEvent.click(text)
    expect(folded(container)).toBe(false)
  })

  it('leaves a link or a button inside it to do its own job', () => {
    const retry = vi.fn()
    const { container } = mount(retry)
    fireEvent.click(screen.getByRole('link', { name: '计划' }))
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(retry).toHaveBeenCalledTimes(1)
    expect(folded(container)).toBe(true)
  })

  it('is opened and folded by a real button that says which state it is in, and the text is not part of it', () => {
    const { container, text, toggle } = mount()
    const down = toggle()
    expect(down).toBeInstanceOf(HTMLButtonElement)
    expect(down.getAttribute('aria-expanded')).toBe('false')
    expect(down.contains(text)).toBe(false)
    expect(text.closest('button, [role="button"]')).toBeNull()
    down.focus()
    expect(document.activeElement).toBe(down)

    fireEvent.click(down)
    const up = toggle()
    expect(up).toBeInstanceOf(HTMLButtonElement)
    expect(up.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(up)
    expect(folded(container)).toBe(true)
  })

  it('does nothing on a click when the message is short', () => {
    height = 200
    const { container } = render(
      <Bubble copy="一句话">
        <FoldLong>一句话</FoldLong>
      </Bubble>,
    )
    fireEvent.click(screen.getByText('一句话'))
    expect(folded(container)).toBe(false)
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('the top edge of a bubble', () => {
  // A list resting on its bottom edge: opening a message pushes its top up by
  // what it grew, unless the scroll position makes up for it.
  const GROWTH = 2000
  const stage = (thread: string) => {
    height = 3000
    const { container } = render(
      <div {...{ [thread]: '' }}>
        <FoldLong>很长的一段话</FoldLong>
      </div>,
    )
    const scroller = container.firstElementChild as HTMLElement
    const top = (): number => 300 - (folded(container) ? 0 : GROWTH) - scroller.scrollTop
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { top: this === scroller ? 0 : top(), bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }
    })
    return { container, top }
  }

  it.each(['data-conversation', 'data-dm-thread', 'data-group-thread'])('stays where it is when the message opens and folds (%s)', (thread) => {
    const { container, top } = stage(thread)
    const before = top()
    fireEvent.click(screen.getByRole('button'))
    expect(folded(container)).toBe(false)
    expect(top()).toBe(before)

    fireEvent.click(screen.getByRole('button'))
    expect(folded(container)).toBe(true)
    expect(top()).toBe(before)
  })
})

describe('a reply made of several pieces', () => {
  const round = (bubbles: Round['bubbles']): Round => ({ id: 'r1', user: null, bubbles, tasks: [], status: 'running', process: null })
  const file = { kind: 'deliverable', deliverable: { id: 'd1', name: '简报.md', path: '简报.md', size: 10, mime: 'text/markdown' } } as Round['bubbles'][number]
  const text = { kind: 'text', text: '很长的一段话' } as Round['bubbles'][number]

  it('keeps the piece still being written whole, whatever came before it', () => {
    height = 3000
    const { container } = render(
      <MemoryRouter>
        <RoundBlock round={round([file, text])} live />
      </MemoryRouter>,
    )
    expect(folded(container)).toBe(false)
  })
})

describe('how a reply is cut into bubbles', () => {
  const reply = (text: string) =>
    render(
      <MemoryRouter>
        <RoundBlock round={{ id: 'r1', user: null, bubbles: [{ kind: 'text', text }], tasks: [], status: 'done', process: null }} live={false} />
      </MemoryRouter>,
    ).container.querySelectorAll('[data-bubble]').length

  it('keeps a reply with headings in one bubble', () => {
    expect(reply('# 带新同事\n\n## 第一周\n\n先给地图，再给任务。\n\n## 第二周\n\n把活交出去，忍住不抢回来。')).toBe(1)
  })

  it('gives two short sentences a bubble each', () => {
    expect(reply('好的。\n\n我这就去查。')).toBe(2)
  })

  it('keeps a reply in one bubble while it is being written, and cuts it once it is done', () => {
    const view = (text: string, live: boolean) => (
      <MemoryRouter>
        <RoundBlock round={{ id: 'r1', user: null, bubbles: [{ kind: 'text', text }], tasks: [], status: live ? 'running' : 'done', process: null }} live={live} />
      </MemoryRouter>
    )
    const { container, rerender } = render(view('好的。\n\n#', true))
    const count = (): number => container.querySelectorAll('[data-bubble]').length
    expect(count()).toBe(1)
    rerender(view('好的。\n\n我这就去查。', true))
    expect(count()).toBe(1)
    rerender(view('好的。\n\n我这就去查。', false))
    expect(count()).toBe(2)
  })

  it('puts the pieces a reply was said in, around its tool calls, into one bubble, live and afterwards alike', () => {
    const said = ['好', '，阿泽。', '记下了，周五提醒你。'].map((text) => ({ kind: 'text', text }) as Round['bubbles'][number])
    const file = { kind: 'deliverable', deliverable: { id: 'd1', name: '简报.md', path: '简报.md', size: 10, mime: 'text/markdown' } } as Round['bubbles'][number]
    const view = (bubbles: Round['bubbles'], live: boolean) => (
      <MemoryRouter>
        <RoundBlock round={{ id: 'r1', user: null, bubbles, tasks: [], status: live ? 'running' : 'done', process: null }} live={live} />
      </MemoryRouter>
    )
    const { container, rerender } = render(view(said, true))
    const count = (): number => container.querySelectorAll('[data-bubble]').length
    expect(count()).toBe(1)
    rerender(view(said, false))
    expect(count()).toBe(1)
    // Something sent in between is a message of its own, and so is the text after it.
    rerender(view([said[0]!, file, said[2]!], false))
    expect(count()).toBe(2)
  })

  it('keeps a long or many-part reply whole', () => {
    expect(reply(`${'很长的一段话。'.repeat(20)}\n\n第二段。`)).toBe(1)
    expect(reply('一。\n\n二。\n\n三。\n\n四。')).toBe(1)
    expect(reply('要做三件事：\n\n- 买猫砂\n- 买猫粮')).toBe(1)
  })
})
