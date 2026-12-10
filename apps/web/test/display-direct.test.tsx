// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Display } from '../src/features/settings/settings-sections'

const { direct, enable, start, disable } = vi.hoisted(() => ({
  direct: { status: 'idle', reason: null as string | null, config: null },
  enable: vi.fn(),
  start: vi.fn(),
  disable: vi.fn(),
}))

vi.mock('../src/lib/direct', () => ({
  directState: () => direct,
  subscribeDirect: () => () => undefined,
  enableDirect: enable,
  disableDirect: disable,
  startDirect: start,
}))
vi.mock('../src/lib/theme', () => ({ useTheme: () => ({ theme: 'light', setTheme: () => undefined }) }))
vi.mock('../src/lib/display-prefs', () => ({ useShowToolDetails: () => false, setShowToolDetails: () => undefined }))

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Display />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  direct.status = 'idle'
  enable.mockReset()
  start.mockReset()
  disable.mockReset()
})
afterEach(cleanup)

describe('the direct-connection card', () => {
  it('asks direct state to start when the page opens', async () => {
    mount()
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('stays hidden before there is a config', async () => {
    direct.status = 'idle'
    mount()
    expect(screen.queryByTestId('direct-action')).toBeNull()
    cleanup()
    direct.status = 'unconfigured'
    mount()
    expect(screen.queryByTestId('direct-action')).toBeNull()
  })

  it('offers to switch on when the office network is available', async () => {
    direct.status = 'ask'
    mount()
    fireEvent.click(screen.getByTestId('direct-action'))
    expect(enable).toHaveBeenCalledTimes(1)
  })

  it('locks the button while probing', async () => {
    direct.status = 'probing'
    mount()
    expect((screen.getByTestId('direct-action') as HTMLButtonElement).disabled).toBe(true)
  })

  it('can switch the fast lane off when it is connected', () => {
    direct.status = 'ready'
    mount()
    fireEvent.click(screen.getByTestId('direct-action'))
    expect(disable).toHaveBeenCalledTimes(1)
  })
})
