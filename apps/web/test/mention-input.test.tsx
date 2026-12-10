// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRef } from 'react'

import type { Dictation } from '../src/features/chat/use-dictation'
import { DictationRows } from '../src/features/chat/voice-input'
import { MentionInput, type MentionHandle } from '../src/features/groups/mention-input'

afterEach(cleanup)

function voice(overrides: Partial<Dictation>): Dictation {
  return {
    enabled: true,
    maxSeconds: 120,
    phase: 'idle',
    mode: 'insert',
    seconds: '0:00',
    level: 0,
    error: null,
    selectionChars: 0,
    edited: false,
    retryable: false,
    discard: () => undefined,
    liveText: '',
    liveError: false,
    start: () => undefined,
    retry: () => undefined,
    undo: () => undefined,
    finish: async () => undefined,
    ...overrides,
  }
}

describe('the mention box selection', () => {
  it('reports UTF-16 offsets so an emoji before the range does not shift it', () => {
    const handle = createRef<MentionHandle>()
    const { container } = render(
      <MentionInput value="👍 你好世界" onChange={() => undefined} onSubmit={() => undefined} options={[]} placeholder="说" handle={handle} />,
    )
    const root = container.querySelector('[role="textbox"]') as HTMLElement
    const text = root.firstChild as Text
    const range = document.createRange()
    range.setStart(text, 3)
    range.setEnd(text, 5)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    expect(handle.current?.selection()).toEqual({ start: 3, end: 5 })
    // A JS slice at these offsets is exactly the two selected characters.
    expect('👍 你好世界'.slice(3, 5)).toBe('你好')
  })
})

describe('inserting near a mention', () => {
  it('keeps the chip when text is inserted after it', async () => {
    const handle = createRef<MentionHandle>()
    const changes: string[] = []
    const { container } = render(
      <MentionInput value="@[user:u1] 你好" onChange={(value) => changes.push(value)} onSubmit={() => undefined} options={[{ token: 'user:u1', label: '阿木', image: null, agent: false }]} placeholder="说" handle={handle} />,
    )
    expect(container.querySelector('[data-token]')).toBeTruthy()
    handle.current?.replace(11, 11, '新')
    await waitFor(() => expect(changes.at(-1)).toBe('@[user:u1] 新你好'))
  })
})

describe('where the caret goes when the text changes from outside', () => {
  const box = (): HTMLElement => screen.getByRole('textbox')
  const caretAt = (): number | undefined => {
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0 || !box().contains(selection.anchorNode)) return undefined
    const range = document.createRange()
    range.selectNodeContents(box())
    range.setEnd(selection.anchorNode!, selection.anchorOffset)
    return range.toString().length
  }

  it('follows the new text to its end while the box is being typed in', () => {
    const { rerender } = render(<MentionInput value="你好" onChange={() => undefined} onSubmit={() => undefined} options={[]} placeholder="说" />)
    box().focus()
    rerender(<MentionInput value="你好世界" onChange={() => undefined} onSubmit={() => undefined} options={[]} placeholder="说" />)
    expect(caretAt()).toBe(4)
  })

  it('selects what the caller asked for and takes focus, even from outside the box', () => {
    const handle = createRef<MentionHandle>()
    const { rerender } = render(<MentionInput value="你好" onChange={() => undefined} onSubmit={() => undefined} options={[]} placeholder="说" handle={handle} />)
    expect(document.activeElement).not.toBe(box())
    handle.current?.select(2, 4)
    rerender(<MentionInput value="你好世界" onChange={() => undefined} onSubmit={() => undefined} options={[]} placeholder="说" handle={handle} />)
    expect(document.activeElement).toBe(box())
    expect(window.getSelection()?.getRangeAt(0).toString()).toBe('世界')
  })
})

describe('the idle row', () => {
  it('leaves nothing after a clean dictation', () => {
    render(<DictationRows voice={voice({})} />)
    expect(document.body.textContent).toBe('')
  })
})

