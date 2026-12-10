// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { StatusLabel } from '../src/components/status'

afterEach(cleanup)

describe('the status label', () => {
  it('marks a step-limit stop as neutral instead of a failure', () => {
    const view = render(<StatusLabel status="failed" errorCategory="step_limit" />)
    expect(view.container.querySelector('[data-tone="neutral"]')).toBeTruthy()
  })

  it('names a quota stop without leaving a bare failure', () => {
    const view = render(<StatusLabel status="failed" errorCategory="quota_exceeded" />)
    expect(view.container.querySelector('[data-tone="limit"]')).toBeTruthy()
  })

  it('keeps other failures on the failure tone', () => {
    const view = render(<StatusLabel status="failed" errorCategory="upstream_error" />)
    expect(view.container.querySelector('[data-tone="neutral"]')).toBeNull()
  })
})
