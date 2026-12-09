// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const register = vi.fn()

vi.mock('../src/features/auth/session', () => ({
  useMe: () => ({ data: null }),
  useRegister: () => ({ mutate: register, isPending: false, error: null }),
}))

const { RegisterPage } = await import('../src/features/auth/register-page')

const assign = vi.fn()

beforeEach(() => {
  register.mockReset()
  assign.mockReset()
  register.mockImplementation((_input: unknown, options: { onSuccess: () => void }) => options.onSuccess())
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, assign } })
  // The page draws the lulu, which asks whether motion is reduced.
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function mount(entry: string): void {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/welcome" element={<p>welcome</p>} />
      </Routes>
    </MemoryRouter>,
  )
  fireEvent.change(screen.getByLabelText('用户名'), { target: { value: 'az9' } })
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'password-1' } })
  fireEvent.change(screen.getByLabelText('再输一次密码'), { target: { value: 'password-1' } })
  fireEvent.click(screen.getByRole('button', { name: /注册并进入/ }))
}

describe('where registration lands', () => {
  it('goes to the cat picker by default', async () => {
    mount('/register')
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/welcome'))
  })

  it('treats an explicit root next as the cat picker', async () => {
    mount('/register?next=/')
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/welcome'))
  })

  it('keeps a deeper next', async () => {
    mount('/register?next=/t/abc')
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/t/abc'))
  })
})
