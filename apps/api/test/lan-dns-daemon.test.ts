import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// @ts-expect-error the daemon is a plain .mjs script outside the API program
import { createSync, writeState } from '../../../scripts/lan-dns-daemon.mjs'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function target(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lan-dns-daemon-'))
  dirs.push(dir)
  return path.join(dir, 'status.json')
}

describe('LAN DNS daemon state file', () => {
  it('survives concurrent writes without leaving temp files behind', async () => {
    const file = await target()
    await Promise.all(
      Array.from({ length: 40 }, (_, index) => writeState(file, { kind: 'ok', localIp: `192.0.2.${index}`, dns: {}, at: index })),
    )
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { kind: string }
    expect(parsed.kind).toBe('ok')
    expect(await readdir(path.dirname(file))).toEqual(['status.json'])
  })

  it('runs overlapping ticks one at a time', async () => {
    const file = await target()
    let active = 0
    let peak = 0
    const api = {
      list: async () => {
        active += 1
        peak = Math.max(peak, active)
        await new Promise((resolve) => setTimeout(resolve, 5))
        active -= 1
        return []
      },
      create: async () => undefined,
      update: async () => undefined,
    }
    const sync = createSync({ names: ['lan.example'], statusPath: file, api, lookup: async () => [] })
    await Promise.all([sync(), sync(), sync()])
    expect(peak).toBe(1)
    expect(JSON.parse(await readFile(file, 'utf8')).kind).toBe('ok')
  })
})
