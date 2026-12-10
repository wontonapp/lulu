// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { SoftField } from '../src/components/ui/soft-field'

afterEach(cleanup)

describe('a password field with the show/hide switch', () => {
  it('hides what is typed until asked, and hides it again', () => {
    render(<SoftField icon={<i />} reveal type="password" aria-label="密码" defaultValue="s3cret-value" />)
    const field = screen.getByLabelText('密码') as HTMLInputElement
    const toggle = screen.getByRole('button')
    expect(field.type).toBe('password')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    const name = toggle.getAttribute('aria-label')

    fireEvent.click(toggle)
    expect(field.type).toBe('text')
    expect(field.value).toBe('s3cret-value')
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    // The name stays put: a pressed "hide" would read as the opposite.
    expect(toggle.getAttribute('aria-label')).toBe(name)

    fireEvent.click(toggle)
    expect(field.type).toBe('password')
  })

  it('does not submit the form it sits in', () => {
    let sent = 0
    render(
      <form onSubmit={(event) => { event.preventDefault(); sent += 1 }}>
        <SoftField icon={<i />} reveal type="password" aria-label="密码" />
      </form>,
    )
    fireEvent.click(screen.getByRole('button'))
    expect(sent).toBe(0)
  })
})

describe('a plain field', () => {
  it('has no switch and passes its attributes to the input', () => {
    render(<SoftField icon={<i />} aria-label="用户名" name="username" autoComplete="username" />)
    expect(screen.queryByRole('button')).toBeNull()
    const field = screen.getByLabelText('用户名') as HTMLInputElement
    expect(field.name).toBe('username')
    expect(field.autocomplete).toBe('username')
  })
})
