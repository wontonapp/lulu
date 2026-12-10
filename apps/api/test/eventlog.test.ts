import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog } from '../src/eventlog.js'

const dirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function build(): Promise<{ dir: string; log: EventLog }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-eventlog-'))
  dirs.push(dir)
  return { dir, log: new EventLog(dir) }
}

function frame(length = 200): string {
  return 'f'.repeat(length)
}

describe('event log', () => {
  it('writes one task in sequence order even when appends overlap', async () => {
    const { dir, log } = await build()
    await Promise.all(Array.from({ length: 50 }, (_, index) => log.append('t', 'log', { level: 'info', message: String(index) })))
    const lines = (await readFile(path.join(dir, 'events', 't.jsonl'), 'utf8')).trim().split('\n')
    const seqs = lines.map((line) => (JSON.parse(line) as { seq: number }).seq)
    expect(seqs).toEqual(Array.from({ length: 50 }, (_, index) => index + 1))
    expect((await log.history('t', 0)).map((event) => event.seq)).toEqual(seqs)
  })

  it('reports a failed write and still serves the event from memory', async () => {
    const { dir, log } = await build()
    await log.append('t', 'log', { level: 'info', message: 'first' })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await rm(path.join(dir, 'events'), { recursive: true, force: true })
    await log.append('t', 'log', { level: 'warn', message: 'second' })
    expect(errors).toHaveBeenCalledTimes(1)
    expect((await log.history('t', 0)).map((event) => event.payload)).toContainEqual({ level: 'warn', message: 'second' })
  })

  it('drops the heap copy on release but replays the journal', async () => {
    const { log } = await build()
    for (let index = 0; index < 10; index += 1) await log.append('t', 'log', { level: 'info', message: String(index) })
    log.release('t')
    expect(log.resident('t')).toBe(0)
    const events = await log.history('t', 0)
    expect(events).toHaveLength(10)
    expect(events.at(-1)?.payload).toEqual({ level: 'info', message: '9' })
  })

  it('streams screenshot frames without journaling them', async () => {
    const { log } = await build()
    for (let index = 0; index < 30; index += 1) await log.append('t', 'log', { level: 'info', message: String(index) })
    for (let index = 0; index < 200; index += 1) await log.append('t', 'browser.frame', { taskId: 't', mime: 'image/jpeg', data: frame(), url: 'http://x' })
    expect(log.resident('t')).toBe(30)
    const events = await log.history('t', 0, undefined, 1_000)
    expect(events.filter((event) => event.kind === 'browser.frame')).toHaveLength(0)
    expect(events).toHaveLength(30)
  })

  it('bounds the heap tail and still replays older events', async () => {
    const { log } = await build()
    for (let index = 0; index < 600; index += 1) await log.append('t', 'log', { level: 'info', message: `${index} ${'x'.repeat(20)}` })
    expect(log.resident('t')).toBeLessThanOrEqual(400)
    const events = await log.history('t', 0, undefined, 1_000)
    expect(events).toHaveLength(600)
    expect(events[0]?.payload).toEqual({ level: 'info', message: `0 ${'x'.repeat(20)}` })
  })

  it('replays a middle range from the byte index after a reload', async () => {
    const { dir, log } = await build()
    for (let index = 0; index < 1_000; index += 1) await log.append('t', 'log', { level: 'info', message: `${index} ${'多'.repeat(8)}` })
    const reader = new EventLog(dir)
    expect((await reader.history('t', 990)).map((event) => event.seq)).toEqual([991, 992, 993, 994, 995, 996, 997, 998, 999, 1_000])
    expect((await reader.history('t', 990, 995)).map((event) => event.seq)).toEqual([991, 992, 993, 994, 995])
    expect(await reader.history('t', 1_000)).toEqual([])
    expect((await reader.history('t', 0, undefined, 3)).map((event) => event.seq)).toEqual([1, 2, 3])
  })

  it('remembers where each round started', async () => {
    const { dir, log } = await build()
    await log.append('t', 'log', { level: 'info', message: 'before' })
    await log.append('t', 'round.started', { taskId: 't', roundId: 'r1' })
    await log.append('t', 'log', { level: 'info', message: 'after' })
    expect(await log.startSeq('t', 'r1')).toBe(2)
    expect(await log.startSeq('t', 'missing')).toBe(0)
    expect(await new EventLog(dir).startSeq('t', 'r1')).toBe(2)
  })
})

