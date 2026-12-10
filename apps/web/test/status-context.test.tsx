// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import { StatusPanel } from '../src/features/agents/status-panel'

afterEach(cleanup)

function panel(context: { used: number; window: number } | null) {
  render(
    <MemoryRouter>
      <StatusPanel earlier={[]} tasks={[]} batch={null} context={context} pausedAt={null} failedRound={null} onStopTask={() => undefined} onStopAll={() => undefined} onRetry={() => undefined} onClose={() => undefined} />
    </MemoryRouter>,
  )
}

describe('context use in the status panel', () => {
  it('shows how much of the window is used', () => {
    panel({ used: 32_768, window: 131_072 })
    const meter = screen.getByRole('meter')
    expect(meter.getAttribute('aria-valuenow')).toBe('32768')
    expect(meter.getAttribute('aria-valuemax')).toBe('131072')
    expect(screen.getByText(/25%/)).toBeTruthy()
    expect(screen.getByText(/32k \/ 128k/)).toBeTruthy()
  })

  it('shows nothing when the figure is unknown or zero', () => {
    panel(null)
    expect(screen.queryByRole('meter')).toBeNull()
    cleanup()
    panel({ used: 0, window: 131_072 })
    expect(screen.queryByRole('meter')).toBeNull()
  })
})
