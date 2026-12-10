// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { LuluPage } from '../src/features/lulu/lulu-page'
import { setCacheOwner } from '../src/lib/query-cache'

import { RULES, styleMark, styleOf, stubPhone, stubStyleServer, type StyleWorld } from './style-world'
import { findLinkTo } from './find'

let world: StyleWorld

beforeEach(() => {
  setCacheOwner('u1', true)
  stubPhone()
  world = { style: null, skills: [], requests: [] }
  stubStyleServer(world)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setCacheOwner(null)
})

function mount(): void {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/lulu']}>
        <Routes><Route path="/lulu" element={<LuluPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

it('opens the speech style page from the lulu page, and names the skill in use on its row', async () => {
  world.style = styleOf('s1', '利落')
  mount()
  const row = await findLinkTo('/settings/style')
  await waitFor(() => expect(row.textContent).toContain('利落'))
  expect(screen.queryByText(RULES)).toBeNull()
})

it('leaves the skill name off the row while the style is being extracted', async () => {
  world.style = styleOf('s1', '利落', 'extracting')
  mount()
  const row = await findLinkTo('/settings/style')
  await waitFor(() => expect(styleMark('extracting')).toBeTruthy())
  expect(row.textContent).not.toContain('利落')
})
