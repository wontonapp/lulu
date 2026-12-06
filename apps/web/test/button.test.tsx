// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { FormEvent } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Button } from '../src/components/ui/button'

afterEach(cleanup)

describe('Button inside a form', () => {
  it('does not submit on an attachment-style button, but does on type="submit"', () => {
    const submit = vi.fn((event: FormEvent) => event.preventDefault())
    render(
      <form onSubmit={submit}>
        <Button aria-label="添加附件" onClick={() => undefined}>
          附件
        </Button>
        <Button type="submit">发送</Button>
      </form>,
    )

    fireEvent.click(screen.getByLabelText('添加附件'))
    expect(submit).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('发送'))
    expect(submit).toHaveBeenCalledTimes(1)
  })
})
