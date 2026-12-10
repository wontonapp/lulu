// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { onlineManager } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../src/lib/api'
import { usePendingSends, type SendResult } from '../src/lib/pending-send'
import { clearSideChat, pendingSideChatId, startSideChat } from '../src/features/agents/open-side'

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  delete document.documentElement.dataset.sending
})

function Probe({ send, storageKey, owner = 'u1', text = '改一下', sync }: { send: (text: string, files: File[], clientId: string) => Promise<SendResult | void>; storageKey?: string; owner?: string; text?: string; sync?: (ids: string[]) => { clientId?: string | null }[] }) {
  const pending = usePendingSends(send, storageKey, owner)
  return (
    <div>
      <button onClick={() => void pending.submit(text, []).catch(() => undefined)}>发送</button>
      {sync && <button onClick={() => pending.reconcile(sync(pending.items.map((item) => item.clientId)))}>同步</button>}
      {pending.items.map((item) => (
        <div key={item.clientId} data-pending={item.status} data-client-id={item.clientId}>
          <span>{item.text}</span>
          <span>{item.status}</span>
          {item.error && <span data-error>{item.error}</span>}
          {item.status === 'failed' && <button onClick={() => void pending.retry(item.clientId)}>重试</button>}
          <button onClick={() => pending.markRead([item.clientId])}>已读</button>
          <button onClick={() => pending.remove(item.clientId)}>删掉</button>
        </div>
      ))}
    </div>
  )
}

