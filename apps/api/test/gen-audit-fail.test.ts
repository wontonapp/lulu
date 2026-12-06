import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

import { admin, call, cleanup, fakeAgent, FakeBackend, FakeImage, grant, harness, makeClip, until, user, userIdOf } from './mint-helpers.js'

vi.setConfig({ testTimeout: 60_000 })

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)

afterEach(cleanup)

it('stores no files from an image that failed its last audit round', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-audit-fail-'))
  const clip = await makeClip(root)
  const defaults = path.join(root, 'defaults')
  await mkdir(path.join(defaults, 'cat'), { recursive: true })
  await writeFile(path.join(defaults, 'cat', 'portrait.png'), PNG)
  await writeFile(path.join(defaults, 'cat', 'manifest.json'), JSON.stringify({ id: 'cat', name: 'cat', animal: 'cat', portrait: 'portrait.png', clips: {}, source: 'test' }))
  await writeFile(path.join(defaults, 'index.json'), JSON.stringify({ characters: [{ id: 'cat', name: 'cat', order: 0 }] }))

  // The audit never accepts the portrait, so the job runs out of re-draws.
  const agent = fakeAgent({ imageIssues: Array.from({ length: 6 }, () => ['头太大']) })
  const built = await harness({ agent, backends: [new FakeBackend('b0', clip)], images: [new FakeImage('img0')], defaultsDir: defaults })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  await grant(built, adminCookie, await userIdOf(built, 'alice'), 500)
  await call(built, 'GET', '/api/mint/starter', alice)
  await call(built, 'POST', '/api/mint/starter/cat', alice)

  const created = await call(built, 'POST', '/api/mint/orders', alice, {
    kind: 'character',
    payWith: 'credits',
    request: { name: '小狐狸', description: '一只橘色的小狐狸，耳朵尖是白的' },
  })
  const orderId = (created.json().order as { id: string }).id
  await call(built, 'POST', `/api/mint/orders/${orderId}/drafts`, alice)

  await until(async () => {
    await built.genScheduler.tick()
    const failed = built.db.raw
      .prepare("SELECT id FROM gen_jobs WHERE order_id = ? AND state = 'failed' AND error_category IN ('image_audit', 'portrait_release')")
      .get(orderId)
    return failed !== undefined
  })

  const leaked = built.db.raw
    .prepare(
      `SELECT count(*) AS n FROM gen_files f
       WHERE f.order_id = ? AND f.item_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM gen_jobs j WHERE j.file_id = f.id OR j.preview_file_id = f.id OR j.cover_file_id = f.id
           OR j.detail_file_id = f.id OR j.small_file_id = f.id OR j.preview_small_file_id = f.id OR j.frame_thumb_file_id = f.id)
         AND NOT EXISTS (SELECT 1 FROM mint_drafts d WHERE instr(d.files, f.id) > 0)`,
    )
    .get(orderId) as { n: number }
  expect(leaked.n).toBe(0)
})
