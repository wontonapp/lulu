// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { FilePanel } from '../src/features/agents/file-panel'

function matchMedia(query: string) {
  return {
    matches: query.includes('max-width: 767px'),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const image = (id: string) => ({ name: `${id}.png`, size: 1, mime: 'image/png', deliverableId: id })
const panel = (file: ReturnType<typeof image>) => (
  <QueryClientProvider client={new QueryClient()}>
    <FilePanel file={file} taskId="t" onClose={() => undefined} />
  </QueryClientProvider>
)

describe('file panel retries', () => {
  it('offers a retry for a broken image and loads the next file', () => {
    window.matchMedia = matchMedia as unknown as typeof window.matchMedia
    const view = render(panel(image('a')))
    fireEvent.error(screen.getByRole('img'))
    expect(screen.queryByRole('img')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /重试/ }))
    expect(screen.getByRole('img').getAttribute('src')).toContain('retry=1')
    fireEvent.error(screen.getByRole('img'))
    view.rerender(panel(image('b')))
    expect(screen.getByRole('img').getAttribute('src')).toContain('b')
  })
})