describe('picking from the @ list with the keyboard', () => {
  const people = [
    { token: 'user:u1', label: '阿木', image: null, agent: false },
    { token: 'lulu:u1', label: '阿木的小白', image: null, agent: true },
    { token: 'user:me', label: '我', image: null, agent: false },
    { token: 'lulu:me', label: '我的小灰', image: null, agent: true, mine: true },
  ]

  function type(box: HTMLElement) {
    box.focus()
    box.textContent = '@'
    const caret = document.createRange()
    caret.selectNodeContents(box)
    caret.collapse(false)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(caret)
    fireEvent.input(box)
  }

  function open(options = people) {
    let text = ''
    const submit = vi.fn()
    render(<MentionInput value="" onChange={(value) => { text = value }} onSubmit={submit} options={options} placeholder="说" />)
    const box = screen.getByRole('textbox')
    type(box)
    return { box, submit, text: () => text }
  }
  const selectedOption = (): HTMLElement | undefined => screen.getAllByRole('option').find((option) => option.getAttribute('aria-selected') === 'true')

  it('opens on my own Lulu, or the first entry when there is none', () => {
    const { box } = open()
    expect(selectedOption()?.textContent).toMatch(/我的小灰$/)
    expect(box.getAttribute('aria-activedescendant')).toBe(selectedOption()?.id)
    cleanup()
    open(people.map(({ mine, ...rest }) => rest))
    expect(selectedOption()?.textContent).toMatch(/阿木$/)
  })

  it('moves with the arrow keys and wraps around', () => {
    const { box } = open()
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(selectedOption()?.textContent).toMatch(/阿木$/)
    fireEvent.keyDown(box, { key: 'ArrowUp' })
    expect(selectedOption()?.textContent).toMatch(/我的小灰$/)
    fireEvent.keyUp(box, { key: 'ArrowUp' })
    expect(selectedOption()?.textContent).toMatch(/我的小灰$/)
  })

  it('Enter picks the highlighted entry, adds a space, closes the list and does not send', () => {
    const { box, submit, text } = open()
    fireEvent.keyDown(box, { key: 'ArrowUp' })
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 })
    expect(text()).toBe('@[user:me] ')
    expect(submit).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.keyUp(box, { key: 'Enter' })
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 })
    expect(submit).toHaveBeenCalledOnce()
  })

  it('a click picks the same way as Enter', () => {
    const { text } = open()
    fireEvent.mouseDown(screen.getByRole('option', { name: /阿木的小白/ }))
    expect(text()).toBe('@[lulu:u1] ')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('Escape closes the list and a following Enter sends', () => {
    const { box, submit } = open()
    fireEvent.keyDown(box, { key: 'Escape' })
    fireEvent.keyUp(box, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 })
    expect(submit).toHaveBeenCalledOnce()
  })

  it('Enter sends when nothing in the list matches', () => {
    const { box, submit } = open([])
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 })
    expect(submit).toHaveBeenCalledOnce()
  })

  it('the Enter that Safari sends right after an IME word lands neither picks nor sends', () => {
    const { box, submit, text } = open()
    fireEvent.compositionStart(box)
    fireEvent.compositionEnd(box)
    const enter = createEvent.keyDown(box, { key: 'Enter', keyCode: 13 })
    fireEvent(box, enter)
    expect(enter.defaultPrevented).toBe(true)
    expect(text()).toBe('@')
    expect(submit).not.toHaveBeenCalled()
  })

  it('Escape inside the IME leaves the list open', () => {
    const { box } = open()
    fireEvent.compositionStart(box)
    fireEvent.keyDown(box, { key: 'Escape', keyCode: 229 })
    expect(screen.getByRole('listbox')).toBeTruthy()
  })

  it('leaves arrows and Enter to the IME while composing', () => {
    const { box, submit, text } = open()
    fireEvent.compositionStart(box)
    const down = createEvent.keyDown(box, { key: 'ArrowDown', keyCode: 229 })
    fireEvent(box, down)
    expect(down.defaultPrevented).toBe(false)
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })
    expect(text()).toBe('@')
    expect(submit).not.toHaveBeenCalled()
  })
})
