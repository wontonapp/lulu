import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../src/eventlog.js'

const dirs: string[] = []

async function log(): Promise<{ log: EventLog; dir: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eventlog-close-'))
  dirs.push(dir)
  return { log: new EventLog(dir), dir }
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('event log close', () => {
  it('creates the journal directory before settle returns', async () => {
    const { log: events, dir } = await log()
    const started = performance.now()
    await events.settle()
    expect(performance.now() - started).toBeLessThan(500)
    expect((await stat(path.join(dir, 'events'))).isDirectory()).toBe(true)
  })

  it('does not write an append that starts after stop', async () => {
    const { log: events, dir } = await log()
    events.stop()
    await events.append('t', 'log', { level: 'info', message: 'after stop' })
    await expect(readFile(path.join(dir, 'events', 't.jsonl'), 'utf8')).rejects.toThrow()
  })

  it('waits for an append that is still loading', async () => {
    const { log: events, dir } = await log()
    const pending = events.append('t', 'log', { level: 'info', message: 'still loading' })
    await events.settle()
    expect(await readFile(path.join(dir, 'events', 't.jsonl'), 'utf8')).toContain('still loading')
    await pending
  })


  it('waits for an append on an already loaded task', async () => {
    const { log: events, dir } = await log()
    await events.append('t', 'log', { level: 'info', message: 'first' })
    const second = events.append('t', 'log', { level: 'info', message: 'second' })
    const started = performance.now()
    await events.settle()
    expect(performance.now() - started).toBeLessThan(500)
    const text = await readFile(path.join(dir, 'events', 't.jsonl'), 'utf8')
    expect(text).toContain('first')
    expect(text).toContain('second')
    await second
  })
})
