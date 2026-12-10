// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { ForgotPage } from '../src/features/auth/forgot-page'
import { LoginPage } from '../src/features/auth/login-page'
import { RegisterPage } from '../src/features/auth/register-page'

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount(path: string, route: string, element: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path={route} element={element} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

it.each([
  ['login', '/login', '/login', <LoginPage />],
  ['register', '/register', '/register', <RegisterPage />],
  ['forgot', '/login/forgot/token-1', '/login/forgot/:token', <ForgotPage />],
] as const)('keeps the %s page a single centered form on desktop', (_, path, route, element) => {
  vi.stubGlobal('fetch', vi.fn(async () => json({ user: null })))
  const { container } = mount(path, route, element)
  expect(container.querySelector('aside')).toBeNull()
  expect(container.querySelector('main form')).toBeTruthy()
})

it('submits each single-column form', async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === 'object' && 'url' in input ? input.url : input)
    if (url.includes('/api/auth/login') && init?.method === 'POST') return json({ user: { id: 'u', username: 'user-1', role: 'member' } })
    if (url.includes('/api/auth/register') && init?.method === 'POST') return json({ user: { id: 'u', username: 'user-1', role: 'member' } })
    if (url.includes('/api/auth/forgot/token-1') && init?.method === 'POST') return json({ ok: true })
    if (url.includes('/api/auth/forgot/token-1')) return json({ username: 'user-1' })
    if (url.includes('/api/auth/me')) return json({ user: null })
    return json({})
  })
  vi.stubGlobal('fetch', fetch)

  mount('/login', '/login', <LoginPage />)
  fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'user-1' } })
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'password-123' } })
  fireEvent.click(screen.getByRole('button', { name: '登录' }))
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).includes('/api/auth/login'))).toBe(true))
  cleanup()

  mount('/register', '/register', <RegisterPage />)
  fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'user-2' } })
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'password-123' } })
  fireEvent.change(screen.getByLabelText('再输一次密码'), { target: { value: 'password-123' } })
  fireEvent.click(screen.getByRole('button', { name: '注册并进入' }))
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).includes('/api/auth/register'))).toBe(true))
  cleanup()

  mount('/login/forgot/token-1', '/login/forgot/:token', <ForgotPage />)
  await screen.findByText('user-1')
  fireEvent.change(screen.getByLabelText('新密码'), { target: { value: 'password-456' } })
  fireEvent.click(screen.getByRole('button', { name: '改密码' }))
  await waitFor(() => expect(fetch.mock.calls.some(([url, init]) => String(url).includes('/api/auth/forgot/token-1') && init?.method === 'POST')).toBe(true))
})