describe('a message on its way out', () => {
  it('holds an update while the send is in flight', async () => {
    const gate = Promise.withResolvers<void>()
    const send = vi.fn(async () => { await gate.promise; return { messageId: 'm1' } })
    render(<Probe send={send} />)
    fireEvent.click(screen.getByText('发送'))
    await waitFor(() => expect(document.documentElement.dataset.sending).toBe('true'))
    gate.resolve()
    await screen.findByText('delivered')
    await waitFor(() => expect(document.documentElement.dataset.sending).toBe(''))
  })

  it('shows at once and keeps the sentence after the server takes it', async () => {
    const gate = Promise.withResolvers<void>()
    const send = vi.fn(async () => { await gate.promise; return { messageId: 'm1' } })
    render(<Probe send={send} />)

    fireEvent.click(screen.getByText('发送'))
    screen.getByText('改一下')
    screen.getByText('sending')

    gate.resolve()
    await screen.findByText('delivered')
    expect(screen.getByText('改一下')).toBeTruthy()
    fireEvent.click(screen.getByText('已读'))
    screen.getByText('read')
    fireEvent.click(screen.getByText('删掉'))
    expect(screen.queryByText('改一下')).toBeNull()
  })

  it('does not mark a silent success as delivered when no ack arrives', async () => {
    const send = vi.fn().mockResolvedValue({})
    render(<Probe send={send} />)
    fireEvent.click(screen.getByText('发送'))
    await screen.findByText('failed')
  })

  it('does not delete a new failure because history had the same text', async () => {
    const send = vi.fn().mockRejectedValue(new Error('offline'))
    render(<Probe send={send} sync={() => [{ clientId: 'old', text: '改一下' }]} />)
    fireEvent.click(screen.getByText('发送'))
    await screen.findByText('failed')
    fireEvent.click(screen.getByText('同步'))
    screen.getByText('failed')
  })

  it('does not delete a new attachment failure because history had empty text', async () => {
    const send = vi.fn().mockRejectedValue(new Error('offline'))
    render(<Probe send={send} text="" sync={() => [{ clientId: 'old', text: '' }]} />)
    fireEvent.click(screen.getByText('发送'))
    await screen.findByText('failed')
    fireEvent.click(screen.getByText('同步'))
    screen.getByText('failed')
  })

  it('retires only the matching client id', async () => {
    const send = vi.fn().mockRejectedValue(new Error('offline'))
    render(<Probe send={send} sync={(ids) => [{ clientId: 'old', text: '改一下' }, { clientId: ids[0], text: '改一下' }]} />)
    fireEvent.click(screen.getByText('发送'))
    await screen.findByText('failed')
    fireEvent.click(screen.getByText('同步'))
    await waitFor(() => expect(screen.queryByText('failed')).toBeNull())
  })

  it('retries with the same client id after a failure', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ messageId: 'm2' })
    render(<Probe send={send} />)

    fireEvent.click(screen.getByText('发送'))
    await screen.findByText('failed')
    const first = send.mock.calls[0]![2]
    fireEvent.click(screen.getByText('重试'))
    await screen.findByText('delivered')
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]![2]).toBe(first)
  })

  it('keeps an unconfirmed row across a refresh and retries it once', async () => {
    const first = vi.fn().mockRejectedValue(new Error('offline'))
    const view = render(<Probe send={first} storageKey="task-1" />)
    fireEvent.click(screen.getByText('发送'))
    await screen.findByText('failed')
    view.unmount()

    const retrySend = vi.fn().mockResolvedValue({ messageId: 'm3' })
    render(<Probe send={retrySend} storageKey="task-1" />)
    screen.getByText('改一下')
    await screen.findByText('delivered')
    expect(retrySend).toHaveBeenCalledTimes(1)
    expect(retrySend.mock.calls[0]![2]).toBe(first.mock.calls[0]![2])
  })

  it('takes the rows of the chat it switched to, not the old chat', async () => {
    const send = vi.fn().mockRejectedValue(new Error('offline'))
    const view = render(<Probe send={send} storageKey="dm:a" />)
    fireEvent.click(screen.getByText('发送'))
    await screen.findByText('failed')
    view.rerender(<Probe send={send} storageKey="dm:b" />)
    await waitFor(() => expect(screen.queryByText('改一下')).toBeNull())
    expect(sessionStorage.getItem('atelier.pending.u1.dm:a')).toContain('改一下')
    expect(sessionStorage.getItem('atelier.pending.u1.dm:b')).toBeNull()
  })

  it('resumes the rows in their own chat even if the reader switches mid-resend', async () => {
    const gate = Promise.withResolvers<{ messageId: string }>()
    const sendA = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => gate.promise)
      .mockResolvedValueOnce({ messageId: 'a2' })
    const sendB = vi.fn().mockResolvedValue({ messageId: 'b1' })
    const view = render(<Probe send={sendA} storageKey="dm:a" />)
    fireEvent.click(screen.getByText('发送'))
    await screen.findByText('failed')
    fireEvent.click(screen.getByText('发送'))
    await waitFor(() => expect(screen.getAllByText('failed')).toHaveLength(2))

    act(() => onlineManager.setOnline(false))
    act(() => onlineManager.setOnline(true))
    await waitFor(() => expect(sendA).toHaveBeenCalledTimes(3))
    view.rerender(<Probe send={sendB} storageKey="dm:b" />)
    gate.resolve({ messageId: 'a1' })
    await act(async () => { await Promise.resolve() })
    expect(sendA).toHaveBeenCalledTimes(3)
    expect(sendB).not.toHaveBeenCalled()
    expect(JSON.parse(sessionStorage.getItem('atelier.pending.u1.dm:a') ?? '[]').every((item: { status: string }) => item.status !== 'read')).toBe(true)
  })

  it('carries only the first sentence still sending and keeps its timer', async () => {
    await startSideChat(vi.fn(), async () => 'side-9')
    const gate = Promise.withResolvers<{ messageId: string }>()
    const send = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => gate.promise)
    const view = render(<Probe send={send} storageKey="new" />)
    fireEvent.click(screen.getByText('发送'))
    await screen.findByText('failed')
    fireEvent.click(screen.getByText('发送'))
    await waitFor(() => expect(screen.getAllByText('sending')).toHaveLength(1))

    view.rerender(<Probe send={send} storageKey="side-9" />)
    await waitFor(() => expect(screen.getAllByText('改一下')).toHaveLength(1))
    expect(screen.queryByText('failed')).toBeNull()
    gate.reject(new Error('500'))
    await screen.findByText('failed')
    gate.resolve({ messageId: 'x' })

    // The moved row is gone from /side/new; the old failed draft stays there.
    const old = JSON.parse(sessionStorage.getItem('atelier.pending.u1.new') ?? '[]') as { clientId: string }[]
    expect(old).toHaveLength(1)
    expect(JSON.parse(sessionStorage.getItem('atelier.pending.u1.side-9') ?? '[]')).toHaveLength(1)
    expect(sessionStorage.getItem('atelier.pending.u1.new')).not.toContain(JSON.parse(sessionStorage.getItem('atelier.pending.u1.side-9') ?? '[]')[0].clientId)
    clearSideChat('side-9')
  })

  it('does not carry the wire into an existing side chat', async () => {
    await startSideChat(vi.fn(), async () => 'side-9')
    const send = vi.fn().mockImplementationOnce(() => Promise.withResolvers<{ messageId: string }>().promise)
    const view = render(<Probe send={send} storageKey="new" />)
    fireEvent.click(screen.getByText('发送'))
    screen.getByText('sending')
    view.rerender(<Probe send={send} storageKey="side-other" />)
    await waitFor(() => expect(screen.queryByText('改一下')).toBeNull())
    clearSideChat('side-9')
  })

  it('subscribes to the network while mounted offline', async () => {
    sessionStorage.setItem('atelier.pending.u1.dm:a', JSON.stringify([{ clientId: 'c1', text: '改一下', status: 'failed', retryable: true }]))
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => onlineManager.setOnline(false))
    const send = vi.fn().mockResolvedValue({ messageId: 'm1' })
    render(<Probe send={send} storageKey="dm:a" />)
    expect(send).not.toHaveBeenCalled()
    act(() => onlineManager.setOnline(true))
    await screen.findByText('delivered')
    expect(send).toHaveBeenCalledTimes(1)
    online.mockRestore()
  })

  it('keeps the previous account failed rows out of this account', async () => {
    const send = vi.fn().mockRejectedValue(new Error('offline'))
    const view = render(<Probe send={send} storageKey="dm:a" owner="u1" />)
    fireEvent.click(screen.getByText('发送'))
    await screen.findByText('failed')
    view.rerender(<Probe send={send} storageKey="dm:a" owner="u2" />)
    await waitFor(() => expect(screen.queryByText('改一下')).toBeNull())
    expect(sessionStorage.getItem('atelier.pending.u1.dm:a')).toContain('改一下')
    expect(sessionStorage.getItem('atelier.pending.u2.dm:a')).toBeNull()
  })

  it('carries the first sentence from /side/new into the chat it creates', async () => {
    await startSideChat(vi.fn(), async () => 'side-9')
    const gate = Promise.withResolvers<{ messageId: string }>()
    const send = vi.fn(() => gate.promise)
    const view = render(<Probe send={send} storageKey="new" />)
    fireEvent.click(screen.getByText('发送'))
    screen.getByText('sending')
    view.rerender(<Probe send={send} storageKey="side-9" />)
    await screen.findByText('改一下')
    gate.resolve({ messageId: 'm9' })
    await screen.findByText('delivered')
    clearSideChat('side-9')
    expect(sessionStorage.getItem('atelier.pending.u1.side-9')).toContain('改一下')
  })

  it('resends a failed row when the network comes back', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ messageId: 'm2' })
    render(<Probe send={send} />)
    fireEvent.click(screen.getByText('发送'))
    await screen.findByText('failed')
    act(() => onlineManager.setOnline(false))
    act(() => window.dispatchEvent(new Event('online')))
    act(() => onlineManager.setOnline(true))
    await screen.findByText('delivered')
    expect(send).toHaveBeenCalledTimes(2)
  })
})