it('finds a round start after its index was evicted', async () => {
  const { log } = await build()
  await log.append('hot', 'round.started', { taskId: 'hot', roundId: 'r1' })
  for (let index = 0; index < 101; index += 1) await log.seq(`cold-${index}`)
  expect(await log.startSeq('hot', 'r1')).toBe(1)
})

describe('seq across rebuilds', () => {
  it('keeps an unsaved frame seq when the index is rebuilt', async () => {
    const { log } = await build()
    await log.append('t', 'round.started', { taskId: 't', roundId: 'r1' })
    await log.append('t', 'browser.frame', { taskId: 't', mime: 'image/jpeg', data: 'AA==' })
    for (let index = 0; index < 101; index += 1) await log.seq(`cold-${index}`)
    await log.history('t', 0)
    expect(await log.seq('t')).toBe(2)
    expect((await log.append('t', 'log', { level: 'info', message: 'after' })).seq).toBe(3)
  })

  it('survives two rebuilds racing without losing the trailing newline', async () => {
    const { dir, log } = await build()
    for (let index = 0; index < 3; index += 1) await log.append('t', 'log', { level: 'info', message: String(index) })
    const file = path.join(dir, 'events', 't.jsonl')
    await writeFile(file, (await readFile(file, 'utf8')).trimEnd(), 'utf8')
    await Promise.all([log.history('t', 0), log.history('t', 0)])
    await log.append('t', 'log', { level: 'info', message: 'after' })
    const raw = await readFile(file, 'utf8')
    expect(raw.endsWith('\n')).toBe(true)
    expect(raw.endsWith('\n\n')).toBe(false)
    expect((await new EventLog(dir).history('t', 0)).map((event) => event.seq)).toEqual([1, 2, 3, 4])
  })
})

describe('stream readers', () => {
  it('is not considered open just because the task was appended to', async () => {
    const { log } = await build()
    await log.append('t', 'log', { level: 'info', message: 'x' })
    expect(log.streamOpen('t')).toBe(false)
  })

  it('counts readers and only closes at the last one', () => {
    const log = new EventLog('/tmp/never-read')
    log.streamOpened('t')
    log.streamOpened('t')
    log.streamClosed('t')
    expect(log.streamOpen('t')).toBe(true)
    log.streamClosed('t')
    expect(log.streamOpen('t')).toBe(false)
  })

  it('forgets readers with the task', async () => {
    const { log } = await build()
    log.streamOpened('t')
    await log.remove('t')
    expect(log.streamOpen('t')).toBe(false)
  })
})

describe('journal repairs', () => {
  it('terminates a trailing partial line so the next append stays parseable', async () => {
    const { dir, log } = await build()
    for (let index = 0; index < 3; index += 1) await log.append('t', 'log', { level: 'info', message: String(index) })
    const file = path.join(dir, 'events', 't.jsonl')
    await writeFile(file, (await readFile(file, 'utf8')).trimEnd(), 'utf8')
    const reader = new EventLog(dir)
    expect((await reader.history('t', 0)).map((event) => event.seq)).toEqual([1, 2, 3])
    await reader.append('t', 'log', { level: 'info', message: 'after' })
    expect((await new EventLog(dir).history('t', 0)).map((event) => event.seq)).toEqual([1, 2, 3, 4])
  })

  it('rebuilds the index when the file size no longer matches', async () => {
    const { dir, log } = await build()
    for (let index = 0; index < 18; index += 1) await log.append('t', 'log', { level: 'info', message: `${index} ${'x'.repeat(30)}` })
    const file = path.join(dir, 'events', 't.jsonl')
    const raw = (await readFile(file, 'utf8')).split('\n').slice(0, 10).join('\n') + '\n'
    await writeFile(file, raw, 'utf8')
    const reader = new EventLog(dir)
    expect((await reader.history('t', 9)).map((event) => event.seq)).toEqual([10])
  })
})

  it('does not journal restart frames, so a fresh replay stays connected', async () => {
    const { dir, log } = await build()
    await log.append('t', 'log', { level: 'info', message: 'before' })
    for (let index = 0; index < 3; index += 1) await log.append('t', 'server.restarting', { at: index })
    await log.append('t', 'log', { level: 'info', message: 'after' })
    const reader = new EventLog(dir)
    const events = await reader.history('t', 0)
    expect(events.filter((event) => event.kind === 'server.restarting')).toHaveLength(0)
    expect(events.map((event) => event.kind)).toEqual(['log', 'log'])
  })
