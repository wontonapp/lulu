import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EventLog } from '../src/eventlog.js'

let dir = ''
let log: EventLog

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-eventlog-'))
  log = new EventLog(dir)
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('global event listeners', () => {
  it('sees every task without delaying append and stops after unsubscribe', async () => {
    const seen: string[] = []
    const stop = log.subscribeAll((taskId, event) => {
      seen.push(`${taskId}:${event.kind}`)
    })
    await log.append('one', 'round.started', { taskId: 'one', roundId: 'r1' })
    await vi.waitFor(() => expect(seen).toEqual(['one:round.started']))
    stop()
    await log.append('two', 'round.started', { taskId: 'two', roundId: 'r2' })
    await new Promise((resolve) => queueMicrotask(() => resolve(undefined)))
    expect(seen).toEqual(['one:round.started'])
  })

  it('keeps appending when one observer throws', async () => {
    const seen: string[] = []
    log.subscribeAll(() => {
      throw new Error('broken observer')
    })
    log.subscribeAll((taskId) => {
      seen.push(taskId)
    })
    await log.append('one', 'round.started', { taskId: 'one', roundId: 'r1' })
    await vi.waitFor(() => expect(seen).toEqual(['one']))
    const head = await log.seq('one')
    expect(head).toBe(1)
  })
})
