import { expect, it } from 'vitest'

import { driveUntil } from './mint-helpers.js'

function fake(
  onTick: (round: number, notify: () => void) => Promise<void> | void,
  snapshots: (round: number) => Record<string, unknown>,
  drain: () => Promise<boolean> = async () => true,
) {
  const listeners = new Set<() => void>()
  const notify = (): void => { for (const listener of listeners) listener() }
  let round = 0
  return {
    get round() { return round },
    async tick() { round += 1; await onTick(round, notify) },
    drain,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    snapshot() { return snapshots(round) },
  }
}

it('keeps driving while queued work sends progress events', async () => {
  const scheduler = fake(async (round, notify) => {
    if (round < 20) setTimeout(notify, 2)
  }, (round) => ({ round }))
  await driveUntil(scheduler, () => scheduler.round >= 20, () => scheduler.snapshot())
  expect(scheduler.round).toBe(20)
})

it('waits for an event while background work keeps the snapshot still', async () => {
  let background = 0
  const scheduler = fake(async (_round, notify) => {
    background += 1
    if (background < 3) setTimeout(() => { background -= 1; notify() }, 2)
  }, () => ({ state: 'running' }), async () => background === 0)
  await driveUntil(scheduler, () => background === 0 && scheduler.round >= 3, () => scheduler.snapshot())
  expect(background).toBe(0)
  expect(scheduler.round).toBeGreaterThanOrEqual(3)
})

it('keeps waiting without events while background work is unfinished', async () => {
  const scheduler = fake(() => undefined, () => ({ state: 'running' }), async () => false)
  const waiting = driveUntil(scheduler, () => false, () => scheduler.snapshot()).then(() => 'done')
  const verdict = await Promise.race([waiting, new Promise((resolve) => setTimeout(() => resolve('waiting'), 30))])
  expect(verdict).toBe('waiting')
})

it('fails fast with a snapshot when ticks stop changing anything', async () => {
  const scheduler = fake(() => undefined, () => ({ state: 'running', round: 0 }))
  const error = await driveUntil(scheduler, () => false, () => scheduler.snapshot()).catch((caught: Error) => caught)
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toContain('running')
})
