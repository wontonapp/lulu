// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useInputSuggestions } from '../src/features/suggest/composer/engine'
import type { SuggestionProvider } from '../src/features/suggest/types'

function provider(id: SuggestionProvider['id'], priority: number, text: string): SuggestionProvider {
  return {
    id,
    priority,
    debounceMs: 0,
    canHandle: () => true,
    suggest: () => [{ id, source: id, mode: 'suffix', insertText: text, chipLabel: text, confidence: 1 }],
  }
}

function Harness({ providers, mobile }: { providers: SuggestionProvider[]; mobile: boolean }) {
  const [text, setText] = useState('')
  const [cursor, setCursor] = useState<number | null>(0)
  const ref = useRef<HTMLInputElement>(null)
  const engine = useInputSuggestions({
    providers,
    base: { chatId: 't1', chatKind: 'main', projectId: null },
    text,
    cursor,
    isMobile: mobile,
    enabled: true,
    setText,
    focus: () => ref.current?.focus(),
  })
  return (
    <>
      <input
        ref={ref}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setCursor(event.target.value.length)
        }}
        aria-label="box"
      />
      <span data-testid="ghost">{engine.ghost ?? ''}</span>
      <button type="button" onClick={engine.compositionStart}>开始组字</button>
      <button type="button" onClick={engine.compositionEnd}>组字结束</button>
      <button type="button" onClick={() => setCursor(1)}>光标到中间</button>
      {engine.chips.map((chip) => (
        <button key={chip.id} type="button" onClick={() => engine.takeChip(chip)}>{chip.chipLabel}</button>
      ))}
      <button type="button" onClick={engine.accept}>接受</button>
    </>
  )
}
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the suggestion engine', () => {
  it('takes the first provider by priority', async () => {
    render(<Harness providers={[provider('autocomplete', 30, '低'), provider('history', 20, '高')]} mobile={false} />)
    await act(async () => undefined)
    expect(screen.getByTestId('ghost').textContent).toBe('高')
  })

  it('keeps the ghost empty while an IME is composing and brings it back afterwards', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'Date'] })
    render(<Harness providers={[provider('history', 20, '世界')]} mobile={false} />)
    const box = screen.getByLabelText('box')
    fireEvent.click(screen.getByText('开始组字'))
    fireEvent.change(box, { target: { value: '你好' } })
    await act(async () => undefined)
    expect(screen.getByTestId('ghost').textContent).toBe('')
    fireEvent.click(screen.getByText('组字结束'))
    await act(async () => {
      vi.advanceTimersByTime(200)
    })
    expect(screen.getByTestId('ghost').textContent).toBe('世界')
  })

  it('fills the box from a chip on a phone', async () => {
    render(<Harness providers={[provider('history', 20, '整理成周报')]} mobile />)
    await act(async () => undefined)
    fireEvent.click(screen.getByText('整理成周报'))
    expect((screen.getByLabelText('box') as HTMLInputElement).value).toBe('整理成周报')
  })

  it('appends the ghost on accept', async () => {
    render(<Harness providers={[provider('history', 20, '一下')]} mobile={false} />)
    const box = screen.getByLabelText('box')
    fireEvent.change(box, { target: { value: '整理' } })
    await act(async () => undefined)
    fireEvent.click(screen.getByText('接受'))
    expect((box as HTMLInputElement).value).toBe('整理一下')
  })

  it('drops the ghost when the caret leaves the end', async () => {
    render(<Harness providers={[provider('history', 20, '世界')]} mobile={false} />)
    const box = screen.getByLabelText('box')
    fireEvent.change(box, { target: { value: '你好' } })
    await act(async () => undefined)
    expect(screen.getByTestId('ghost').textContent).toBe('世界')
    fireEvent.click(screen.getByText('光标到中间'))
    await act(async () => undefined)
    expect(screen.getByTestId('ghost').textContent).toBe('')
  })

  it('clears old chips when every provider comes back empty', async () => {
    const conditional: SuggestionProvider = {
      id: 'history',
      priority: 20,
      debounceMs: 0,
      canHandle: () => true,
      suggest: (ctx) => ctx.text.length < 4
        ? [{ id: 'h', source: 'history', mode: 'replace', insertText: '整理成周报', chipLabel: '整理成周报', confidence: 1 }]
        : [],
    }
    render(<Harness providers={[conditional]} mobile />)
    const box = screen.getByLabelText('box')
    fireEvent.change(box, { target: { value: 'abc' } })
    await act(async () => undefined)
    expect(screen.getByText('整理成周报')).toBeTruthy()
    fireEvent.change(box, { target: { value: 'abcd' } })
    await act(async () => undefined)
    expect(screen.queryByText('整理成周报')).toBeNull()
  })
})
