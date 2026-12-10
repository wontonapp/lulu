// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ToolRow } from '../src/features/chat/tool-line'
import { TaskContext, type TaskContextValue } from '../src/features/chat/task-context'
import type { TaskView } from '../src/lib/task-view'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const written: string[] = []

beforeEach(() => {
  written.length = 0
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => void written.push(text) }, configurable: true })
})
afterEach(cleanup)

function open(name: string, args: Record<string, unknown>) {
  const value = { view: { tools: {}, status: 'done' } as unknown as TaskView, replaying: false, openSurface: () => undefined } as unknown as TaskContextValue
  render(
    <TaskContext.Provider value={value}>
      <ToolRow callId="c1" fallbackName={name} fallbackArgs={args} fallbackResult={{ ok: true }} />
    </TaskContext.Provider>,
  )
  fireEvent.click(screen.getAllByRole('button')[0]!)
}

describe('copying from an expanded tool step', () => {
  it('copies the command a shell step ran', async () => {
    open('shell_run', { command: 'ls -la /workspace' })
    fireEvent.click(screen.getByRole('button', { name: /复制/ }))
    await vi.waitFor(() => expect(written).toEqual(['ls -la /workspace']))
  })

  it('copies the path of a file step and the address of a web step', async () => {
    open('file_read', { path: 'notes/a.md' })
    fireEvent.click(screen.getByRole('button', { name: /复制/ }))
    await vi.waitFor(() => expect(written).toEqual(['notes/a.md']))
    cleanup()
    open('web_fetch', { url: 'https://example.com/x' })
    fireEvent.click(screen.getByRole('button', { name: /复制/ }))
    await vi.waitFor(() => expect(written).toEqual(['notes/a.md', 'https://example.com/x']))
  })

  it('copies the command, not the folder it ran in', async () => {
    open('shell_run', { command: 'npm test', path: 'apps/web' })
    fireEvent.click(screen.getByRole('button', { name: /复制/ }))
    await vi.waitFor(() => expect(written).toEqual(['npm test']))
  })

  it('offers nothing to copy when the step has no command, path or address', () => {
    open('web_search', { query: '天气' })
    expect(screen.queryByRole('button', { name: /复制/ })).toBeNull()
  })
})
