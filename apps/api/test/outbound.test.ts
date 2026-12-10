import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { serializeDelivery } from '../src/outbound/service.js'
import { safeFailure } from '../src/outbound/worker.js'

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<BuiltApp> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-outbound-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      adminPasswordFile: passwordFile,
      modelApiKey: 'test',
      execUrl: 'http://127.0.0.1:1',
      wechatIlinkBaseUrl: 'http://127.0.0.1:9',
      appPublicOrigin: 'https://z.example',
      previewPublicOrigin: 'https://z.example',
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  return built
}

function textRow(built: BuiltApp, overrides: Partial<Parameters<BuiltApp['outboundStore']['enqueue']>[0]> = {}) {
  return built.outboundStore.enqueue({
    userId: 'u1',
    taskId: 't1',
    roundId: 'r1',
    groupKey: 'round:r1',
    channel: 'wechat',
    target: 'peer-1',
    payload: { kind: 'text', text: 'hello' },
    ...overrides,
  })
}

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('outbound store', () => {
  it('keeps chunks of one group in order and claims one at a time', async () => {
    const built = await harness()
    const first = textRow(built, { chunkIndex: 0 })
    const second = textRow(built, { chunkIndex: 1, payload: { kind: 'text', text: 'again' } })
    const a = built.outboundStore.claim(Date.now())
    expect(a?.id).toBe(first.id)
    expect(built.outboundStore.claim(Date.now())).toBeUndefined()
    built.outboundStore.markSent(first.id)
    expect(built.outboundStore.claim(Date.now())?.id).toBe(second.id)
  })

  it('does not let a queued media row block later text chunks', async () => {
    const built = await harness()
    const first = textRow(built, { chunkIndex: 0 })
    const second = textRow(built, { chunkIndex: 1 })
    built.outboundStore.claim(Date.now())
    built.outboundStore.markSent(first.id)
    const media = textRow(built, { groupKey: 'media:r1:1', payload: { kind: 'image', path: '/tmp/a.png', name: 'a.png' } })
    const next = built.outboundStore.claim(Date.now())!
    expect([second.id, media.id]).toContain(next.id)
    built.outboundStore.markSent(next.id)
    expect(built.outboundStore.claim(Date.now())?.id).toBe(next.id === second.id ? media.id : second.id)
  })

  it('only shows delivery state to the owning user', async () => {
    const built = await harness()
    textRow(built)
    expect(built.outboundStore.rounds('t1', ['r1'], 'u1').get('r1')?.total).toBe(1)
    expect(built.outboundStore.rounds('t1', ['r1'], 'other').size).toBe(0)
  })

  it('refuses retry while a row is in flight and only resets failed ones', async () => {
    const built = await harness()
    const failed = textRow(built)
    built.outboundStore.markFailed(failed.id, 'upstream_error', 'boom', '-2')
    const queued = textRow(built, { chunkIndex: 1 })
    expect(built.outboundStore.retryRound('t1', 'r1', 'u1')).toBe('busy')
    built.outboundStore.markSent(queued.id)
    expect(built.outboundStore.retryRound('t1', 'r1', 'u1')).toBe('ok')
    const row = built.outboundStore.get(failed.id)!
    expect(row.status).toBe('queued')
    expect(row.attempts).toBe(0)
    expect(row.error_category).toBeNull()
    expect(row.error_code).toBeNull()
  })


  it('clears the platform code when a send succeeds', async () => {
    const built = await harness()
    const row = textRow(built)
    built.outboundStore.claim(Date.now())
    built.outboundStore.markFailed(row.id, 'limited', '微信限制了发送', '-2')
    expect(built.outboundStore.get(row.id)?.error_code).toBe('-2')
    built.outboundStore.retryRound('t1', 'r1', 'u1')
    built.outboundStore.claim(Date.now())
    built.outboundStore.markSent(row.id)
    expect(built.outboundStore.get(row.id)?.error_code).toBeNull()
  })

  it('serializes one delivery shape and hides retry for uncertain states', () => {
    const base = { status: 'failed' as const, sent: 0, total: 1, channel: 'wechat', attempts: 1, lastAttemptAt: 0 }
    expect(serializeDelivery({ ...base, category: 'rejected' })).toMatchObject({ category: 'rejected', lastAttemptAt: null, canRetry: true })
    expect(serializeDelivery({ ...base, category: 'send_timeout', code: '-2' })).toMatchObject({ code: '-2', canRetry: false })
    expect(serializeDelivery({ ...base, category: 'restart_unknown' }).canRetry).toBe(false)
  })

  it('stores only a safe category sentence and platform code, not host paths or raw errors', () => {
    expect(safeFailure('invalid_input', 'ENOENT')).toEqual({ category: 'invalid_input', message: '内容格式不对或文件不可用' })
    expect(safeFailure('limited', -2)).toEqual({ category: 'limited', message: '对面暂时限制发送', code: '-2' })
    expect(safeFailure('upstream_error', 'x'.repeat(60)).message).toBe('对面出错')
    expect(safeFailure('upstream_error', 'x'.repeat(60)).code).toBeUndefined()
  })

  it('reuses the same client_id across retry and recovery', async () => {
    const built = await harness()
    const row = textRow(built)
    const before = row.client_id
    built.outboundStore.markFailed(row.id, 'upstream_error', 'boom')
    built.outboundStore.markQueued(row.id, 1, 0, 'upstream_error', 'boom')
    expect(built.outboundStore.get(row.id)?.client_id).toBe(before)
  })

  it('keeps media and text failures apart', async () => {
    const built = await harness()
    const text = textRow(built, { chunkIndex: 0 })
    const text2 = textRow(built, { chunkIndex: 1 })
    const media = textRow(built, { groupKey: 'media:r1:1', payload: { kind: 'image', path: '/tmp/a.png', name: 'a.png' } })
    built.outboundStore.failGroupAfter(media, 'invalid_input', 'bad file')
    expect(built.outboundStore.get(text.id)?.status).toBe('queued')
    expect(built.outboundStore.get(text2.id)?.status).toBe('queued')
    built.outboundStore.failGroupAfter(text, 'upstream_error', 'boom')
    expect(built.outboundStore.get(text2.id)?.status).toBe('failed')
    expect(built.outboundStore.get(media.id)?.status).toBe('failed')
  })

  it('wakes at the blocked front chunk, not an expired back chunk', async () => {
    const built = await harness()
    const front = textRow(built, { chunkIndex: 0 })
    textRow(built, { chunkIndex: 1 })
    const later = Date.now() + 60_000
    built.db.raw.prepare("UPDATE outbound_deliveries SET next_retry_at = ? WHERE id = ?").run(later, front.id)
    const due = built.outboundStore.nextDue()!
    expect(due).toBeGreaterThan(Date.now() + 30_000)
  })

  it('keeps identical group keys apart across targets', async () => {
    const built = await harness()
    const a = textRow(built, { target: 'peer-a' })
    const b = textRow(built, { target: 'peer-b' })
    built.outboundStore.failGroupAfter(a, 'upstream_error', 'boom')
    expect(built.outboundStore.get(a.id)?.status).toBe('failed')
    expect(built.outboundStore.get(b.id)?.status).toBe('queued')
  })

  it('recovers a restarted wechat send once and fails webhooks', async () => {
    const built = await harness()
    const once = textRow(built)
    const twice = textRow(built, { chunkIndex: 1 })
    const hook = textRow(built, { channel: 'webhook', target: 'feishu', groupKey: 'notify:n1' })
    for (const row of [once, twice, hook]) {
      built.db.raw.prepare("UPDATE outbound_deliveries SET status = 'sending', recovered = ? WHERE id = ?").run(row.id === twice.id ? 1 : 0, row.id)
    }
    built.outboundStore.recoverSending(Date.now())
    expect(built.outboundStore.get(once.id)?.status).toBe('queued')
    expect(built.outboundStore.get(twice.id)?.status).toBe('failed')
    expect(built.outboundStore.get(hook.id)?.status).toBe('failed')
    const hook2 = textRow(built, { chunkIndex: 1, channel: 'webhook', target: 'feishu', groupKey: 'notify:n2' })
    built.db.raw.prepare("UPDATE outbound_deliveries SET status = 'sending' WHERE id = ?").run(hook2.id)
    built.outboundStore.recoverSending(Date.now())
    expect(built.outboundStore.get(hook2.id)?.status).toBe('failed')
    // A second crash during recovery fails this chunk and its later ones.
    built.db.raw.prepare("UPDATE outbound_deliveries SET status = 'sending', recovered = 1 WHERE id = ?").run(once.id)
    built.outboundStore.recoverSending(Date.now())
    expect(built.outboundStore.get(once.id)?.status).toBe('failed')
    expect(built.outboundStore.get(twice.id)?.status).toBe('failed')
  })
})
