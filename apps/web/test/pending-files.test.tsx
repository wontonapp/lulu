// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { PendingFiles } from '../src/features/chat/pending-files'
import type { UploadItem } from '../src/lib/upload-queue'

afterEach(cleanup)

const item = (id: string, state: UploadItem['state'], extra: Partial<UploadItem> = {}): UploadItem => ({
  id,
  userId: 'u1',
  clientId: 'c1',
  taskId: 't1',
  name: `${id}.png`,
  sourceName: `${id}.png`,
  size: 1,
  mime: 'image/png',
  sha256: '',
  transform: 'none',
  state,
  offset: 0,
  attempts: 0,
  blob: new Blob([new Uint8Array([1])], { type: 'image/png' }),
  ...extra,
})

it('renders pending images as one group and keeps retry on the failed tile', () => {
  const retry = vi.fn()
  const { container } = render(<PendingFiles bare items={[item('one', 'uploading'), item('two', 'failed', { error: '断网' })]} onRetry={retry} />)
  expect(container.querySelectorAll('[role="group"]')).toHaveLength(2)
  const retryButton = screen.getByRole('button', { name: /重试 two/ })
  retryButton.click()
  expect(retry).toHaveBeenCalledTimes(1)
  expect(screen.getByText(/断网/)).toBeTruthy()
})

it('still exposes every tile in normal mode', () => {
  render(<PendingFiles items={[item('one', 'done')]} />)
  expect(screen.getByRole('group', { name: /one\.png/ })).toBeTruthy()
})

it('shows one failure action for the whole picture row', () => {
  const retry = vi.fn()
  const remove = vi.fn()
  render(<PendingFiles bare status="failed" items={[item('one', 'done'), item('two', 'done')]} onRetry={retry} onDelete={remove} error="断网" />)
  expect(screen.getAllByRole('button', { name: '没发出去' })).toHaveLength(1)
  expect(screen.queryByRole('button', { name: /重试 / })).toBeNull()
  const warning = screen.getByRole('button', { name: '没发出去' })
  fireEvent.pointerDown(warning, { button: 0, ctrlKey: false })
  fireEvent.click(screen.getByText('重新发送'))
  expect(retry).toHaveBeenCalledTimes(1)
})
