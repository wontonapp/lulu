// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ForgotPage } from '../src/features/auth/forgot-page'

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

describe('the reset link page', () => {
  it('says the link is gone instead of the generic task copy', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { code: 'not_found', message: 'expired' } }), { status: 404, headers: { 'content-type': 'application/json' } })),
    )
    render(
      <MemoryRouter initialEntries={['/login/forgot/dead-token']}>
        <Routes>
          <Route path="/login/forgot/:token" element={<ForgotPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await waitFor(() => expect(screen.getByText(/找不到了/)).toBeTruthy())
    expect(screen.queryByText(/任务停下了/)).toBeNull()
  })
})
