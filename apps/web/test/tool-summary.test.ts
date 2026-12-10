import { describe, expect, it } from 'vitest'

import { resolveShowToolDetails } from '../src/lib/display-prefs'
import { groupSummary, processLabel, runningSummary } from '../src/lib/tools'

describe('tool step copy', () => {
  it('names kinds of work, deduped and capped, never the command text', () => {
    expect(groupSummary(['web_search', 'web_fetch', 'file_write', 'file_read'])).toBe('做了 4 步（查资料、写文档等）')
    expect(groupSummary(['file_write', 'file_edit'])).toBe('做了 2 步（写文档）')
    expect(groupSummary(['shell_run', 'python_run'])).toBe('做了 2 步（处理文件、计算）')
  })

  it('describes the running file by what it will become', () => {
    expect(runningSummary('file_write', { path: 'public/通知.docx' })).toBe('正在写 Word 文件')
    expect(runningSummary('file_write', { path: '报销.xlsx' })).toBe('正在做表格')
    expect(runningSummary('shell_run', { command: 'pip install openpyxl && python a.py' })).toBe('正在处理文件')
    expect(runningSummary('python_run', { code: 'print(1)' })).toBe('正在计算')
    expect(runningSummary('web_search', { query: '电价' })).toBe('正在搜索')
  })

  it('defaults to collapsed, except for admins who never chose', () => {
    expect(resolveShowToolDetails(null, 'member')).toBe(false)
    expect(resolveShowToolDetails(null, undefined)).toBe(false)
    expect(resolveShowToolDetails(null, 'admin')).toBe(true)
    expect(resolveShowToolDetails('0', 'admin')).toBe(false)
    expect(resolveShowToolDetails('1', 'member')).toBe(true)
  })

  it('labels a process by its steps and never by a clock', () => {
    expect(processLabel(12)).toContain('12')
    expect(processLabel(0)).not.toMatch(/\d/)
  })
})
