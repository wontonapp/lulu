// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { createRef, useRef, useState } from 'react'

import { useMentionDictation, useTextareaDictation } from '../src/features/chat/use-dictation-binding'
import { MentionInput, type MentionHandle } from '../src/features/groups/mention-input'
import type { DictationTarget } from '../src/features/chat/use-dictation'

afterEach(cleanup)

function TextProbe({ target }: { target: { current: DictationTarget | null } }) {
  const [value, setValue] = useState('一二三')
  const box = useRef<HTMLTextAreaElement>(null)
  target.current = useTextareaDictation({ scene: 'main_chat', box, setText: setValue })
  return <textarea ref={box} aria-label="box" value={value} onChange={(event) => setValue(event.target.value)} />
}

describe('the textarea binding', () => {
  it('reads and replaces the same UTF-16 range the textarea reports', async () => {
    const target = { current: null as DictationTarget | null }
    render(<TextProbe target={target} />)
    const box = screen.getByLabelText('box') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '一二三四' } })
    box.focus()
    box.setSelectionRange(2, 4)
    expect(target.current?.selection()).toEqual({ start: 2, end: 4 })
    target.current?.replace(2, 4, '改好')
    await waitFor(() => expect(box.value).toBe('一二改好'))
  })
})

function MentionProbe({ target }: { target: { current: DictationTarget | null } }) {
  const [value, setValue] = useState('👍 你好世界')
  const mention = createRef<MentionHandle>()
  target.current = useMentionDictation({ scene: 'group_chat', mention, setText: setValue })
  return <MentionInput handle={mention} value={value} onChange={setValue} onSubmit={() => undefined} options={[]} placeholder="说" />
}

describe('the mention binding', () => {
  it('uses the serialized offsets of the box', async () => {
    const target = { current: null as DictationTarget | null }
    const { container } = render(<MentionProbe target={target} />)
    const root = container.querySelector('[role="textbox"]') as HTMLElement
    const text = root.firstChild as Text
    const range = document.createRange()
    range.setStart(text, 3)
    range.setEnd(text, 5)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    expect(target.current?.selection()).toEqual({ start: 3, end: 5 })
    target.current?.replace(3, 5, '他们')
    await waitFor(() => expect(target.current?.text()).toBe('👍 他们世界'))
  })
})
