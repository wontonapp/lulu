import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { readLanDnsState } from '../src/lan-dns-status.js'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function file(content: unknown): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lan-dns-'))
  dirs.push(dir)
  const target = path.join(dir, 'status.json')
  if (content !== undefined) await writeFile(target, typeof content === 'string' ? content : JSON.stringify(content))
  return target
}

describe('LAN DNS status file', () => {
  it('reports a missing or unreadable file as unconfigured', async () => {
    expect(readLanDnsState(await file(undefined))).toMatchObject({ kind: 'unconfigured' })
    expect(readLanDnsState(await file('not json'))).toMatchObject({ kind: 'unconfigured' })
    expect(readLanDnsState(await file([1, 2]))).toMatchObject({ kind: 'unconfigured' })
  })

  it('passes a fresh state through', async () => {
    const now = Date.now()
    const target = await file({ kind: 'ok', localIp: '192.0.2.10', dns: { 'lan.example': ['192.0.2.10'] }, at: now })
    expect(readLanDnsState(target, now + 1_000)).toMatchObject({ kind: 'ok', localIp: '192.0.2.10' })
    const failed = await file({ kind: 'failed', localIp: '', dns: {}, at: now, category: 'auth', reason: 'DNS 密钥无效或权限不够' })
    expect(readLanDnsState(failed, now)).toMatchObject({ kind: 'failed', category: 'auth' })
  })

  it('treats a state nobody updated for 15 minutes as failed', async () => {
    const now = Date.now()
    const target = await file({ kind: 'ok', localIp: '192.0.2.10', dns: {}, at: now })
    expect(readLanDnsState(target, now + 16 * 60_000)).toMatchObject({ kind: 'failed', category: 'stale' })
  })
})
