// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'

import { useUnreadAnchor } from '../src/features/tasks/queries'

const data = (id: string | null, seq: number | null = null, readSeq = 0, unread = id === null ? 0 : 1) => ({ firstUnreadId: id, firstUnreadSeq: seq, firstUnreadRoundId: id, firstUnreadAt: null, readSeq, unread })

it('moves the anchor off a stale cached zero once the fresh view lands', () => {
  const before = Date.now() - 60_000
  const { result, rerender } = renderHook((p: { at: number; id: string | null }) => useUnreadAnchor('t', data(p.id), p.at), { initialProps: { at: before, id: null } as { at: number; id: string | null } })
  expect(result.current.firstUnreadId).toBeNull()
  rerender({ at: Date.now(), id: 'u1' })
  expect(result.current.firstUnreadId).toBe('u1')
  // A later refetch (seen moving forward) must not steal the visit's anchor.
  rerender({ at: Date.now() + 1_000, id: 'u2' })
  expect(result.current.firstUnreadId).toBe('u1')
})

it('keeps the entry boundary until the whole batch is read', () => {
  const now = Date.now() + 1_000
  const { result, rerender } = renderHook((p: { at: number; id: string; seq: number; read: number; unread: number }) => useUnreadAnchor('t', data(p.id, p.seq, p.read, p.unread), p.at), {
    initialProps: { at: now, id: 'u1', seq: 5, read: 0, unread: 3 } as { at: number; id: string; seq: number; read: number; unread: number },
  })
  expect(result.current.firstUnreadId).toBe('u1')
  // One of three read: the divider stays on the entry message.
  rerender({ at: now + 1_000, id: 'u2', seq: 6, read: 5, unread: 2 })
  expect(result.current.firstUnreadId).toBe('u1')
  rerender({ at: now + 2_000, id: 'u3', seq: 7, read: 6, unread: 1 })
  expect(result.current.firstUnreadId).toBe('u1')
  // Whole batch cleared: the finished divider is kept.
  rerender({ at: now + 3_000, id: null as never, seq: null as never, read: 7, unread: 0 })
  expect(result.current.firstUnreadId).toBe('u1')
  // A later reply is a fresh boundary.
  rerender({ at: now + 4_000, id: 'u8', seq: 12, read: 7, unread: 1 })
  expect(result.current.firstUnreadId).toBe('u8')
})

it('takes a new reply after a fresh visit with nothing unread', () => {
  const now = Date.now() + 1_000
  const { result, rerender } = renderHook((p: { at: number; id: string | null; seq: number | null; read: number; unread: number }) => useUnreadAnchor('t', data(p.id, p.seq, p.read, p.unread), p.at), {
    initialProps: { at: now, id: null, seq: null, read: 4, unread: 0 } as { at: number; id: string | null; seq: number | null; read: number; unread: number },
  })
  expect(result.current.firstUnreadId).toBeNull()
  rerender({ at: now + 1_000, id: 'u5', seq: 9, read: 4, unread: 1 })
  expect(result.current.firstUnreadId).toBe('u5')
})
