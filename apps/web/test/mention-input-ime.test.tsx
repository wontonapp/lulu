// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MentionInput } from '../src/features/groups/mention-input'

afterEach(() => {
  cleanup()
})

function mount(submit = vi.fn()) {
  render(<MentionInput value="" onChange={() => undefined} onSubmit={submit} options={[]} placeholder="说点什么" />)
  return { submit, box: screen.getByRole('textbox') }
}

describe('the group composer and an IME', () => {
  it('does not send while the candidate window is open', () => {
    const { submit, box } = mount()
    fireEvent.compositionStart(box)
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 })
    expect(submit).not.toHaveBeenCalled()
  })

  it('sends a plain Enter', () => {
    const { submit, box } = mount()
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 })
    expect(submit).toHaveBeenCalledOnce()
  })

  it('does not send on the Enter that commits a candidate, and sends on the next one', async () => {
    const { submit, box } = mount()
    // Safari fires compositionend before the keydown, so isComposing is false here.
    fireEvent.compositionEnd(box)
    const enter = createEvent.keyDown(box, { key: 'Enter', keyCode: 13 })
    fireEvent(box, enter)
    expect(enter.defaultPrevented).toBe(true)
    expect(submit).not.toHaveBeenCalled()
    await new Promise((resolve) => setTimeout(resolve, 80))
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 13 })
    expect(submit).toHaveBeenCalledOnce()
  })
})
