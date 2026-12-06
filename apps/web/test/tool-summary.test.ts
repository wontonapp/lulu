import { describe, expect, it } from 'vitest'

import { resolveShowToolDetails } from '../src/lib/display-prefs'
import { groupSummary, processLabel, runningSummary } from '../src/lib/tools'

describe('tool step copy', () => {
  it('names kinds of work, deduped and capped, never the command text', () => {
    expect(groupSummary(['web.search', 'web.fetch', 'file.write', 'file.read'])).toBe('做了 4 步（查资料、写文档等）')
    expect(groupSummary(['file.write', 'file.edit'])).toBe('做了 2 步（写文档）')
    expect(groupSummary(['shell.run', 'python.run'])).toBe('做了 2 步（处理文件、计算）')
  })

  it('describes the running file by what it will become', () => {
    expect(runningSummary('file.write', { path: 'public/通知.docx' })).toBe('正在写 Word 文件')
    expect(runningSummary('file.write', { path: '报销.xlsx' })).toBe('正在做表格')
    expect(runningSummary('shell.run', { command: 'pip install openpyxl && python a.py' })).toBe('正在处理文件')
    expect(runningSummary('python.run', { code: 'print(1)' })).toBe('正在计算')
    expect(runningSummary('web.search', { query: '电价' })).toBe('正在搜索')
  })

  it('defaults to collapsed, except for admins who never chose', () => {
    expect(resolveShowToolDetails(null, 'member')).toBe(false)
    expect(resolveShowToolDetails(null, undefined)).toBe(false)
    expect(resolveShowToolDetails(null, 'admin')).toBe(true)
    expect(resolveShowToolDetails('0', 'admin')).toBe(false)
    expect(resolveShowToolDetails('1', 'member')).toBe(true)
  })

  it('labels a finished process with its step count and duration', () => {
    expect(processLabel(12, 180_000)).toBe('过程（12 步，用时 3 分钟）')
    expect(processLabel(0, 5_000)).toBe('过程（用时 5 秒）')
    expect(processLabel(1, 600)).toBe('过程（1 步，用时 1 秒）')
  })
})
