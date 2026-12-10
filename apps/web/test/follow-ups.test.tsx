// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'

import { useFollowUps } from '../src/features/suggest/followup/store'
import type { WireEvent } from '../src/lib/task-view'

const seed = { roundId: 'r2', items: [{ label: '再问一句', prompt: '再问一句' }] }
let seq = 0
const event = (kind: string, payload: Record<string, unknown>): WireEvent => ({ seq: ++seq, ts: '', kind, payload }) as unknown as WireEvent
const shown = (events: WireEvent[]) => renderHook(() => useFollowUps(events, seed)).result.current

it('keeps the chips while the journal replays their own round', () => {
  // Coming back with an older round still open: the replay starts before the newest round.
  expect(shown([event('round.started', { roundId: 'r1' }), event('round.started', { roundId: 'r2' }), event('message.user', { messageId: 'r2', text: '问' })])).toEqual(seed)
})

it('takes them away when something newer starts or the reader says something', () => {
  expect(shown([event('round.started', { roundId: 'r3' })])).toBeNull()
  expect(shown([event('round.started', { roundId: 'r2' }), event('message.user', { messageId: 'r2', text: '问' }), event('message.user', { messageId: 'm9', text: '新的一句' })])).toBeNull()
})

it('lets the live event replace the stored copy', () => {
  const live = { roundId: 'r3', items: [{ label: '换一个', prompt: '换一个' }] }
  expect(shown([event('round.started', { roundId: 'r3' }), event('round.follow_ups', live)])).toEqual(live)
})
