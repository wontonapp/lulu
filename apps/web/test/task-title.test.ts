import { describe, expect, it } from 'vitest'

import { taskTitle } from '../src/lib/types'

describe('task title', () => {
  it('falls back to the first message when title and prompt are empty', () => {
    expect(taskTitle({ title: '', prompt: '', firstMessage: '整理报销表。按类别汇总' })).toBe('整理报销表')
  })

  it('gives a task a non-empty name when there is no text at all', () => {
    expect(taskTitle({ title: '', prompt: '' })).not.toBe('')
  })

  it('prefers the title the agent set', () => {
    expect(taskTitle({ title: '茶饮开店观察', prompt: '把这三条结论做成网页' })).toBe('茶饮开店观察')
  })
})
