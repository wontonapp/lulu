import { describe, expect, it } from 'vitest'

import { UserEvents } from '../src/user-events.js'

describe('user event delivery', () => {
  it('hands a synchronous burst to each listener once', async () => {
    const events = new UserEvents()
    let batches = 0
    const received: number[] = []
    events.subscribe('u', 0, (events) => {
      batches += 1
      for (const event of events) received.push(event.seq)
    })
    for (let index = 0; index < 5; index += 1) events.publish('u', 'tasks', {})
    expect(received).toEqual([])
    await Promise.resolve()
    expect(batches).toBe(1)
    expect(received).toEqual([1, 2, 3, 4, 5])
  })
})
