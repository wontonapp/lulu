// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TooltipProvider } from '../src/components/ui/tooltip'
import { Timeline } from '../src/features/computer/timeline'
import type { Marker, WireEvent } from '../src/lib/task-view'

const base = 1_800_000_000_000
const event = (seq: number, kind: string, atMs: number, payload: Record<string, unknown> = {}): WireEvent => ({
  seq,
  ts: new Date(base + atMs).toISOString(),
  kind,
  payload,
})
const marker = (seq: number, kind: Marker['kind']): Marker => ({ seq, kind, label: kind, ts: new Date(base).toISOString() })

const events = [
  event(1, 'task.created', 0),
  event(2, 'task.status', 0, { status: 'running' }),
  event(3, 'message.assistant', 10_000),
  event(4, 'tool.call', 20_000, { name: 'shell_run' }),
  event(5, 'deliverable', 30_000),
  event(6, 'task.status', 40_000, { status: 'done' }),
]
const markers = [marker(1, 'user'), marker(3, 'tool'), marker(4, 'tool'), marker(5, 'deliverable'), marker(6, 'done')]

function Harness({ initial = null }: { initial?: number | null }) {
  const [cursor, setCursor] = useState<number | null>(initial)
  return (
    <TooltipProvider>
      <Timeline events={events} markers={markers} cursor={cursor} onCursor={setCursor} live={false} />
    </TooltipProvider>
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('replay controls', () => {
  it('advances one stop per tick from the very first step', () => {
    render(<Harness />)
    fireEvent.click(screen.getByLabelText('从这里回放'))
    act(() => vi.advanceTimersByTime(700))
    expect((screen.getByLabelText('上一步') as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByLabelText('下一步') as HTMLButtonElement).disabled).toBe(false)
    act(() => vi.advanceTimersByTime(700))
    act(() => vi.advanceTimersByTime(700))
    expect((screen.getByLabelText('下一步') as HTMLButtonElement).disabled).toBe(false)
    act(() => vi.advanceTimersByTime(700))
    // Playback ended at the last stop, so live ("实时") is back.
    expect((screen.getByLabelText('下一步') as HTMLButtonElement).disabled).toBe(true)
  })

  it('walks exactly one stop with the next button', () => {
    render(<Harness initial={1} />)
    fireEvent.click(screen.getByLabelText('下一步'))
    expect((screen.getByLabelText('上一步') as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByLabelText('下一步'))
    fireEvent.click(screen.getByLabelText('下一步'))
    fireEvent.click(screen.getByLabelText('下一步'))
    // Reached the end: the next button turns off.
    expect((screen.getByLabelText('下一步') as HTMLButtonElement).disabled).toBe(true)
  })

  it('continues from the middle when played there', () => {
    render(<Harness initial={3} />)
    fireEvent.click(screen.getByLabelText('从这里回放'))
    act(() => vi.advanceTimersByTime(700))
    act(() => vi.advanceTimersByTime(700))
    expect((screen.getByLabelText('下一步') as HTMLButtonElement).disabled).toBe(false)
  })
})
