import { expect, it } from 'vitest'

import { noticeText } from '../src/features/chat/notice'

it('keeps the failure category out of the human sentence', () => {
  expect(noticeText('safety_unavailable', '超时', '')).not.toContain('超时')
})
