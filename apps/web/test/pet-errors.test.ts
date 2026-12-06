import { describe, expect, it } from 'vitest'

import { ApiError } from '../src/lib/api'
import { petError } from '../src/features/pets/labels'

describe('mint failure titles', () => {
  it('names the frame gate and the picture audit differently', () => {
    expect(petError(new ApiError('frame_off', 502, '')).title).toBe('生成的画面跑偏了')
    expect(petError(new ApiError('image_audit', 502, '')).title).toBe('这版画得不对')
  })

  it('keeps the generic title for unknown failures', () => {
    expect(petError(new ApiError('generator_failed', 502, '')).title).toBe('生成没有成功')
  })
})
