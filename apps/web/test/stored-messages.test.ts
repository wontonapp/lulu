import { expect, it } from 'vitest'

import { toStoredMessages, type StoredMessage } from '../src/lib/thread-messages'
import { EMPTY_VIEW } from '../src/lib/task-view'

it('keeps ids and seq on stored rows so unread anchors and seen can find them', () => {
  const rows: StoredMessage[] = [{ id: 'm1', role: 'assistant', text: '答', createdAt: new Date().toISOString(), seq: 7, attachments: [], reactions: [] }]
  const [message] = toStoredMessages(rows, EMPTY_VIEW)
  expect(message?.metadata?.custom).toMatchObject({ messageIds: ['m1'], seq: 7 })
})

it('keeps a bubble channel and delivery state and renders media as a data part', () => {
  const rows: StoredMessage[] = [
    { id: 'b1', role: 'assistant', text: '图.png', createdAt: new Date().toISOString(), seq: 0, attachments: [], reactions: [], channel: 'wechat', delivery: { status: 'sent', sent: 1, total: 1, channel: 'wechat' }, deliverable: { id: 'd1', name: '图.png', path: '/x', size: 1, mime: 'image/png' } },
  ]
  const [message] = toStoredMessages(rows, EMPTY_VIEW)
  expect(message?.metadata?.custom).toMatchObject({ channel: 'wechat', delivery: { status: 'sent' } })
  expect(message?.content[0]).toMatchObject({ type: 'data', name: 'image' })
})

it('fills an empty path for a channel file without a path', () => {
  const rows: StoredMessage[] = [
    { id: 'b1', role: 'assistant', text: 'README', createdAt: new Date().toISOString(), seq: 0, attachments: [], reactions: [], channel: 'wechat', deliverable: { id: 'd1', name: 'README', size: 1, mime: 'text/plain' } },
  ]
  const [message] = toStoredMessages(rows, EMPTY_VIEW)
  expect(message?.content[0]).toMatchObject({ type: 'data', name: 'deliverable', data: { deliverable: { path: '' } } })
})

it('does not revive a stored row that the live stream already removed', () => {
  const rows: StoredMessage[] = [
    { id: 'b1', role: 'assistant', text: '页面', createdAt: new Date().toISOString(), seq: 0, attachments: [], reactions: [], deliverable: { id: 'd1', name: 'index.html', size: 1, mime: 'text/html' } },
    { id: 'b2', role: 'assistant', text: '保留', createdAt: new Date().toISOString(), seq: 0, attachments: [], reactions: [] },
  ]
  const messages = toStoredMessages(rows, { ...EMPTY_VIEW, removedBubbleIds: { b1: true, d1: true } })
  expect(messages.map((row) => row.id)).toEqual(['b2'])
})