describe('restoring a failed send after a reload', () => {
  it('drops a failed row that has neither text nor upload records', async () => {
    sessionStorage.setItem('atelier.pending.u1.dm:a', JSON.stringify([{ clientId: 'lost', text: '', status: 'failed', retryable: true }]))
    render(<Probe send={vi.fn()} storageKey="dm:a" text="" />)
    await waitFor(() => expect(document.querySelector('[data-pending]')).toBeNull())
    expect(sessionStorage.getItem('atelier.pending.u1.dm:a')).toBeNull()
  })

  it('keeps a failed row with text', async () => {
    sessionStorage.setItem('atelier.pending.u1.dm:a', JSON.stringify([{ clientId: 'kept', text: '改一下', status: 'failed', retryable: true }]))
    render(<Probe send={vi.fn()} storageKey="dm:a" />)
    await waitFor(() => expect(screen.getByText('failed')).toBeTruthy())
    expect(document.querySelector('[data-pending="failed"]')).toBeTruthy()
  })
})

it('a failed send shows only the error title', async () => {
  const send = vi.fn(async () => { throw new ApiError('internal', 500, 'boom', undefined, { category: 'internal' }) })
  render(<Probe send={send} />)
  fireEvent.click(screen.getByText('发送'))
  await waitFor(() => expect(document.querySelector('[data-error]')).toBeTruthy())
  const error = document.querySelector('[data-error]') as HTMLElement
  expect(error.textContent?.trim()).toBeTruthy()
  expect(error.textContent).not.toContain('接着做')
  expect(error.textContent).not.toContain('重新发送')
})
