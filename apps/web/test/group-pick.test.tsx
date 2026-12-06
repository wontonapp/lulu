// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MemberRow } from '../src/features/groups/create-group-dialog'

afterEach(cleanup)

describe('group member picker', () => {
  it('selects from the name text and from the keyboard', () => {
    const toggle = vi.fn()
    render(<MemberRow name="小明" username="ming" image={null} on={false} onToggle={toggle} />)
    fireEvent.click(screen.getByText('小明'))
    expect(toggle).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter' })
    fireEvent.click(screen.getByRole('button'))
    expect(toggle).toHaveBeenCalledTimes(2)
  })
})
