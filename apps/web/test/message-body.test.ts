import { describe, expect, it } from 'vitest'

import { chatBody } from '../src/lib/send-message'

describe('a chat message body', () => {
  it('carries the client id and the composer typing flag', () => {
    expect(chatBody('有人吗', 'client-1', false, [])).toEqual({ text: '有人吗', clientId: 'client-1', typing: false })
    expect(chatBody('有人吗', 'client-1', true, [])).toEqual({ text: '有人吗', clientId: 'client-1', typing: true })
  })

  it('attaches uploaded files only when there are some', () => {
    expect(chatBody('看图', 'client-2', undefined, ['uploads/a.png'])).toEqual({ text: '看图', attachments: ['uploads/a.png'], clientId: 'client-2' })
    expect(chatBody('看图', 'client-2', undefined, [])).not.toHaveProperty('attachments')
  })
})
