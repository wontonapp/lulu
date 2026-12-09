import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { EventLog } from '../src/eventlog.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const MAX_TAIL = 400

const dirs: string[] = []

afterEach(async () => {
  for (const created of dirs.splice(0)) await rm(created, { recursive: true, force: true })
})

async function fresh(): Promise<{ dir: string; log: EventLog }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'r34-eventlog-'))
  dirs.push(dir)
  return { dir, log: new EventLog(dir) }
}

const batch = fc.array(fc.boolean(), { maxLength: 120 })

function seqOf(line: string): number {
  const parsed: unknown = JSON.parse(line)
  if (typeof parsed !== 'object' || parsed === null || !('seq' in parsed) || typeof parsed.seq !== 'number') {
    throw new Error(`bad journal line: ${line.slice(0, 80)}`)
  }
  return parsed.seq
}

async function appendBatch(log: EventLog, frames: boolean[]): Promise<number[]> {
  const events = await Promise.all(
    frames.map((frame, index) =>
      frame
        ? log.append('t', 'browser.frame', { taskId: 't', mime: 'image/jpeg', data: 'f'.repeat(index % 40), url: 'http://x' })
        : log.append('t', 'log', { level: 'info', message: String(index) }),
    ),
  )
  return events.map((event) => event.seq)
}

describe('event journal stays ordered and the heap tail bounded', () => {
  it('concurrent appends get strictly increasing sequence numbers', async () => {
    await fc.assert(
      fc.asyncProperty(batch, async (frames) => {
        const { dir, log } = await fresh()
        const seqs = await appendBatch(log, frames)
        expect(seqs).toEqual(Array.from({ length: frames.length }, (_, index) => index + 1))
        const raw = await readFile(path.join(dir, 'events', 't.jsonl'), 'utf8').catch(() => '')
        const lines = raw === '' ? [] : raw.trim().split('\n')
        const onDisk = lines.map(seqOf)
        const persisted = seqs.filter((_, index) => !frames[index])
        expect(onDisk).toEqual(persisted)
        const replayed = (await log.history('t', 0)).map((event) => event.seq)
        expect(replayed).toEqual(persisted)
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 10)) },
    )
  })

  it('the resident tail never exceeds its limit and frames never enter it', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 520 }), async (count) => {
        const { log } = await fresh()
        for (let index = 0; index < count; index += 1) {
          if (index % 3 === 0) await log.append('t', 'browser.frame', { taskId: 't', mime: 'image/jpeg', data: 'x', url: 'http://x' })
          else await log.append('t', 'log', { level: 'info', message: String(index) })
        }
        const nonFrames = count - Math.ceil(count / 3)
        expect(log.resident('t')).toBe(Math.min(nonFrames, MAX_TAIL))
        expect((await log.history('t', 0, undefined, 2_000)).length).toBe(nonFrames)
      }),
      { numRuns: Math.max(3, Math.floor(RUNS / 20)) },
    )
  })

  it('release drops memory but keeps replay, and sequence keeps climbing', async () => {
    await fc.assert(
      fc.asyncProperty(batch, fc.array(fc.boolean(), { maxLength: 20 }), async (first, second) => {
        const { log } = await fresh()
        await appendBatch(log, first)
        const before = await log.seq('t')
        log.release('t')
        expect(log.resident('t')).toBe(0)
        expect((await log.history('t', 0, undefined, 5_000)).length).toBe(first.filter((frame) => !frame).length)
        await appendBatch(log, second)
        expect(await log.seq('t')).toBe(before + second.length)
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 20)) },
    )
  })
})
