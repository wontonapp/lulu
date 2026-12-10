// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RequireAdmin, RequireAuth } from '../src/App'
import { ApiError } from '../src/lib/api'
import { useState } from 'react'

import { noteSuccess } from '../src/lib/network'
import { setCacheOwner } from '../src/lib/query-cache'

const me = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
vi.mock('../src/features/auth/session', () => ({ useMe: () => me.value }))

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
}

beforeEach(() => {
  setOnline(false)
  localStorage.clear()
  window.dispatchEvent(new Event('offline'))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  act(() => noteSuccess())
  setOnline(true)
  localStorage.clear()
})

const networkError = new ApiError('network', 0, 'Failed to fetch')

function renderAuth(path = '/me', child = <div>我的内容</div>) {
  const client = new QueryClient()
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/me" element={<RequireAuth>{child}</RequireAuth>} />
          <Route path="/" element={<RequireAuth>{child}</RequireAuth>} />
          <Route path="/admin" element={<RequireAuth><RequireAdmin><div>后台内容</div></RequireAdmin></RequireAuth>} />
          <Route path="/login" element={<div>登录页</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('a page opened without a network', () => {
  it('shows the page and a notice instead of a full-screen failure', async () => {
    vi.useFakeTimers()
    me.value = { data: undefined, isPending: true, isError: true, error: networkError, refetch: () => undefined }
    renderAuth()
    screen.getByText('我的内容')
    await act(() => vi.advanceTimersByTimeAsync(10_100))
    expect(screen.getByRole('status')).toBeTruthy()
  })

  it.each([500, 503])('keeps the shell when the server answers %s', (status) => {
    setOnline(true)
    me.value = { data: undefined, isPending: false, isError: true, error: new ApiError(status === 503 ? 'api_down' : 'internal', status, 'boom'), refetch: () => undefined }
    renderAuth()
    screen.getByText('我的内容')
  })

  it('still blocks an admin page it cannot verify', () => {
    me.value = { data: undefined, isPending: false, isError: true, error: networkError, refetch: () => undefined }
    renderAuth('/admin')
    expect(screen.queryByText('后台内容')).toBeNull()
  })
})

describe('a restored snapshot and /me', () => {
  beforeEach(() => setOnline(true))

  it('paints the page while /me is still running', () => {
    setCacheOwner('u1')
    me.value = { data: undefined, isPending: true, isError: false, error: null, refetch: () => undefined }
    renderAuth('/')
    screen.getByText('我的内容')
    expect(screen.queryByText(/网络断开了/)).toBeNull()
  })

  it('keeps the page with a notice when /me has a transport error', async () => {
    setCacheOwner('u1')
    vi.useFakeTimers()
    me.value = { data: undefined, isPending: false, isError: true, error: networkError, refetch: () => undefined }
    renderAuth('/')
    screen.getByText('我的内容')
    await act(() => vi.advanceTimersByTimeAsync(10_100))
    expect(screen.getByRole('status')).toBeTruthy()
  })

  it('shows the cookie-conflict recovery instead of the snapshot', () => {
    setCacheOwner('u1')
    const conflict = new ApiError('cookie_conflict', 400, 'two cookies')
    me.value = { data: undefined, isPending: false, isError: true, error: conflict, refetch: () => undefined }
    renderAuth('/')
    screen.getByText('清理并重新登录')
  })

  it('goes to the login page once /me says signed out', () => {
    setCacheOwner('u1')
    me.value = { data: null, isPending: false, isError: false, error: null, refetch: () => undefined }
    renderAuth('/')
    screen.getByText('登录页')
  })
  it('keeps a same-account tree and remounts only when the owner changes', () => {
    function Probe(): React.JSX.Element {
      const [text, setText] = useState('')
      return <input aria-label="probe" value={text} onChange={(event) => setText(event.target.value)} />
    }
    setCacheOwner(null)
    localStorage.setItem('atelier-query-owner', 'u1')
    me.value = { data: undefined, isPending: true, isError: false, error: null, refetch: () => undefined }
    const view = renderAuth('/', <Probe />)
    act(() => setCacheOwner('u1', false))
    fireEvent.change(screen.getByLabelText('probe'), { target: { value: '打字中' } })
    me.value = { data: { id: 'u1' }, isPending: false, isError: false, error: null, refetch: () => undefined }
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route path="/" element={<RequireAuth><Probe /></RequireAuth>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect((screen.getByLabelText('probe') as HTMLInputElement).value).toBe('打字中')
    act(() => setCacheOwner('u2'))
    expect((screen.getByLabelText('probe') as HTMLInputElement).value).toBe('')
  })

})
