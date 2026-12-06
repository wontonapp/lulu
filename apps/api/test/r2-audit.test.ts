import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterEach, describe, expect, it } from 'vitest'

import type { MintAgentModel } from '../src/mint/agent/model.js'
import { admin, call, cleanup, fakeAgent, FakeBackend, FakeImage, grant, harness, makeClip, until, user, userIdOf } from './mint-helpers.js'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)
const RED_PNG = PNG

afterEach(cleanup)

async function redClip(dir: string): Promise<string> {
  const file = path.join(dir, `red-${Date.now()}.mp4`)
  await promisify(execFile)('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=4', '-pix_fmt', 'yuv420p', '-an', file])
  return file
}

async function world(options: { agent?: MintAgentModel; clipRed?: boolean; portraitRed?: boolean; holdPolls?: number } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-r2a-'))
  const clip = options.clipRed === true ? await redClip(root) : await makeClip(root)
  const defaults = path.join(root, 'defaults', 'cat')
  await mkdir(defaults, { recursive: true })
  await writeFile(path.join(defaults, 'portrait.png'), options.portraitRed === false ? PNG : RED_PNG)
  await writeFile(path.join(defaults, 'manifest.json'), JSON.stringify({ id: 'cat', name: '灰猫', animal: 'cat', portrait: 'portrait.png', clips: {}, source: 'test' }))
  await writeFile(path.join(root, 'defaults', 'index.json'), JSON.stringify({ characters: [{ id: 'cat', name: '灰猫', order: 0 }] }))
  const backend = new FakeBackend('b0', clip)
  backend.holdPolls = options.holdPolls ?? 2
  const image = new FakeImage('img0', 'device')
  const agent = options.agent ?? fakeAgent()
  const built = await harness({ agent, backends: [backend], images: [image], defaultsDir: path.join(root, 'defaults') })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const aliceId = await userIdOf(built, 'alice')
  await grant(built, adminCookie, aliceId, 200)
  await call(built, 'GET', '/api/mint/starter', alice)
  const petId = ((await call(built, 'POST', '/api/mint/starter/cat', alice)).json().pet as Record<string, unknown>).id as string
  return { built, backend, image, agent, adminCookie, alice, aliceId, petId }
}

type World = Awaited<ReturnType<typeof world>>

async function openCharacter(w: World, description = '一只橘色的小狐狸，尾巴蓬松，小鼻子'): Promise<string> {
  const response = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'character', payWith: 'credits', request: { name: '小狐狸', description } })
  expect(response.statusCode, response.body).toBe(201)
  return (response.json().order as Record<string, unknown>).id as string
}

async function drive(w: World, done: () => boolean | Promise<boolean>): Promise<void> {
  await until(async () => {
    if (await done()) return true
    await w.built.genScheduler.tick()
    return false
  }, 20_000)
}

async function draftOf(w: World, orderId: string) {
  const order = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.alice)).json().order as {
    drafts?: { id: string; files: { name: string }[]; check: { ok: boolean; issues: string[]; warnings?: string[]; reports?: { code: string; level: string; raw: string }[]; upstream?: string } }[]
  }
  return order.drafts?.[0]
}

describe('audit allowances reach the video', () => {
  it('passes the design tail and nose flags into the clip audit', async () => {
    const agent = fakeAgent()
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    expect(agent.judgeCalls[0]).toMatchObject({ hasTail: true, hasNose: true })
  })

  it('keeps a tail note soft in the clip audit when the design has a tail', async () => {
    const agent = fakeAgent({ judgeIssues: [['尾巴翘得太高'], ['尾巴翘得太高']] })
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.check.ok).toBe(true)
    expect(draft.check.warnings?.some((warn) => warn.includes('尾巴和定妆图不一致'))).toBe(true)
  })
})

