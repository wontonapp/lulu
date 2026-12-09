// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { WelcomePage } from '../src/features/pets/starter-page'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/api/mint/starter')) {
      return json({
        available: true,
        picked: null,
        roles: ['calico', 'cat-white', 'cat'].map((id, index) => ({ id, name: ['小花', '小白', '小灰'][index], animal: 'cat', portrait: null, clips: [] })),
      })
    }
    return json({})
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the first-pick screen', () => {
  it('shows all three cats on one column without a second subtitle', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/welcome']}>
          <WelcomePage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByText('小花')
    for (const name of ['小白', '小灰']) expect(screen.getByText(name)).toBeTruthy()
    expect(document.body.textContent).not.toContain('挑一只，以后')
    expect(document.body.textContent).toContain('先挑一只噜噜')
  })
})
