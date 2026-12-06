// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { usePendingSends } from '../src/lib/pending-send'

afterEach(() => {
  cleanup()
  sessionStorage.clear()
})

function Probe({ send, storageKey }: { send: (text: string, files: File[], clientId: string) => Promise<void>; storageKey?: string }) {
  const pending = usePendingSends(send, storageKey)
  return (
    <div>
      <button onClick={() => void pending.submit('改一下', []).catch(() => undefined)}>发送</button>
      {pending.items.map((item) => (
        <div key={item.clientId}>
          <span>{item.text}</span>
          <span>{item.status}</span>
          {item.status === 'failed' && <button onClick={() => void pending.retry(item.clientId)}>重试</button>}
        </div>
      ))}
    </div>
  )
}

describe('a message on its way out', () => {
  it('shows at once and leaves only after the server takes it', async () => {
    const gate = Promise.withResolvers<void>()
    const send = vi.fn(() => gate.promise)
    render(<Probe send={send} />)

    fireEvent.click(screen.getByText('发送'))
    screen.getByText('改一下')
    screen.getByText('sending')

    gate.resolve()
    await waitFor(() => expect(screen.queryByText('改一下')).toBeNull())
  })

  it('retries with the same client id after a failure', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
    render(<Probe send={send} />)

    fireEvent.click(screen.getByText('发送'))
    await screen.findByText('failed')
    const first = send.mock.calls[0]![2]
    fireEvent.click(screen.getByText('重试'))
    await waitFor(() => expect(screen.queryByText('改一下')).toBeNull())
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]![2]).toBe(first)
    expect(first).toBeTruthy()
  })

  it('keeps an unconfirmed row across a refresh and retries it once', async () => {
    const first = vi.fn().mockRejectedValue(new Error('offline'))
    const view = render(<Probe send={first} storageKey="task-1" />)
    fireEvent.click(screen.getByText('发送'))
    await screen.findByText('failed')
    view.unmount()

    const retrySend = vi.fn().mockResolvedValue(undefined)
    render(<Probe send={retrySend} storageKey="task-1" />)
    screen.getByText('改一下')
    screen.getByText('failed')
    fireEvent.click(screen.getByText('重试'))
    await waitFor(() => expect(screen.queryByText('改一下')).toBeNull())
    expect(retrySend).toHaveBeenCalledTimes(1)
    expect(retrySend.mock.calls[0]![2]).toBe(first.mock.calls[0]![2])
  })
})
