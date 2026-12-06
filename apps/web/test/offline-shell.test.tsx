// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RequireAuth } from '../src/App'
import { ApiError } from '../src/lib/api'

const me = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
vi.mock('../src/features/auth/session', () => ({ useMe: () => me.value }))

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
}

beforeEach(() => setOnline(false))
afterEach(() => {
  cleanup()
  setOnline(true)
})

const networkError = new ApiError('network', 0, 'Failed to fetch')

describe('a page opened without a network', () => {
  it('shows the page and a notice instead of a full-screen failure', () => {
    me.value = { data: undefined, isPending: true, isError: true, error: networkError, refetch: () => undefined }
    render(
      <MemoryRouter initialEntries={['/me']}>
        <RequireAuth>
          <div>我的内容</div>
        </RequireAuth>
      </MemoryRouter>,
    )
    screen.getByText('我的内容')
    screen.getByText(/网络断开了/)
  })

  it('still blocks an admin page it cannot verify', () => {
    me.value = { data: undefined, isPending: false, isError: true, error: networkError, refetch: () => undefined }
    render(
      <MemoryRouter initialEntries={['/admin']}>
        <RequireAuth admin>
          <div>后台内容</div>
        </RequireAuth>
      </MemoryRouter>,
    )
    expect(screen.queryByText('后台内容')).toBeNull()
  })
})
