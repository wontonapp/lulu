import { describe, expect, it } from 'vitest'

import { clearHistory, normalizeHistoryText, rememberHistory, searchHistory } from '../src/features/suggest/composer/history-store'

const ctx = (text: string) => ({ chatId: 'chat-1', chatKind: 'main' as const, projectId: null, text, cursor: text.length, isMobile: false })

describe('input history', () => {
  it('suggests what the same account sent before and keeps accounts apart', async () => {
    await rememberHistory('alice', { text: '把这份会议纪要整理成周报', chatKind: 'main', chatId: 'chat-1', projectId: null })
    await rememberHistory('bob', { text: '把这份录音转成文字', chatKind: 'main', chatId: 'chat-2', projectId: null })
    const mine = await searchHistory('alice', ctx('把这份'))
    expect(mine.map((one) => one.chipLabel)).toEqual(['把这份会议纪要整理成周报'])
    expect(mine[0]?.mode).toBe('suffix')
    expect(mine[0]?.insertText).toBe('会议纪要整理成周报')
    const theirs = await searchHistory('bob', ctx('把这份'))
    expect(theirs.map((one) => one.chipLabel)).toEqual(['把这份录音转成文字'])
  })

  it('needs two characters and drops junk', async () => {
    await rememberHistory('carol', { text: '看看这个', chatKind: 'main', chatId: 'c', projectId: null })
    expect(await searchHistory('carol', ctx('看'))).toEqual([])
    expect(await searchHistory('carol', ctx('看看'))).toHaveLength(1)
    expect(normalizeHistoryText('好的')).toBe('好的')
    expect(normalizeHistoryText('sk-abcdefghijklmnop')).toBeNull()
    expect(normalizeHistoryText('帮我用这个 key 调下接口 sk-abcdefghijklmnop')).toBeNull()
    expect(normalizeHistoryText('token 是 ghp_abcdefghijklmnopqrst')).toBeNull()
    expect(normalizeHistoryText('Bearer eyJhbGciOi.eyJzdWIiOjEyMw.c2lnbmF0dXJl')).toBeNull()
    expect(normalizeHistoryText('，。！')).toBeNull()
    expect(normalizeHistoryText('sk-abcdefghijklmnop')).toBeNull()
  })

  it('dedupes a repeated line and raises it above an older one', async () => {
    await rememberHistory('dave', { text: '查一下今天的线上报错', chatKind: 'main', chatId: 'c', projectId: null })
    await rememberHistory('dave', { text: '查一下昨天的发布记录', chatKind: 'main', chatId: 'c', projectId: null })
    await rememberHistory('dave', { text: '查一下昨天的发布记录', chatKind: 'main', chatId: 'c', projectId: null })
    const hits = await searchHistory('dave', ctx('查一下'))
    expect(hits).toHaveLength(2)
    expect(hits[0]?.chipLabel).toBe('查一下昨天的发布记录')
  })

  it('leaves nothing after a clear', async () => {
    await rememberHistory('erin', { text: '导出上周的表格', chatKind: 'main', chatId: 'c', projectId: null })
    await clearHistory('erin')
    expect(await searchHistory('erin', ctx('导出'))).toEqual([])
  })
})
