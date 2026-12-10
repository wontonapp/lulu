// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Retryable } from '../src/lib/retryable'

const failed = () => new TypeError('Failed to fetch dynamically imported module: http://x.test/assets/page-a.js')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

describe('a failed page chunk', () => {
  it('retries on the page, and a manual retry loads it without a reload', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { reload, pathname: '/', search: '' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200, headers: { 'content-type': 'text/javascript' } })))
    const load = vi.fn()
      .mockRejectedValueOnce(failed())
      .mockRejectedValueOnce(failed())
      .mockImplementationOnce(async () => ({ default: () => <div>页面好了</div> }))
    render(<Retryable load={load} fallback={<div>载入中</div>} />)
    // One automatic retry runs first, then the honest error, not a reload.
    const retry = await screen.findByRole('button', { name: /重试/ }, { timeout: 4_000 })
    expect(reload).not.toHaveBeenCalled()
    fireEvent.click(retry)
    expect(await screen.findByText('页面好了', {}, { timeout: 3_000 })).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('reloads when the chunk is really gone', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { reload, pathname: '/', search: '' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    vi.stubGlobal('navigator', { onLine: true, serviceWorker: { getRegistration: async () => undefined } })
    const load = vi.fn().mockRejectedValue(failed())
    render(<Retryable load={load} fallback={<div>载入中</div>} />)
    await vi.waitFor(() => expect(reload).toHaveBeenCalled(), { timeout: 4_000 })
  })
})

describe('failures that must not take the draft', () => {
  it('leaves a compact bubble to its own retry instead of reloading', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { reload, pathname: '/', search: '' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    vi.stubGlobal('navigator', { onLine: true, serviceWorker: { getRegistration: async () => undefined } })
    const load = vi.fn()
      .mockRejectedValueOnce(failed())
      .mockRejectedValueOnce(failed())
      .mockRejectedValueOnce(failed())
    render(<Retryable compact load={load} fallback={<div>载入中</div>} />)
    const retry = await screen.findByRole('button', { name: /重试/ }, { timeout: 4_000 })
    expect(reload).not.toHaveBeenCalled()
    fireEvent.click(retry)
    expect(reload).toHaveBeenCalled()
  })

  it('waits for a draft in the page even when the file is gone', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { reload, pathname: '/', search: '' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    vi.stubGlobal('navigator', { onLine: true, serviceWorker: { getRegistration: async () => undefined } })
    const box = document.createElement('textarea')
    box.value = '还没发出去的草稿'
    document.body.append(box)
    box.focus()
    const load = vi.fn().mockRejectedValue(failed())
    try {
      render(<Retryable load={load} fallback={<div>载入中</div>} />)
      const retry = await screen.findByRole('button', { name: /重试/ }, { timeout: 4_000 })
      expect(reload).not.toHaveBeenCalled()
      box.remove()
      fireEvent.click(retry)
      expect(reload).toHaveBeenCalled()
    } finally {
      box.remove()
    }
  })

  it('shows a retry instead of hanging when the probe itself is lost', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { reload, pathname: '/', search: '' })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    const load = vi.fn().mockRejectedValue(failed())
    render(<Retryable load={load} fallback={<div>载入中</div>} />)
    expect(await screen.findByRole('button', { name: /重试/ }, { timeout: 4_000 })).toBeTruthy()
    expect(reload).not.toHaveBeenCalled()
  })
})
