// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

const options = Array.from({ length: 12 }, (_, index) => ({
  token: `user:u${index}`,
  label: `同事${index}`,
  image: null,
  agent: index % 2 === 1,
}))

afterEach(cleanup)

const { MentionInput } = await import('../src/features/groups/mention-input')
const { PersonAvatar } = await import('../src/features/groups/group-avatar')

function openList(list: typeof options): void {
  render(<MentionInput value="" onChange={() => undefined} onSubmit={() => true} options={list} placeholder="发消息" />)
  const box = screen.getByRole('textbox')
  box.textContent = '@'
  const caret = document.createRange()
  caret.selectNodeContents(box)
  caret.collapse(false)
  window.getSelection()?.removeAllRanges()
  window.getSelection()?.addRange(caret)
  fireEvent.input(box)
}

describe('the mention list', () => {
  it('lists every candidate without cutting the tail', () => {
    openList(options)

    expect(screen.getAllByRole('option')).toHaveLength(options.length)
    expect(screen.getByText('同事11')).toBeTruthy()
  })

  it('keeps two people who share a name in the colours they have in the group', () => {
    openList([
      { token: 'user:u2', label: '小林', image: null, agent: false },
      { token: 'user:u3', label: '小林', image: null, agent: false },
    ])
    const inList = screen.getAllByRole('option').map((option) => option.querySelector<HTMLElement>('[role="img"]')!.style.background)
    const { container } = render(<><PersonAvatar name="小林" userId="u2" /><PersonAvatar name="小林" userId="u3" /></>)
    const inGroup = Array.from(container.querySelectorAll<HTMLElement>('[role="img"]'), (avatar) => avatar.style.background)
    expect(inList).toEqual(inGroup)
  })
})
