// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Retryable } from '../src/components/lazy-route'

afterEach(() => {
  cleanup()
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
})

function offline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
}

const Done = () => <p>页面内容</p>

describe('a lazy chunk that failed', () => {
  it('stays on the page and loads again on retry, without a reload', async () => {
    const reload = vi.fn()
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } })
    const load = vi.fn().mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValue({ default: Done })

    render(<Retryable load={load} fallback={<p>加载中</p>} />)
    await screen.findByText('这里没加载出来')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    await screen.findByText('页面内容')
    expect(load).toHaveBeenCalledTimes(2)
    expect(reload).not.toHaveBeenCalled()
  })

  it('waits for the network when retried while offline', async () => {
    offline(false)
    const load = vi.fn().mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValue({ default: Done })

    render(<Retryable load={load} fallback={<p>加载中</p>} />)
    await screen.findByText('这里没加载出来')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(load).toHaveBeenCalledTimes(1)
    screen.getByText('正在等网络…')

    offline(true)
    window.dispatchEvent(new Event('online'))
    await screen.findByText('页面内容')
    expect(load).toHaveBeenCalledTimes(2)
  })
})
