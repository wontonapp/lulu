import { describe, expect, it } from 'vitest'

import { describeCategory } from '../src/lib/errors'

describe('failure copy for non-technical users', () => {
  it('turns a step limit into "接着做" or "重来一次" and never says 步数', () => {
    const copy = describeCategory('step_limit')
    expect(copy.title).toContain('太久了')
    expect(copy.hint).toContain('接着做')
    expect(copy.hint).toContain('重来一次')
    expect(copy.title).not.toContain('步数')
  })

  it('keeps the uploads safe when the model is unreachable', () => {
    const copy = describeCategory('model_unavailable')
    expect(copy.title).toContain('连不上')
    expect(copy.hint).toContain('不用重打')
  })

  it('shows a model idle timeout as "模型太久没回话" with a way to continue', () => {
    const copy = describeCategory('upstream_timeout')
    expect(copy.title).toContain('模型太久没回话')
    expect(copy.hint).toContain('接着做')
  })
})