describe('portrait audit agrees with its classifier', () => {
  it('does not block a portrait tail the audit already allowed', async () => {
    const agent = fakeAgent({ imageIssues: [['尾巴少了一截'], ['尾巴少了一截']] })
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    expect(agent.images[0]).toBeTruthy()
    const draft = (await draftOf(w, id))!
    expect(draft.check.ok).toBe(true)
    expect(draft.check.warnings?.some((warn) => warn.includes('尾巴和定妆图不一致'))).toBe(true)
  })
})

describe('audit image types', () => {
  it('labels the 1024 webp portrait audit and the png turnaround reference correctly', async () => {
    const agent = fakeAgent()
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    expect(agent.imageMimes[0]).toBe('image/webp')
    expect(agent.turnaroundMimes[0]).toEqual({ portrait: 'image/png', image: 'image/webp' })
  })
})

describe('red shares are a delta against the portrait', () => {
  it('reads around zero when portrait and clip are both red', async () => {
    const agent = fakeAgent()
    const w = await world({ agent, clipRed: true })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    expect(agent.judgeCalls[0]!.shares.length).toBeGreaterThan(0)
    for (const share of agent.judgeCalls[0]!.shares) expect(share).toBeLessThan(1)
  })
})

describe('structured audit verdicts', () => {
  it('keeps warn findings from a passing audit in the draft log', async () => {
    const agent = fakeAgent()
    agent.judgeFindings.push([{ code: 'background', severity: 'warn', detail: '右上角有几个小绿点' }], [{ code: 'background', severity: 'warn', detail: '右上角有几个小绿点' }])
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.check.ok).toBe(true)
    expect(draft.check.warnings).toEqual(['第 1 段：背景有杂点'])
    expect(draft.check.reports?.find((report) => report.raw === '右上角有几个小绿点')).toMatchObject({ code: 'background', level: 'warn' })
    const steps = w.built.db.raw.prepare("SELECT output FROM mint_order_steps WHERE step = 'output_check'").all() as { output: string }[]
    expect(steps[0]!.output).toContain('右上角有几个小绿点')
  })

  it('blocks an unknown code as other and trusts an explicit warn severity', async () => {
    const agent = fakeAgent()
    agent.judgeFindings.push([{ code: 'nonsense', severity: 'block', detail: '某处怪怪的' }], [{ code: 'nonsense', severity: 'block', detail: '某处怪怪的' }])
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.check.ok).toBe(false)
    expect(draft.check.reports?.find((report) => report.raw === '某处怪怪的')?.code).toBe('other')
  })
})

describe('vision probe failures', () => {
  it('marks the draft as upstream instead of passing it unaudited', async () => {
    const agent = fakeAgent()
    agent.visionAvailable = async () => 'unavailable'
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.check.upstream).toBeTruthy()
    expect(draft.check.issues.join('')).toContain('审核')
  })
})

describe('the tick stays light', () => {
  it('returns while a slow image request is still running', async () => {
    const w = await world()
    const gate = Promise.withResolvers<void>()
    w.image.gate = gate.promise
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    const started = Date.now()
    await w.built.genScheduler.tick()
    expect(Date.now() - started).toBeLessThan(1_500)
    await until(() => w.image.active > 0)
    gate.resolve()
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
  })

  it('collects a clip that finished before the timeout check', async () => {
    const w = await world({ holdPolls: 0 })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, () => (w.built.db.raw.prepare("SELECT state FROM gen_jobs WHERE kind = 'video'").get() as { state: string } | undefined)?.state === 'running')
    w.built.db.raw.prepare("UPDATE gen_jobs SET started_at = ? WHERE kind = 'video'").run(Date.now() - 10_000_000)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const job = w.built.db.raw.prepare("SELECT state, error FROM gen_jobs WHERE kind = 'video'").get() as { state: string; error: string | null }
    expect(job.state).toBe('done')
  })
})

describe('planning no longer calls the model', () => {
  it('leaves the agent generate call unused', async () => {
    const agent = fakeAgent()
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    expect(agent.generates).toBe(0)
  })
})
