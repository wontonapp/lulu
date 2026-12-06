import { describe, expect, it } from 'vitest'

import { findingOf, reportAll, splitReports, toReport } from '../src/mint/audit-levels.js'

describe('audit levels', () => {
  it('turns a missing tail into a note only while a tail is wanted', () => {
    const tail = { code: 'tail', severity: 'block', detail: '四个角度都未画出尾巴' }
    expect(toReport(tail, true)).toMatchObject({ code: 'tail', level: 'warn' })
    expect(toReport(tail, false)).toMatchObject({ code: 'tail', level: 'block' })
    expect(toReport({ code: 'tail', severity: 'block', detail: '多出了一条尾巴' }, false)).toMatchObject({ code: 'tail', level: 'block' })
  })

  it('lets a designed nose stay a note even when the model blocks it', () => {
    const nose = { code: 'nose', severity: 'block', detail: '正面有个鼻子' }
    expect(toReport(nose, true, true)).toMatchObject({ code: 'nose', level: 'warn' })
    expect(toReport(nose, true, false)).toMatchObject({ code: 'nose', level: 'block' })
  })

  it('blocks hard faults and keeps consistency detail soft', () => {
    expect(toReport({ code: 'text', severity: 'block', detail: '背景里有一块写着字的小木牌' }, true)).toMatchObject({ code: 'text', level: 'block' })
    expect(toReport({ code: 'glitch', severity: 'block', detail: '第 4 格整帧横向拉丝' }, true)).toMatchObject({ code: 'glitch', level: 'block' })
    expect(toReport({ code: 'color', severity: 'warn', detail: '正面的配色和定妆图不一致' }, true)).toMatchObject({ code: 'color', level: 'warn' })
    expect(toReport({ code: 'consistency', severity: 'warn', detail: '背面的耳朵比定妆图小一点，不一致' }, true)).toMatchObject({ code: 'consistency', level: 'warn' })
  })

  it('falls back to other for an unknown code', () => {
    expect(toReport({ code: 'nonsense', severity: 'block', detail: '某处怪怪的' }, true)).toMatchObject({ code: 'other', level: 'block', text: '画面没通过审核' })
  })

  it('keeps the cell and angle for the thumbnail mark', () => {
    const one = toReport({ code: 'crop', severity: 'block', detail: '第 2 格的左边缘出画' }, true)
    expect(one.text).toBe('第 2 格：角色被裁出画面')
    expect(one.cell).toBe(2)
    expect(toReport({ code: 'tail', severity: 'block', detail: '背面的尾巴少了一截' }, true).angle).toBe('背面')
  })

  it('still recovers a code from a plain sentence', () => {
    expect(findingOf('多出四只爪子')).toMatchObject({ code: 'limbs' })
  })

  it('splits a verdict without losing either side', () => {
    const split = splitReports(reportAll([findingOf('多出四只爪子'), findingOf('背景有噪点')], true))
    expect(split.issues).toEqual(['多出了身体或爪子'])
    expect(split.warnings).toEqual(['背景有杂点'])
  })
})
