import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { Defaults } from '../src/gen/defaults.js'
import { checkCollated } from '../src/mint/agent/model.js'
import { findingOf } from '../src/mint/audit-levels.js'
import { characterPrompt } from '../src/gen/image-prompt.js'
import { LOOP_TAIL, ONCE_TAIL } from '../src/gen/prompt.js'
import { admin, balance, call, cleanup, driveUntil, errorCode, fakeAgent, FakeBackend, FakeImage, grant, harness, makeAudioClip, makeClip, mintItem, until, user, userIdOf } from './mint-helpers.js'

vi.setConfig({ testTimeout: 90_000 })

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)

afterEach(cleanup)

async function world(options: { images?: number; backends?: number; device?: string; now?: () => number; agent?: ReturnType<typeof fakeAgent>; audio?: boolean; characters?: string[] } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-image-'))
  const clip = options.audio === true ? await makeAudioClip(root) : await makeClip(root)
  const characters = options.characters ?? ['cat']
  for (const id of characters) {
    const dir = path.join(root, 'defaults', id)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'portrait.png'), PNG)
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ id, name: id, animal: id === 'puppy' ? 'dog' : 'cat', portrait: 'portrait.png', clips: {}, source: 'test' }))
  }
  await writeFile(path.join(root, 'defaults', 'index.json'), JSON.stringify({ characters: characters.map((id, order) => ({ id, name: id, order })) }))
  const device = options.device ?? 'device'
  const backends = Array.from({ length: options.backends ?? 1 }, (_, index) => new FakeBackend(`b${index}`, clip, 1, device))
  const images = Array.from({ length: options.images ?? 1 }, (_, index) => new FakeImage(`img${index}`, device))
  const agent = options.agent ?? fakeAgent()
  const built = await harness({ agent, backends, images, defaultsDir: path.join(root, 'defaults'), ...(options.now ? { now: options.now } : {}) })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const aliceId = await userIdOf(built, 'alice')
  await grant(built, adminCookie, aliceId, 500)
  await call(built, 'GET', '/api/mint/starter', alice)
  const petId = ((await call(built, 'POST', '/api/mint/starter/cat', alice)).json().pet as Record<string, unknown>).id as string
  return { built, backends, images, agent, adminCookie, alice, aliceId, petId }
}

type World = Awaited<ReturnType<typeof world>>

function progress(w: World): Record<string, unknown> {
  const grouped = (sql: string): unknown => w.built.db.raw.prepare(sql).all()
  return {
    jobs: grouped('SELECT state, COUNT(*) AS n FROM gen_jobs GROUP BY state ORDER BY state'),
    attempts: grouped('SELECT state, COUNT(*) AS n FROM mint_attempts GROUP BY state ORDER BY state'),
    orders: grouped('SELECT status, COUNT(*) AS n FROM mint_orders GROUP BY status ORDER BY status'),
    drafts: grouped('SELECT LENGTH(check_result) AS checked, COUNT(*) AS n FROM mint_drafts GROUP BY checked ORDER BY checked'),
  }
}

async function drive(w: World, done: () => boolean | Promise<boolean>): Promise<void> {
  await driveUntil(w.built.genScheduler, done, () => progress(w))
}

/** Stream kinds in a file, as ffprobe reads them. */
function streamsOf(file: string): string[] {
  const { streams } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', file]).toString()) as { streams?: { codec_type?: string }[] }
  return (streams ?? []).map((stream) => stream.codec_type ?? '')
}

/** Stored path of one gen file. */
function pathOf(w: World, id: string): string {
  return (w.built.db.raw.prepare('SELECT path FROM gen_files WHERE id = ?').get(id) as { path: string }).path
}

/** Watermarked preview stored for a delivered clean file. */
function previewOf(w: World, fileId: string): string {
  return (w.built.db.raw.prepare('SELECT preview_file_id AS id FROM gen_jobs WHERE file_id = ?').get(fileId) as { id: string }).id
}

async function openCharacter(w: World, description = '一只橘色的小狐狸，耳朵尖是白的') {
  const response = await call(w.built, 'POST', '/api/mint/orders', w.alice, {
    kind: 'character',
    payWith: 'credits',
    request: { name: '小狐狸', description },
  })
  expect(response.statusCode, response.body).toBe(201)
  return (response.json().order as Record<string, unknown>).id as string
}

interface DraftFile {
  name: string
  kind?: string
  fileId?: string
  detailFileId?: string
  smallFileId?: string
  previewSmallFileId?: string
}

interface Draft {
  id: string
  files: DraftFile[]
  check: { ok: boolean; issues?: string[]; warnings?: string[]; reports?: { raw: string }[]; upstream?: string; release?: string } | null
  similarTo?: string[]
}

async function draftOf(w: World, orderId: string): Promise<Draft | undefined> {
  const detail = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.alice)).json().order as { drafts?: Draft[] }
  return detail.drafts?.[0]
}

async function settledDraft(w: World, orderId: string): Promise<Draft> {
  await drive(w, async () => (await draftOf(w, orderId))?.check != null && await w.built.genScheduler.drain(0))
  return (await draftOf(w, orderId))!
}


describe('a user-designed dinosaur', () => {
  it('keeps its body, mouth and tail through portrait and turnaround audits', async () => {
    const findings = ['长出了嘴', '多出了身体或爪子', '尾巴和定妆图不一致']
    const w = await world({ images: 2, agent: fakeAgent({ animal: 'a little green dinosaur with a round tail', imageIssues: [findings, findings] }) })
    const order = await openCharacter(w, '一只绿色的小恐龙，有身体、短尾巴，张开嘴笑')
    await call(w.built, 'POST', `/api/mint/orders/${order}/drafts`, w.alice)
    const draft = await settledDraft(w, order)
    expect(draft.check?.ok, JSON.stringify(draft.check)).toBe(true)
    expect(draft.check?.warnings?.join(' ')).toContain('嘴部和定妆图有差异')
    expect(draft.check?.warnings?.join(' ')).toContain('身体或爪子和定妆图有差异')
    const signature = await call(w.built, 'POST', `/api/mint/orders/${order}/signature`, w.alice, { signature: { name: '摇尾巴', durationSec: 3, motion: 'The character wags its tail once.' } })
    expect(signature.statusCode, signature.body).toBe(200)
    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${order}/confirm`, w.alice, { draftId: draft.id, name: '小恐龙' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    await drive(w, async () => w.backends[0]!.submitted.some((one) => one.prompt?.includes('wags its tail')))
    expect(w.backends[0]!.submitted.some((one) => one.prompt?.includes('same body shape, limbs, tail and face'))).toBe(true)
  })

  it('still blocks a moderated design', async () => {
    const w = await world()
    w.agent.moderate = async () => ({ ok: false, issues: ['里面有真人明星'] })
    const response = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'character', payWith: 'credits', request: { name: '小恐龙', description: '一只恐龙' } })
    expect(response.statusCode).toBe(400)
    expect(response.body).toContain('真人明星')
  })
})

describe('appearance prompt', () => {
  it('rejects appearance slots that grew a face or a body part', () => {
    const design = {
      kind: 'character' as const,
      name: '小狐狸',
      description: '一只橘色的小狐狸',
      actions: [],
      appearance: { animal: 'a little fox with big ears and a bushy tail', colors: ['orange fur with no mouth'], accessories: [] },
      signature: { name: '歪头', durationSec: 3, motion: 'The character tilts its head to one side.' },
      needsImage: true,
      imageReason: '新角色',
      summary: '新角色',
    }
    expect(() => checkCollated(design, 'character')).toThrow('外观里不要写 no')
    expect(characterPrompt({ animal: 'a little fox with big ears and a bushy tail', colors: ['soft orange fur'], accessories: ['green scarf'] })).not.toMatch(/\b(no|not|never|without)\b/i)
    expect(() => checkCollated({ ...design, appearance: { animal: 'fox', colors: ['orange fur'], accessories: [] }, signature: { name: '歪头', durationSec: 3, motion: 'The character tilts its head while facing the camera straight on.' } }, 'character')).toThrow('camera')
  })

  it('tells the portrait audit when the brief asks for a nose', async () => {
    const agent = fakeAgent()
    const noses: (boolean | undefined)[] = []
    const judge = agent.judgeImage.bind(agent)
    agent.judgeImage = async (input) => {
      noses.push(input.nose)
      return judge(input)
    }
    const w = await world({ agent })
    const response = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'character', payWith: 'credits', request: { name: '小猪', description: '一只粉色的小猪，有圆鼻子' } })
    expect(response.statusCode, response.body).toBe(201)
    const id = (response.json().order as Record<string, unknown>).id as string
    expect((await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)).statusCode).toBe(202)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    expect(noses[0]).toBe(true)
    expect(agent.turnaroundNoses[0]).toBe(true)
  })

  it('writes the portrait as a plush toy, not a live animal, and asks the turnaround to keep a flat face', async () => {
    const w = await world()
    const id = await openCharacter(w, '一只抱着松果的小松鼠，尾巴蓬松')
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, () => w.images[0]!.edits.length > 0)
    const portrait = w.images[0]!.edits[0]!.prompt
    expect(portrait).toContain('soft plush stuffed toy')
    expect(portrait).toContain('eyes built exactly like Picture 2')
    expect(portrait).toContain('Picture 2 is a close-up of the reference face')
    expect(w.images[0]!.edits[0]!.references).toBe(2)
    expect(portrait).not.toMatch(/\b(no|not|never|without)\b/i)

    await drive(w, async () => w.images[0]!.edits.some((edit) => edit.prompt.includes('turnaround sheet')) && (await draftOf(w, id)) !== undefined)
    const turnaround = w.images[0]!.edits.find((edit) => edit.prompt.includes('turnaround sheet'))!
    expect(turnaround.prompt).toContain('a three-quarter view turned to its right')
    expect(turnaround.prompt).toContain('the two black felt blocks with a stepped top edge')
    expect(turnaround.references).toBe(1)
  })
})

describe('audit levels in the turnaround', () => {
  it('lets a tail design through when the sheets miss the tail', async () => {
    const w = await world()
    w.agent.turnaroundIssues.push(['四个角度都未画出尾巴'])
    const id = await openCharacter(w, '一只带短尾巴的橘色小狐狸')
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(true)
    expect(draft.check?.warnings?.some((one) => one.includes('尾巴'))).toBe(true)
    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
  })

  it('accepts an extra tail on a tailless design', async () => {
    const w = await world()
    w.agent.turnaroundIssues.push(...Array.from({ length: 4 }, () => ['多出了一条尾巴']))
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => {
      const order = (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as { drafts?: unknown[]; status?: string }
      return order.status === 'review' && (order.drafts?.length ?? 0) > 0
    })
    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(true)
    expect(draft.check?.warnings?.some((one) => one.includes('尾巴'))).toBe(true)
    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    expect((await call(w.built, 'GET', `/api/mint/media/${draft.files[0]!.fileId}`, w.alice)).statusCode).toBe(200)
  })
})

describe('background quality retries', () => {
  it('re-draws a blocked portrait twice without using another draft', async () => {
    const agent = fakeAgent({ imageIssues: [['眼睛不是台阶眼'], ['眼睛不是台阶眼']] })
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)

    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(true)
    const job = w.built.db.raw.prepare("SELECT check_fails, state FROM gen_jobs WHERE order_id = ? AND kind = 'image' AND action_index = 0").get(id) as { check_fails: number; state: string }
    expect(job).toEqual({ check_fails: 2, state: 'done' })
    const order = (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as { attempts: number; jobs: { redrawTries: number }[] }
    expect(order.attempts).toBe(1)
    expect(Math.max(...order.jobs.map((one) => one.redrawTries))).toBe(2)
    // Portrait: first, two re-draws; turnaround: one.
    expect(w.images[0]!.edits).toHaveLength(4)
  })

  it('waits for the owner after three portrait re-draws also block', async () => {
    const agent = fakeAgent({ imageIssues: Array.from({ length: 4 }, () => ['眼睛不是台阶眼']) })
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)

    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(false)
    expect(draft.check?.release).toBe('portrait')
    expect(draft.files.map((file) => file.name)).toEqual(['portrait.png'])
    const attempt = w.built.db.raw.prepare('SELECT state, error_category, error FROM mint_attempts WHERE order_id = ?').get(id) as { state: string; error_category: string; error: string }
    expect(attempt.state).toBe('done')
    expect(attempt.error_category).toBeNull()
    expect(w.images[0]!.edits).toHaveLength(4)
    expect((w.built.db.raw.prepare('SELECT attempts FROM mint_orders WHERE id = ?').get(id) as { attempts: number }).attempts).toBe(1)
  })

  it('re-draws only the blocked clip, not its siblings', async () => {
    const agent = fakeAgent({ judgeIssues: [['眼睛不是台阶眼'], [], [], []] })
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)

    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(true)
    // The clip was re-drawn once; the two images were not touched again.
    expect(w.backends[0]!.submitted).toHaveLength(2)
    expect(w.backends[0]!.submitted[0]!.seed).not.toBe(w.backends[0]!.submitted[1]!.seed)
    expect(w.images[0]!.edits).toHaveLength(2)
    const tries = w.built.db.raw.prepare("SELECT frame_tries, quality_tries FROM gen_jobs WHERE order_id = ? AND kind = 'video'").all(id) as { frame_tries: number; quality_tries: number }[]
    expect(tries).toEqual([{ frame_tries: 0, quality_tries: 1 }])
    expect((w.built.db.raw.prepare('SELECT attempts FROM mint_orders WHERE id = ?').get(id) as { attempts: number }).attempts).toBe(1)
  })

  it('stops re-drawing once the whole version hit the cap and says so', async () => {
    const agent = fakeAgent({ judgeIssues: [['眼睛不是台阶眼'], []] })
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, () => {
      const images = w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_jobs WHERE order_id = ? AND kind = 'image' AND state = 'done'").get(id) as { n: number }
      const videos = w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_jobs WHERE order_id = ? AND kind = 'video'").get(id) as { n: number }
      return images.n === 2 && videos.n === 1
    })
    // Budget of four already spent when the clip is audited (one image retry
    // each, one gate re-draw, one earlier audit re-draw).
    w.built.db.raw.prepare("UPDATE gen_jobs SET check_fails = 1 WHERE order_id = ? AND kind = 'image'").run(id)
    w.built.db.raw.prepare("UPDATE gen_jobs SET frame_tries = 1, quality_tries = 1 WHERE order_id = ? AND kind = 'video'").run(id)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)

    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(false)
    expect(draft.check?.issues?.some((issue) => issue.includes('上限'))).toBe(true)
    const job = w.built.db.raw.prepare("SELECT quality_tries FROM gen_jobs WHERE order_id = ? AND kind = 'video'").get(id) as { quality_tries: number }
    expect(job.quality_tries).toBe(1)
    expect(w.backends[0]!.submitted).toHaveLength(1)
  })

  it('keys audit verdicts by job and only re-judges a changed file', async () => {
    const agent = fakeAgent()
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    const video = draft.files.find((file) => file.name.endsWith('.mp4'))!
    const attemptId = crypto.randomUUID()
    const jobId = crypto.randomUUID()
    w.built.db.raw
      .prepare("INSERT INTO mint_attempts (id, order_id, user_id, ordinal, plan, planned, state, created_at) VALUES (?, ?, ?, 9, ?, 1, 'running', ?)")
      .run(attemptId, id, w.aliceId, JSON.stringify({ portraitFile: 'p', actions: [{ name: '眨眼', motion: 'The character blinks.', tail: 'once', durationSec: 3, petId: '' }] }), Date.now())
    const block = { code: 'eyes', level: 'block', text: '第 1 段：眼睛不是台阶眼', raw: '眼睛不是台阶眼' }
    w.built.db.raw
      .prepare("INSERT INTO gen_jobs (id, attempt_id, order_id, pet_id, action_index, run, action_name, motion, duration_sec, prompt, seed, portrait_file, kind, state, file_id, audit_result, created_at) VALUES (?, ?, ?, '', 0, 1, '眨眼', 'The character blinks.', 3, 'p', '1', 'p', 'video', 'done', ?, ?, ?)")
      .run(jobId, attemptId, id, video.fileId!, JSON.stringify({ fileId: video.fileId, reports: [block] }), Date.now())
    const files = [{ name: '1.mp4', sha256: 'x', bytes: 1, fileId: video.fileId!, kind: 'video' as const }]
    const before = agent.judges
    const first = await w.built.mint.pipeline!.checkOutput(files, { userId: w.aliceId }, attemptId)
    expect(first.ok).toBe(false)
    expect(first.blocked?.[0]?.jobId).toBe(jobId)
    expect(agent.judges).toBe(before)
    // Same file: the cached verdict is reused.
    await w.built.mint.pipeline!.checkOutput(files, { userId: w.aliceId }, attemptId)
    expect(agent.judges).toBe(before)
    // A re-drawn file no longer matches the cached verdict: judged again.
    w.built.db.raw.prepare("UPDATE gen_jobs SET audit_result = ? WHERE id = ?").run(JSON.stringify({ fileId: 'stale', reports: [] }), jobId)
    await w.built.mint.pipeline!.checkOutput(files, { userId: w.aliceId }, attemptId)
    expect(agent.judges).toBe(before + 1)
  })

  it('still re-draws for an audit block after the frame gate re-drew', async () => {
    const agent = fakeAgent({ judgeIssues: [['眼睛不是台阶眼'], [], []] })
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, () => (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM gen_jobs WHERE order_id = ?').get(id) as { n: number }).n > 0)
    // The gate already re-rolled this segment once.
    w.built.db.raw.prepare('UPDATE gen_jobs SET frame_tries = 1 WHERE order_id = ?').run(id)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)

    expect(w.backends[0]!.submitted).toHaveLength(2)
    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(true)
    const job = w.built.db.raw.prepare("SELECT frame_tries, quality_tries FROM gen_jobs WHERE order_id = ? AND kind = 'video'").get(id) as { frame_tries: number; quality_tries: number }
    expect(job).toEqual({ frame_tries: 1, quality_tries: 1 })
  })
})

describe('image jobs', () => {
  it('mints a character from the cat reference through portrait audit and an idle clip', async () => {
    const w = await world()
    const id = await openCharacter(w)
    expect(await balance(w.built, w.aliceId)).toBe(480)
    const started = await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    expect(started.statusCode, started.body).toBe(202)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(true)
    expect(draft.files.map((file) => file.name)).toEqual(['portrait.png', 'turnaround.png', '3.mp4'])
    expect(draft.files[0]!.kind).toBe('image')
    expect(w.images[0]!.edits).toHaveLength(2)
    expect(w.images[0]!.edits[0]!.prompt).toContain('stuffed toy in the animal')
    expect(w.images[0]!.edits[0]!.prompt).toContain('fox, grey fur')
    expect(w.backends[0]!.submitted[0]!.prompt).toContain('three slow soft rocks')
    expect(w.backends[0]!.submitted[0]!.prompt.endsWith(LOOP_TAIL)).toBe(true)
    expect(w.backends[0]!.submitted[0]!.durationSec).toBe(3)
    expect(w.images[0]!.edits[0]!.references).toBe(2)

    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    const item = confirmed.json().item as { id: string; clips: { name: string; label?: string; pending?: boolean; kind?: string }[]; portrait: string; manifest: { taxDurations: number[] } }
    expect(item.portrait).toContain('/api/mint/media/')
    expect(item.manifest.taxDurations).toEqual([3, 3, 3])
    expect(item.clips.find((clip) => clip.name === 'idle.mp4')?.pending).not.toBe(true)
    expect(item.clips.find((clip) => clip.name === 'working.mp4')?.pending).toBe(true)
    expect(item.clips.find((clip) => clip.name === 'signature.mp4')?.label).toBe('歪头')

    const jobs = w.built.db.raw.prepare("SELECT action_name, kind, duration_sec FROM gen_jobs WHERE order_id IS NULL ORDER BY action_index").all() as unknown as { action_name: string; kind: string; duration_sec: number }[]
    expect(jobs.map((job) => [job.action_name, job.duration_sec])).toEqual([['干活', 3], ['歪头', 3]])
    await drive(w, async () => {
      const view = (await call(w.built, 'GET', `/api/mint/items/${item.id}`, w.alice)).json().item as { clips: { pending?: boolean }[] }
      return view.clips.every((clip) => clip.pending !== true)
    })
    const after = (await call(w.built, 'GET', `/api/mint/items/${item.id}`, w.alice)).json().item as { clips: { name: string; pending?: boolean }[] }
    expect(after.clips.find((clip) => clip.name === 'working.mp4')?.pending).not.toBe(true)
    expect(after.clips.find((clip) => clip.name === 'signature.mp4')?.pending).not.toBe(true)
    expect(w.backends[0]!.submitted.map((job) => job.durationSec)).toEqual([3, 3, 3])
    const prompts = w.backends[0]!.submitted.map((job) => job.prompt)
    expect(prompts[0]!.endsWith(LOOP_TAIL) && prompts[1]!.endsWith(LOOP_TAIL)).toBe(true)
    expect(prompts[2]).toContain(ONCE_TAIL)
    expect(prompts.every((prompt) => prompt.includes('Silent.') && !prompt.includes('Audio:'))).toBe(true)
    expect(prompts[0]!.split(LOOP_TAIL)).toHaveLength(2)
    expect(prompts[2]!.split(ONCE_TAIL)).toHaveLength(2)
  })

  it('lets the user reword the signature before generating, and moderates it again', async () => {
    const w = await world()
    const id = await openCharacter(w)
    const ok = await call(w.built, 'POST', `/api/mint/orders/${id}/signature`, w.alice, { signature: { name: '竖耳朵', durationSec: 8, motion: `The character flicks both ears up. ${ONCE_TAIL}` } })
    expect(ok.statusCode, ok.body).toBe(200)
    const order = ok.json().order as { request: { signature: { name: string; motion: string } }; summary: string }
    expect(order.request.signature.name).toBe('竖耳朵')
    expect(order.request.signature.motion).toBe('The character flicks both ears up.')
    expect(order.summary).toContain('专属动作：竖耳朵（8 秒）')
    expect(order.summary).not.toContain('歪头')
    const tooLong = await call(w.built, 'POST', `/api/mint/orders/${id}/signature`, w.alice, { signature: { name: '竖耳朵', durationSec: 9, motion: 'The character flicks.' } })
    expect(tooLong.statusCode).toBe(400)
    expect(errorCode(tooLong)).toBe('invalid_input')
    const tooShort = await call(w.built, 'POST', `/api/mint/orders/${id}/signature`, w.alice, { signature: { name: '竖耳朵', durationSec: 2, motion: 'The character flicks.' } })
    expect(tooShort.statusCode).toBe(400)
    expect(errorCode(tooShort)).toBe('invalid_input')
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    const late = await call(w.built, 'POST', `/api/mint/orders/${id}/signature`, w.alice, { signature: { name: '竖耳朵', durationSec: 8, motion: 'The character flicks both ears up.' } })
    expect(late.statusCode).toBe(409)
  })

  it('accepts a motion that mentions a tail', async () => {
    const agent = fakeAgent()
    const collate = agent.collate
    agent.collate = async (input) => {
      const out = await collate(input)
      out.actions[0]!.motion = `${out.actions[0]!.motion.replace(/\.$/, '')} and grows a tail.`
      return out
    }
    const w = await world({ agent })
    const response = await call(w.built, 'POST', '/api/mint/orders', w.alice, {
      kind: 'transform',
      basePetId: w.petId,
      request: { name: '眨眼', description: '眨一下', actions: [{ name: '眨眼', durationSec: 3 }] },
    })
    expect(response.statusCode, response.body).toBe(201)
  })

  it('retries the portrait once when its audit fails, then keeps the draft', async () => {
    const w = await world({ agent: fakeAgent({ imageIssues: [['眼睛不是台阶眼'], []] }) })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    expect(w.images[0]!.edits).toHaveLength(3)
    expect((await draftOf(w, id))!.check?.ok).toBe(true)
    const steps = (await call(w.built, 'GET', `/api/mint/admin/orders/${id}/steps`, w.adminCookie)).json().steps as { step: string; output: { ok: boolean; fileId: string } | string }[]
    const image = steps.filter((step) => step.step === 'image').map((step) => (typeof step.output === 'string' ? (JSON.parse(step.output) as { ok: boolean; fileId: string }) : step.output))
    expect(image.map((step) => step.ok)).toEqual([false, true, true])
    expect(image[0]!.fileId).toBeTruthy()
  })

  it('treats a fur tuft outside the outline as extra body and re-draws that clip', async () => {
    const w = await world({ agent: fakeAgent({ judgeIssues: [['第 3 格轮廓外冒出毛团'], []] }) })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    expect((await draftOf(w, id))!.check?.ok).toBe(true)
    // Only the clip is re-drawn; the images stay.
    expect(w.images[0]!.edits).toHaveLength(2)
  })

  it('re-draws a clip whose frames fail the eyes rule', async () => {
    const w = await world({ agent: fakeAgent({ judgeIssues: [['第 5 帧眼睛不是台阶眼'], []] }) })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    expect((await draftOf(w, id))!.check?.ok).toBe(true)
    expect(w.images[0]!.edits).toHaveLength(2)
    const steps = (await call(w.built, 'GET', `/api/mint/admin/orders/${id}/steps`, w.adminCookie)).json().steps as { step: string; output: string }[]
    expect(steps.filter((step) => step.step === 'output_check')).toHaveLength(2)
  })

  it('keeps re-drawing the portrait until one passes', async () => {
    const w = await world({ agent: fakeAgent({ imageIssues: [['眼睛不是台阶眼'], ['还是圆眼'], ['眼睛仍然不对'], []] }) })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(true)
    // Four portraits (three re-draws) and one turnaround.
    expect(w.images[0]!.edits).toHaveLength(5)
    const order = (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as { generation: { state: string } }
    expect(order.generation.state).toBe('done')
  })

  it('redraws the portrait for an appearance transform and animates from it', async () => {
    const w = await world({ agent: fakeAgent({ needsImage: true }) })
    const opened = await call(w.built, 'POST', '/api/mint/orders', w.alice, {
      kind: 'transform',
      basePetId: w.petId,
      request: { name: '黄帽', description: '戴一顶黄色毛线帽，歪头', actions: [{ name: '歪头', durationSec: 3 }] },
    })
    expect(opened.statusCode, opened.body).toBe(201)
    const order = opened.json().order as { id: string }
    const beforePet = ((await call(w.built, 'GET', '/api/mint/pets', w.alice)).json().pets as { id: string; portrait: string }[]).find((one) => one.id === w.petId)!
    await call(w.built, 'POST', `/api/mint/orders/${order.id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, order.id)) !== undefined)
    const draft = (await draftOf(w, order.id))!
    expect(w.images[0]!.edits[0]!.prompt).toContain('Edit this image')
    expect(draft.files.map((file) => file.name)).toEqual(['portrait.png', '2.mp4'])
    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${order.id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    const view = ((await call(w.built, 'GET', '/api/mint/pets', w.alice)).json().pets as { id: string; portrait: string; unlocked: { clips: { kind?: string }[] }[] }[]).find((one) => one.id === w.petId)!
    expect(view.portrait).toBe(beforePet.portrait)
    expect(view.unlocked).toHaveLength(1)
    expect(view.unlocked[0]!.clips[0]!.kind).toBe('video')
  })

  it('answers image_backend_not_connected before holding points when no image backend is set', async () => {
    const w = await world({ images: 0 })
    const before = await balance(w.built, w.aliceId)
    const response = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'character', request: { name: '狐狸', description: '狐狸' } })
    expect(response.statusCode).toBe(503)
    expect(errorCode(response)).toBe('image_backend_not_connected')
    expect(await balance(w.built, w.aliceId)).toBe(before)

    const pure = await call(w.built, 'POST', '/api/mint/orders', w.alice, {
      kind: 'transform',
      basePetId: w.petId,
      request: { name: '眨眼', description: '眨一下眼', actions: [{ name: '眨眼', durationSec: 3 }] },
    })
    expect(pure.statusCode, pure.body).toBe(201)
  })

  it('puts a busy 503 back in the queue without counting a failure', async () => {
    let now = 1_800_000_000_000
    const w = await world({ now: () => now })
    w.images[0]!.busy = 1
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await until(async () => {
      await w.built.genScheduler.tick()
      const job = w.built.db.raw.prepare("SELECT attempts, retry_at FROM gen_jobs WHERE kind = 'image'").get() as { attempts: number; retry_at: number | null } | undefined
      return job?.retry_at !== null && job?.retry_at !== undefined
    })
    const job = w.built.db.raw.prepare("SELECT attempts, retry_at FROM gen_jobs WHERE kind = 'image'").get() as { attempts: number; retry_at: number | null }
    expect(job.attempts).toBe(0)
    expect(job.retry_at).toBe(now + 1_000)
    now += 1_000
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    expect((await draftOf(w, id))!.check?.ok).toBe(true)
  })

  it('keeps a job queued while the image backend is healthy but busy', async () => {
    let now = 1_800_000_000_000
    const w = await world({ now: () => now })
    w.images[0]!.busy = 999
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    const job = () => w.built.db.raw.prepare("SELECT state, error, retry_at FROM gen_jobs WHERE kind = 'image'").get() as { state: string; error: string | null; retry_at: number | null }
    const settledBusy = (): boolean => job().state === 'queued' && (job().error ?? '').includes('busy') && (job().retry_at ?? 0) >= now
    const settle = async (): Promise<void> => {
      await until(async () => {
        if (settledBusy()) return true
        await w.built.genScheduler.tick()
        await w.built.genScheduler.drain(5_000)
        return settledBusy()
      }, 15_000).catch(() => {
        throw new Error(`busy 重排没落定：now=${now} job=${JSON.stringify(job())}`)
      })
    }
    await w.built.genScheduler.tick()
    await settle()
    const started = now
    // Four busy rounds: 244s of virtual time, past the 120s offline limit.
    for (let step = 0; step < 4; step += 1) {
      now += 61_000
      await settle()
    }
    expect(now - started).toBeGreaterThan(120_000)
    expect(job().state).toBe('queued')
    expect(job().error ?? '').toContain('busy')
    w.images[0]!.busy = 0
    now += 2_000
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    expect((await draftOf(w, id))!.check?.ok).toBe(true)
  })

  it('starts turnaround and idle from the portrait, without chaining the idle to the sheet', async () => {
    const w = await world()
    const id = await openCharacter(w)
    expect((await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)).statusCode).toBe(202)
    const jobs = w.built.db.raw.prepare('SELECT action_index, kind, depends_on FROM gen_jobs WHERE attempt_id = (SELECT id FROM mint_attempts WHERE order_id = ?) ORDER BY action_index').all(id) as unknown as { action_index: number; kind: string; depends_on: string | null }[]
    expect(jobs.map((job) => [job.action_index, job.kind])).toEqual([[0, 'image'], [1, 'image'], [2, 'video']])
    const portrait = (w.built.db.raw.prepare("SELECT id FROM gen_jobs WHERE action_index = 0 AND attempt_id = (SELECT id FROM mint_attempts WHERE order_id = ?)").get(id) as { id: string }).id
    expect(jobs[1]!.depends_on).toBe(portrait)
    expect(jobs[2]!.depends_on).toBe(portrait)
  })

  it('does not fail the idle clip for the time it waited behind its portrait', async () => {
    let now = 1_800_000_000_000
    const w = await world({ now: () => now })
    const gate = Promise.withResolvers<void>()
    w.images[0]!.gate = gate.promise
    const id = await openCharacter(w)
    w.backends[0]!.failSubmit = 9
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    const ticking = w.built.genScheduler.tick()
    await until(() => (w.built.db.raw.prepare("SELECT 1 FROM gen_jobs WHERE kind = 'image' AND state = 'dispatched'").get() as unknown) !== undefined)
    now += 130_000
    gate.resolve()
    await ticking
    await drive(w, () => w.built.db.raw.prepare("SELECT state FROM gen_jobs WHERE kind = 'image'").get() !== undefined && (w.built.db.raw.prepare("SELECT state FROM gen_jobs WHERE kind = 'image'").get() as { state: string }).state === 'done')
    const idle = () => w.built.db.raw.prepare("SELECT state, error FROM gen_jobs WHERE kind = 'video'").get() as { state: string; error: string | null }
    expect(idle().state).toBe('queued')
    w.built.db.raw.prepare("UPDATE gen_jobs SET state = 'done', finished_at = ? WHERE action_index = 1").run(now)
    w.backends[0]!.online = false
    w.built.genScheduler.pool.invalidate('b0')
    now += 121_000
    await w.built.genScheduler.tick()
    await w.built.genScheduler.drain(5_000)
    now += 121_000
    await w.built.genScheduler.tick()
    await w.built.genScheduler.drain(5_000)
    expect(idle().state).toBe('failed')
    expect(idle().error).toContain('离线')
  })

  it('moves to the other image backend on a transport failure', async () => {
    const w = await world({ images: 2 })
    w.images[0]!.failEdit = 1
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    expect(w.images[0]!.edits).toHaveLength(2)
    expect(w.images[1]!.edits).toHaveLength(1)
  })

  it('keeps image and video on one card apart, and shows the image job in the queue', async () => {
    const w = await world({ device: 'gpu' })
    const gate = Promise.withResolvers<void>()
    w.images[0]!.gate = gate.promise
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    w.backends[0]!.online = false
    const ticking = w.built.genScheduler.tick()
    await until(() => (w.built.db.raw.prepare("SELECT 1 FROM gen_jobs WHERE kind = 'image' AND state = 'dispatched'").get() as unknown) !== undefined)
    const states = w.built.db.raw.prepare('SELECT kind, state FROM gen_jobs ORDER BY action_index').all() as unknown as { kind: string; state: string }[]
    expect(states.find((job) => job.kind === 'video')!.state).toBe('queued')
    const queue = (await call(w.built, 'GET', '/api/mint/queue', w.adminCookie)).json() as unknown as { jobs: { kind: string; orderKind: string; user: string }[] }
    expect(queue.jobs[0]!.kind).toBe('image')
    expect(queue.jobs[0]!.orderKind).toBe('character')
    expect(queue.jobs[0]!.user).toBe('alice')
    gate.resolve()
    await ticking
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    expect((await draftOf(w, id))!.check?.ok).toBe(true)
  })
})

describe('vision frames', () => {
  it('samples six frames across the whole clip, not only its ends', async () => {
    const w = await world()
    const clip = path.join(os.tmpdir(), `frames-${Date.now()}.mp4`)
    await new Promise<void>((resolve, reject) => {
      execFile('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=24', '-t', '4', '-pix_fmt', 'yuv420p', clip], (error) => (error ? reject(error) : resolve()))
    })
    const frames = await w.built.media.frames(clip, 4)
    expect(frames).toHaveLength(6)
    expect(frames[0]!.equals(frames[5]!)).toBe(false)
    const red = path.join(os.tmpdir(), `red-${Date.now()}.mp4`)
    await new Promise<void>((resolve, reject) => {
      execFile('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=1', '-pix_fmt', 'yuv420p', red], (error) => (error ? reject(error) : resolve()))
    })
    const redFrames = await w.built.media.frames(red, 1)
    expect((await w.built.media.redShares(redFrames))[0]).toBeGreaterThan(20)
    const sheet = await w.built.media.contactSheet(frames.slice(0, 2))
    expect(sheet[0]).toBe(0xff)
    expect(sheet[1]).toBe(0xd8)
  })
})

describe('default clip sync', () => {
  it('removes a state the manifest dropped instead of only adding', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-sync-'))
    const dir = path.join(root, 'defaults', 'cat')
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'portrait.png'), PNG)
    await writeFile(path.join(dir, 'idle.mp4'), await readFile(await makeClip(root)))
    const manifest = { id: 'cat', name: '灰猫', animal: 'cat', portrait: 'portrait.png', clips: { idle: 'idle.mp4' }, source: 'test' }
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest))
    const built = await harness({ defaultsDir: path.join(root, 'defaults') })
    await built.defaults.ensure()
    const cat = () => built.db.raw.prepare("SELECT clips FROM item_definitions WHERE id = 'cat'").get() as { clips: string }
    expect(Object.keys((JSON.parse(cat().clips) as { states: Record<string, unknown> }[])[0]!.states)).toEqual(['idle'])

    expect(built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_files WHERE item_id = 'cat' AND name = 'idle.jpg'").get()).toEqual({ n: 1 })
    await writeFile(path.join(dir, 'blink.mp4'), await readFile(await makeClip(root)))
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ ...manifest, clips: { idle: 'idle.mp4', blink: 'blink.mp4' } }))
    let defaults = new Defaults(built.db, built.media, { characters: path.join(root, 'defaults'), potions: path.join(root, 'potions') })
    await defaults.ensure()
    expect(Object.keys((JSON.parse(cat().clips) as { states: Record<string, unknown> }[])[0]!.states).sort()).toEqual(['blink', 'idle'])

    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ ...manifest, clips: { idle: 'idle.mp4' } }))
    defaults = new Defaults(built.db, built.media, { characters: path.join(root, 'defaults'), potions: path.join(root, 'potions') })
    await defaults.ensure()
    expect(built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_files WHERE item_id = 'cat' AND name = 'idle.jpg'").get()).toEqual({ n: 1 })
    expect(built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_files WHERE item_id = 'cat' AND name = 'blink.mp4'").get()).toEqual({ n: 0 })
  })
})

describe('output audit upstream', () => {
  it('retries an empty audit reply before judging the draft', async () => {
    const agent = fakeAgent({ judgeFails: 1 })
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(true)
    expect(agent.judges).toBe(3)
  })

  it('keeps the draft count and the extra point when the audit keeps failing', async () => {
    const agent = fakeAgent({ judgeFails: 100 })
    const w = await world({ agent })
    const id = await openCharacter(w)
    w.built.db.raw.prepare('UPDATE mint_orders SET attempts = 3 WHERE id = ?').run(id)
    const before = await balance(w.built, w.aliceId)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(false)
    expect(draft.check?.upstream).toContain('empty reply')
    expect(draft.check?.issues?.[0]).toContain('没跑完')
    const order = (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as { status: string; attempts: number }
    expect(order.status).toBe('review')
    expect(order.attempts).toBe(3)
    expect(await balance(w.built, w.aliceId)).toBe(before)
    const confirm = await call(w.built, 'POST', `/api/mint/orders/${id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirm.statusCode, confirm.body).toBe(200)
  })

  it('saves a real failed verdict without the upstream flag', async () => {
    const agent = fakeAgent({ judgeIssues: [['眼睛不对'], ['还是不对']] })
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(false)
    expect(draft.check?.upstream).toBeUndefined()
    expect(draft.check?.reports?.map((one) => one.raw).join('')).toContain('还是不对')
    expect(agent.judges).toBeGreaterThanOrEqual(3)
    const video = w.built.db.raw.prepare("SELECT quality_tries FROM gen_jobs WHERE order_id = ? AND kind = 'video'").get(id) as { quality_tries: number }
    expect(video.quality_tries).toBe(1)
    const order = (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as { attempts: number }
    expect(order.attempts).toBe(1)
  })

  it('re-audits an upstream draft only when asked', async () => {
    const agent = fakeAgent({ judgeFails: 100 })
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.check?.upstream).toBeDefined()
    agent.judgeFails = 0
    const again = await call(w.built, 'POST', `/api/mint/orders/${id}/drafts/${draft.id}/recheck`, w.alice)
    expect(again.statusCode, again.body).toBe(200)
    const done = (again.json().order as { drafts: { check: { ok: boolean; upstream?: string } }[] }).drafts[0]!
    expect(done.check.ok).toBe(true)
    expect(done.check.upstream).toBeUndefined()
    const order = (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as { attempts: number }
    expect(order.attempts).toBe(0)
    const once = await call(w.built, 'POST', `/api/mint/orders/${id}/drafts/${draft.id}/recheck`, w.alice)
    expect(once.statusCode).toBe(409)
    expect(errorCode(once)).toBe('conflict')
  })
})



function insertDesign(w: World, id: string, manifest: Record<string, unknown>): void {
  w.built.db.raw.prepare("INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, edition_size, issued, content_hash, embedding, manifest, clips, showcase_pet, price, author_price, listed, status, version, created_at) VALUES (?, 'character', ?, ?, 0, NULL, 0, ?, NULL, ?, '[]', NULL, NULL, NULL, 0, 'active', 1, ?)").run(id, w.aliceId, w.aliceId, id, JSON.stringify({ name: id, description: '', attributes: {}, actions: [], styleVersion: null, model: null, aiGenerated: true, ...manifest }), Date.now())
}

const LIZARD = {
  name: '编号蜥蜴',
  description: '合成样例：金属小蜥蜴，头顶一个齿轮。',
  appearance: { animal: 'a metal lizard with an angular head and jointed tail', colors: ['brushed silver with teal accents'], accessories: ['a small brass gear on its head'] },
}
const GHOST = {
  name: '编号幽灵',
  description: '合成样例：圆头小幽灵，歪戴黑帽子。',
  appearance: { animal: 'a round ghost with a wavy hem', colors: ['pale lilac with violet shading'], accessories: ['a green leaf sprout and a black wizard hat'] },
}
const PENGUIN = {
  name: '编号企鹅',
  description: '合成样例：冰淇淋筒形状的企鹅。',
  appearance: { animal: 'an ice-cream cone penguin body', colors: ['cream and chocolate'], accessories: ['a cherry on top'] },
}

function insertTransform(w: World, id: string, action: { name: string; motion: string; durationSec: number }, imageReason?: string): void {
  w.built.db.raw.prepare("INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, edition_size, issued, content_hash, embedding, manifest, clips, showcase_pet, price, author_price, listed, status, version, created_at) VALUES (?, 'transform', ?, ?, 0, NULL, 0, ?, NULL, ?, '[]', NULL, NULL, NULL, 0, 'active', 1, ?)").run(id, w.aliceId, w.aliceId, id, JSON.stringify({ name: id, description: '合成样例', attributes: { animal: 'fox' }, actions: [action], styleVersion: null, model: null, aiGenerated: true, ...(imageReason ? { imageReason } : {}) }), Date.now())
}

const FOX = { animal: 'a friendly orange fox with a bushy tail', colors: ['bright orange fur'], accessories: ['a straw hat on the head'] }

describe('duplicate designs', () => {
  it('does not block different species, with and without colours', async () => {
    const w = await world()
    insertDesign(w, 'case-penguin', { name: '编号企鹅', description: '合成样例', attributes: { animal: PENGUIN.appearance.animal, colors: PENGUIN.appearance.colors.join('\n'), accessories: PENGUIN.appearance.accessories.join('\n') } })
    const pipeline = w.built.mint.pipeline!
    expect(await pipeline.similarOrders!('character', LIZARD, { userId: w.aliceId })).toEqual([])
    expect(await pipeline.similarOrders!('character', GHOST, { userId: w.aliceId })).toEqual([])
  })

  it('lets the lizard order through at order time', async () => {
    const w = await world()
    insertDesign(w, 'case-penguin', { name: '编号企鹅', description: '合成样例', attributes: { animal: PENGUIN.appearance.animal, colors: PENGUIN.appearance.colors.join('\n'), accessories: PENGUIN.appearance.accessories.join('\n') } })
    const collate = w.agent.collate
    w.agent.collate = async (input) => {
      const out = await collate(input)
      out.appearance.animal = LIZARD.appearance.animal
      out.appearance.colors = LIZARD.appearance.colors
      out.appearance.accessories = LIZARD.appearance.accessories
      return out
    }
    const opened = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'character', request: { name: LIZARD.name, description: LIZARD.description } })
    expect(opened.statusCode, opened.body).toBe(201)
  })

  it('lets the same species with a different colour through', async () => {
    const w = await world()
    insertDesign(w, 'case-fox', { name: '编号狐狸', description: '合成样例', attributes: { animal: FOX.animal, colors: 'pale pink fur', accessories: FOX.accessories.join('\n') } })
    const ours = { description: '合成样例：橘色狐狸', appearance: { animal: FOX.animal, colors: ['bright orange fur'], accessories: FOX.accessories } }
    expect(await w.built.mint.pipeline!.similarOrders!('character', ours, { userId: w.aliceId })).toEqual([])
  })

  it('lets the same colour on a different species through', async () => {
    const w = await world()
    insertDesign(w, 'case-wolf', { name: '编号狼', description: '合成样例', attributes: { animal: 'a friendly wolf with a bushy tail', colors: 'orange fur', accessories: 'straw hat' } })
    const ours = { description: '合成样例：橘色狐狸', appearance: { animal: 'a friendly fox with a bushy tail', colors: ['orange fur'], accessories: ['straw hat'] } }
    expect(await w.built.mint.pipeline!.similarOrders!('character', ours, { userId: w.aliceId })).toEqual([])
  })

  it('lets the same species and colour with another accessory through', async () => {
    const w = await world()
    insertDesign(w, 'case-fox-bow', { name: '编号狐狸', description: '合成样例', attributes: { animal: FOX.animal, colors: 'orange fur', accessories: 'a bow' } })
    const ours = { description: '合成样例：橘色狐狸', appearance: { animal: FOX.animal, colors: ['orange fur'], accessories: ['a straw hat'] } }
    expect(await w.built.mint.pipeline!.similarOrders!('character', ours, { userId: w.aliceId })).toEqual([])
  })

  it('blocks a real repeat through the fuzzy branch despite different Chinese wording', async () => {
    const w = await world()
    insertDesign(w, 'case-fox-repeat', { name: '编号重复', description: '合成样例', attributes: { animal: 'a friendly orange fox with a bushy tail and pointy face', colors: 'orange fur with a bright sheen', accessories: 'straw hat above the head' } })
    const ours = { name: '新编号狐狸', description: '橘色狐狸戴草帽', appearance: { animal: 'a friendly orange fox with a bushy tail', colors: ['bright orange fur'], accessories: ['a straw hat on the head'] } }
    const hits = await w.built.mint.pipeline!.similarOrders!('character', ours, { userId: w.aliceId })
    expect(hits.map((row) => row.id)).toEqual(['case-fox-repeat'])
  })

  it('does not call a model while comparing designs', async () => {
    const w = await world()
    insertDesign(w, 'case-fox-repeat', { name: '编号重复', description: '合成样例', attributes: { animal: FOX.animal, colors: 'orange fur', accessories: 'straw hat' } })
    const before = w.agent.usageSeen().length
    await w.built.mint.pipeline!.similarOrders!('character', { appearance: { ...FOX, colors: ['orange fur'] } }, { userId: w.aliceId })
    expect(w.agent.usageSeen()).toHaveLength(before)
  })

  it('lets a potion with a different duration through', async () => {
    const w = await world()
    insertTransform(w, 'potion-3s', { name: '跳', motion: 'The character jumps in place.', durationSec: 3 })
    const ours = { appearance: { animal: 'fox', colors: [], accessories: [] }, actions: [{ name: '跳', motion: 'The character jumps in place.', durationSec: 6 }] }
    expect(await w.built.mint.pipeline!.similarOrders!('transform', ours, { userId: w.aliceId })).toEqual([])
  })

  it('lets a different head motion through at the same duration', async () => {
    const w = await world()
    insertTransform(w, 'potion-shake', { name: '摇头', motion: 'The character gently shakes its head.', durationSec: 3 })
    const ours = { appearance: { animal: 'fox', colors: [], accessories: [] }, actions: [{ name: '点头', motion: 'The character gently nods its head.', durationSec: 3 }] }
    expect(await w.built.mint.pipeline!.similarOrders!('transform', ours, { userId: w.aliceId })).toEqual([])
  })

  it('blocks the same effect through the fuzzy branch', async () => {
    const w = await world()
    insertTransform(w, 'potion-jump', { name: '跳', motion: 'The character jumps up.', durationSec: 3 })
    const ours = { description: '原地跳一下', appearance: { animal: 'fox', colors: [], accessories: [] }, actions: [{ name: '跳', motion: 'The character jumps in place.', durationSec: 3 }] }
    const hits = await w.built.mint.pipeline!.similarOrders!('transform', ours, { userId: w.aliceId })
    expect(hits.map((row) => row.id)).toEqual(['potion-jump'])
  })

  it('keeps a pure motion potion apart from one that changes the look', async () => {
    const w = await world()
    insertTransform(w, 'potion-look', { name: '换装跳', motion: 'The character jumps in place.', durationSec: 3 }, '换一身衣服')
    const ours = { appearance: { animal: 'fox', colors: [], accessories: [] }, actions: [{ name: '跳', motion: 'The character jumps in place.', durationSec: 3 }] }
    expect(await w.built.mint.pipeline!.similarOrders!('transform', ours, { userId: w.aliceId })).toEqual([])
  })

  it('blocks a character with identical slots before any point moves', async () => {
    const w = await world()
    const first = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${first}/drafts`, w.alice)
    const draft = await settledDraft(w, first)
    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${first}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    const before = await balance(w.built, w.aliceId)
    const again = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'character', request: { name: '另一只狐狸', description: '同样的狐狸' } })
    expect(again.statusCode).toBe(409)
    expect(errorCode(again)).toBe('similar_exists')
    expect((again.json().error as { message: string }).message).toContain('团子')
    expect((again.json().error as { similar: { id: string; portrait: string }[] }).similar[0]!.portrait).toContain('/api/mint/media/')
    expect((again.json().error as { tips: string[] }).tips.length).toBeGreaterThan(0)
    expect(await balance(w.built, w.aliceId)).toBe(before)
  })

  it('blocks the same transform action and duration', async () => {
    const w = await world()
    const item = await (async () => {
      const opened = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'transform', basePetId: w.petId, request: { name: '眨眼', actions: [{ name: '眨眼', durationSec: 3 }] } })
      const order = opened.json().order as { id: string }
      await call(w.built, 'POST', `/api/mint/orders/${order.id}/drafts`, w.alice)
      const draft = await settledDraft(w, order.id)
      return ((await call(w.built, 'POST', `/api/mint/orders/${order.id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })).json().item as { id: string }).id
    })()
    const again = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'transform', basePetId: w.petId, request: { name: '眨眼二', actions: [{ name: '眨眼', durationSec: 3 }] } })
    expect(again.statusCode).toBe(409)
    expect(errorCode(again)).toBe('similar_exists')
    expect((again.json().error as { similar: { id: string }[] }).similar[0]!.id).toBe(item)
  })

  it('lets a changed colour through', async () => {
    const agent = fakeAgent()
    const w = await world({ agent })
    const first = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${first}/drafts`, w.alice)
    const draft = await settledDraft(w, first)
    await call(w.built, 'POST', `/api/mint/orders/${first}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    const collate = agent.collate
    agent.collate = async (input) => {
      const out = await collate(input)
      out.appearance.colors = ['black fur']
      return out
    }
    const again = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'character', request: { name: '黑狐狸', description: '黑狐狸' } })
    expect(again.statusCode, again.body).toBe(201)
  })

  it('opens a changed colour and counts the attempt', async () => {
    const agent = fakeAgent()
    const w = await world({ agent })
    const first = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${first}/drafts`, w.alice)
    const draft = await settledDraft(w, first)
    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${first}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    const collate = agent.collate
    agent.collate = async (input) => {
      const out = await collate(input)
      out.appearance.colors = ['black fur']
      return out
    }
    const balanceBefore = await balance(w.built, w.aliceId)
    const opened = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'character', request: { name: '黑狐狸', description: '黑狐狸' } })
    expect(opened.statusCode, opened.body).toBe(201)
    const order = opened.json().order as { id: string }
    await call(w.built, 'POST', `/api/mint/orders/${order.id}/drafts`, w.alice)
    const similar = await settledDraft(w, order.id)
    expect(similar.check?.ok, JSON.stringify(similar.check)).toBe(true)
    expect(similar.similarTo?.length).toBe(0)
    const row = (await call(w.built, 'GET', `/api/mint/orders/${order.id}`, w.alice)).json().order as { attempts: number }
    expect(row.attempts).toBe(1)
    const confirmedLater = await call(w.built, 'POST', `/api/mint/orders/${order.id}/confirm`, w.alice, { draftId: similar.id, name: '黑团子' })
    expect(confirmedLater.statusCode, confirmedLater.body).toBe(200)
    // No vouchers anymore: the live order keeps its point hold until abandoned.
    expect(await balance(w.built, w.aliceId)).toBe(balanceBefore - 20)
  })

  it('reports a similarity call failure instead of letting it pass', async () => {
    const agent = fakeAgent()
    const w = await world({ agent })
    const first = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${first}/drafts`, w.alice)
    const draft = await settledDraft(w, first)
    await call(w.built, 'POST', `/api/mint/orders/${first}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    const collate = agent.collate
    agent.collate = async (input) => {
      const out = await collate(input)
      out.appearance.colors = ['black fur']
      return out
    }
    w.built.mint.pipeline!.similarOrders = async () => {
      throw new Error('empty reply')
    }
    const response = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'character', request: { name: '另一只', description: '另一只' } })
    expect(response.statusCode).toBe(502)
    expect(errorCode(response)).toBe('similar_check_failed')
  })
})

describe('clip reuse', () => {
  function addPet(w: Awaited<ReturnType<typeof world>>, name = '二猫', character = 'cat'): string {
    const id = randomUUID()
    w.built.db.raw
      .prepare('INSERT INTO pets (id, owner_id, character_id, name, via, paid_by, status, created_at) VALUES (?, ?, ?, ?, \'default\', ?, \'active\', ?)')
      .run(id, w.aliceId, character, name, w.aliceId, Date.now())
    return id
  }

  async function potionFor(w: Awaited<ReturnType<typeof world>>, itemId: string): Promise<string> {
    await call(w.built, 'POST', `/api/mint/items/${itemId}/list`, w.alice, { authorPrice: 9 })
    const bought = await call(w.built, 'POST', `/api/mint/items/${itemId}/buy`, w.alice)
    if (bought.statusCode < 300) return (bought.json().potion as { id: string }).id
    // Official roles are no longer sold directly; this test only needs the asset.
    const id = randomUUID()
    w.built.db.raw
      .prepare("INSERT INTO potions (id, transform_id, holder_id, via, status, created_at) VALUES (?, ?, ?, 'gift', 'unused', ?)")
      .run(id, itemId, w.aliceId, Date.now())
    return id
  }

  async function transformOn(w: Awaited<ReturnType<typeof world>>): Promise<string> {
    const made = await mintTransform(w)
    w.built.db.raw.prepare("UPDATE clip_reuse SET status = 'revoked' WHERE transform_id = ?").run(made)
    return made
  }

  async function mintTransform(w: Awaited<ReturnType<typeof world>>): Promise<string> {
    const opened = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'transform', basePetId: w.petId, request: { name: '点头', actions: [{ name: '点头', durationSec: 3 }] } })
    const order = opened.json().order as { id: string }
    await call(w.built, 'POST', `/api/mint/orders/${order.id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, order.id)) !== undefined)
    const draft = (await draftOf(w, order.id))!
    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${order.id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    return (confirmed.json().item as { id: string }).id
  }

  it('keeps the official round-head prompt when an official pet drinks', async () => {
    const w = await world()
    const item = await transformOn(w)
    const potion = await potionFor(w, item)
    w.backends[0]!.submitted.length = 0
    expect((await call(w.built, 'POST', `/api/mint/potions/${potion}/drink`, w.alice, { petId: w.petId })).statusCode).toBe(202)
    await drive(w, () => w.backends[0]!.submitted.length === 1)
    expect(w.backends[0]!.submitted[0]!.prompt).toContain('one round plush head')
  })

  it('submits one job for two pets of the same character and hangs the second on it', async () => {
    const w = await world()
    w.backends[0]!.holdPolls = 1
    const other = addPet(w)
    const item = await transformOn(w)
    const first = await potionFor(w, item)
    const second = await potionFor(w, item)
    w.backends[0]!.submitted.length = 0
    expect((await call(w.built, 'POST', `/api/mint/potions/${first}/drink`, w.alice, { petId: w.petId })).statusCode).toBe(202)
    await drive(w, () => w.backends[0]!.submitted.length === 1)
    expect((await call(w.built, 'POST', `/api/mint/potions/${second}/drink`, w.alice, { petId: other })).statusCode).toBe(202)
    await drive(w, async () => {
      const pets = (await call(w.built, 'GET', '/api/mint/pets', w.alice)).json().pets as { id: string; unlocked: { clips: { pending?: boolean }[] }[] }[]
      const live = (id: string): boolean => pets.find((pet) => pet.id === id)!.unlocked.some((one) => one.clips.some((clip) => clip.pending !== true))
      return live(w.petId) && live(other)
    })
    expect(w.backends[0]!.submitted).toHaveLength(1)
  })

  it('keeps each pet own cover when two characters use the same transform', async () => {
    const w = await world({ characters: ['cat', 'puppy'] })
    const puppy = addPet(w, '旺财', 'puppy')
    const item = await transformOn(w)
    w.built.db.raw.prepare("UPDATE item_definitions SET creator_id = ? WHERE id = ?").run(w.aliceId, item)
    const itemPortrait = ((await call(w.built, 'GET', `/api/mint/items/${item}`, w.alice)).json().item as { portrait: string }).portrait
    const first = await potionFor(w, item)
    const firstDrink = await call(w.built, 'POST', `/api/mint/potions/${first}/drink`, w.alice, { petId: w.petId })
    expect(firstDrink.statusCode).toBe(202)
    expect((firstDrink.json().pet as { id: string }).id).toBe(w.petId)
    await drive(w, () => (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM pet_transforms WHERE pet_id = ? AND potion_id IS NOT NULL').get(w.petId) as { n: number }).n === 1)
    const second = await potionFor(w, item)
    const secondDrink = await call(w.built, 'POST', `/api/mint/potions/${second}/drink`, w.alice, { petId: puppy })
    expect(secondDrink.statusCode).toBe(202)
    expect((secondDrink.json().pet as { id: string }).id).toBe(puppy)
    await drive(w, () => (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM pet_transforms WHERE pet_id = ? AND potion_id IS NOT NULL').get(puppy) as { n: number }).n === 1)

    const tails = await call(w.built, 'GET', '/api/mint/pets', w.alice)
    const pets = tails.json().pets as { id: string; unlocked: { clips: { poster: string }[] }[] }[]
    const covers: string[] = []
    for (const id of [w.petId, puppy]) {
      const row = w.built.db.raw.prepare('SELECT clips FROM pet_transforms WHERE pet_id = ?').get(id) as { clips: string } | undefined
      expect(row, id).toBeTruthy()
      const cover = (JSON.parse(row!.clips) as { coverFileId: string }[])[0]!.coverFileId
      const poster = pets.find((pet) => pet.id === id)!.unlocked[0]!.clips[0]!.poster
      expect(poster).toBe(`/api/mint/media/${cover}`)
      expect(poster).not.toBe(itemPortrait)
      covers.push(poster)
    }
    expect(covers[0]).not.toBe(covers[1])
  })

  it('does not reuse across characters and keeps failed clips out of the table', async () => {
    const w = await world()
    const item = await transformOn(w)
    const other = await mintItem(w.built, w.alice, 'character', { name: '别的角色' })
    w.agent.judge = async () => ({ issues: ['x'], warnings: [], findings: [findingOf('x')], votes: [{ ok: false, issues: ['x'], warnings: [] }] })
    const potion = await potionFor(w, item)
    w.backends[0]!.submitted.length = 0
    expect((await call(w.built, 'POST', `/api/mint/potions/${potion}/drink`, w.alice, { petId: other.petId })).statusCode).toBe(202)
    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM potions WHERE status = 'unused'").get() as { n: number }).n === 1)
    expect(w.backends[0]!.submitted.length).toBeGreaterThan(0)
    expect((w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM clip_reuse WHERE status = 'ready'").get() as { n: number }).n).toBe(0)
  })

  it('removes the shared clip when the transform is frozen', async () => {
    const w = await world()
    const item = await transformOn(w)
    const potion = await potionFor(w, item)
    await call(w.built, 'POST', `/api/mint/potions/${potion}/drink`, w.alice, { petId: w.petId })
    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM pet_transforms WHERE pet_id = ?").get(w.petId) as { n: number }).n === 1)
    await call(w.built, 'POST', `/api/mint/items/${item}/freeze`, w.adminCookie)
    expect((w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM pet_transforms WHERE pet_id = ?').get(w.petId) as { n: number }).n).toBe(0)
    expect((w.built.db.raw.prepare('SELECT status FROM clip_reuse WHERE transform_id = ?').get(item) as { status: string }).status).toBe('revoked')
  })

  it('keeps upstream clips out of the table too', async () => {
    const w = await world()
    const item = await transformOn(w)
    const potion = await potionFor(w, item)
    w.agent.judge = async () => {
      throw new Error('empty reply')
    }
    w.backends[0]!.submitted.length = 0
    await call(w.built, 'POST', `/api/mint/potions/${potion}/drink`, w.alice, { petId: w.petId })
    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM potions WHERE status = 'unused'").get() as { n: number }).n === 1)
    expect((w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM clip_reuse WHERE status = 'ready'").get() as { n: number }).n).toBe(0)
  })

  it('stales a pair through the admin route so the next drink generates again', async () => {
    const w = await world()
    const item = await transformOn(w)
    const first = await potionFor(w, item)
    const drunk = await call(w.built, 'POST', `/api/mint/potions/${first}/drink`, w.alice, { petId: w.petId })
    expect(drunk.statusCode, drunk.body).toBe(202)
    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM clip_reuse WHERE status = 'ready'").get() as { n: number }).n === 1)
    const stale = await call(w.built, 'POST', '/api/admin/mint/reuse/revoke', w.adminCookie, { characterId: 'cat', transformId: item })
    expect(stale.statusCode, stale.body).toBe(200)
    const second = await potionFor(w, item)
    w.backends[0]!.submitted.length = 0
    await call(w.built, 'POST', `/api/mint/potions/${second}/drink`, w.alice, { petId: w.petId })
    await drive(w, () => w.backends[0]!.submitted.length > 0)
    expect(w.backends[0]!.submitted.length).toBeGreaterThan(0)
  })

  it('reuses a shared clip silently on another head', async () => {
    const w = await world({ audio: true, characters: ['cat', 'puppy'] })
    const stripCover = (petId: string): void => {
      const row = w.built.db.raw.prepare('SELECT clips FROM pet_transforms WHERE pet_id = ?').get(petId) as { clips: string }
      const clips = JSON.parse(row.clips) as Record<string, unknown>[]
      for (const clip of clips) { delete clip.coverFileId; delete clip.coverUrl; delete clip.poster }
      w.built.db.raw.prepare('UPDATE pet_transforms SET clips = ? WHERE pet_id = ?').run(JSON.stringify(clips), petId)
    }
    const item = await transformOn(w)
    const detail = await call(w.built, 'GET', `/api/mint/items/${item}`, w.alice)
    const shown = detail.json().item as { portrait: string; clips: { fileId: string }[] }
    const itemPortrait = shown.portrait
    expect(streamsOf(pathOf(w, shown.clips[0]!.fileId))).not.toContain('audio')

    const first = await potionFor(w, item)
    const drunk = await call(w.built, 'POST', `/api/mint/potions/${first}/drink`, w.alice, { petId: w.petId })
    expect(drunk.statusCode, drunk.body).toBe(202)
    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM clip_reuse WHERE status = 'ready'").get() as { n: number }).n === 1)
    stripCover(w.petId)
    const own = (await call(w.built, 'GET', '/api/mint/pets', w.alice)).json().pets as { id: string; portrait: string; unlocked: { clips: { fileId: string; poster: string }[] }[] }[]
    const cat = own.find((pet) => pet.id === w.petId)!
    expect(streamsOf(pathOf(w, cat.unlocked[0]!.clips[0]!.fileId))).not.toContain('audio')
    expect(cat.unlocked[0]!.clips[0]!.poster).toBe(cat.portrait)
    expect(cat.unlocked[0]!.clips[0]!.poster).not.toBe(itemPortrait)

    const puppy = addPet(w, '旺财', 'puppy')
    // Shared showcase reuse only bridges official potions across heads.
    w.built.db.raw.prepare("UPDATE item_definitions SET creator_id = 'platform' WHERE id = ?").run(item)
    const second = await potionFor(w, item)
    expect((await call(w.built, 'POST', `/api/mint/potions/${second}/drink`, w.alice, { petId: puppy })).statusCode).toBe(202)
    await drive(w, () => (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM pet_transforms WHERE pet_id = ?').get(puppy) as { n: number }).n === 1)
    stripCover(puppy)
    const others = (await call(w.built, 'GET', '/api/mint/pets', w.alice)).json().pets as { id: string; portrait: string; unlocked: { clips: { fileId: string; poster: string }[] }[] }[]
    const shared = others.find((pet) => pet.id === puppy)!
    expect(streamsOf(pathOf(w, shared.unlocked[0]!.clips[0]!.fileId))).not.toContain('audio')
    expect(shared.unlocked[0]!.clips[0]!.poster).toBe(shared.portrait)
    expect(shared.unlocked[0]!.clips[0]!.poster).not.toBe(itemPortrait)
    expect(shared.unlocked[0]!.clips[0]!.poster).not.toBe(cat.unlocked[0]!.clips[0]!.poster)
  }, 60_000)

  it('uses the drinker portrait for an official clip without a stored cover', async () => {
    const w = await world({ audio: true, characters: ['cat', 'puppy'] })
    const item = await transformOn(w)
    const puppy = addPet(w, '旺财', 'puppy')
    w.built.db.raw.prepare("UPDATE item_definitions SET creator_id = 'platform' WHERE id = ?").run(item)
    const potion = await potionFor(w, item)
    expect((await call(w.built, 'POST', `/api/mint/potions/${potion}/drink`, w.alice, { petId: puppy })).statusCode).toBe(202)
    await drive(w, () => (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM pet_transforms WHERE pet_id = ?').get(puppy) as { n: number }).n === 1)
    const saved = w.built.db.raw.prepare('SELECT clips FROM pet_transforms WHERE pet_id = ?').get(puppy) as { clips: string }
    const clips = JSON.parse(saved.clips) as Record<string, unknown>[]
    for (const clip of clips) {
      delete clip.coverFileId
      delete clip.coverUrl
      delete clip.poster
    }
    w.built.db.raw.prepare('UPDATE pet_transforms SET clips = ? WHERE pet_id = ?').run(JSON.stringify(clips), puppy)
    const shown = (await call(w.built, 'GET', '/api/mint/pets', w.alice)).json().pets as { id: string; portrait: string; unlocked: { clips: { poster: string }[] }[] }[]
    const own = shown.find((pet) => pet.id === puppy)!
    expect(own.unlocked[0]!.clips[0]!.poster).toBe(own.portrait)
  }, 60_000)
})

describe('silent delivery', () => {
  it('strips the model audio from every delivered clip and preview', async () => {
    const w = await world({ audio: true })
    const made = await mintItem(w.built, w.alice, "transform", { basePetId: w.petId, actions: [{ name: "汪", durationSec: 3 }] })
    const once = (await call(w.built, "GET", `/api/mint/items/${made.itemId}`, w.alice)).json().item as {
      clips: { fileId: string }[]
    }
    for (const file of [once.clips[0]!.fileId, previewOf(w, once.clips[0]!.fileId)]) {
      const streams = streamsOf(pathOf(w, file))
      expect(streams).toContain('video')
      expect(streams).not.toContain('audio')
    }

    const character = await mintItem(w.built, w.alice, "character", { name: "有声猫" })
    const idle = (await call(w.built, "GET", `/api/mint/items/${character.itemId}`, w.alice)).json().item as {
      clips: { name: string; fileId: string }[]
    }
    const idleState = idle.clips.find((clip) => clip.name === 'idle.mp4')!
    for (const file of [idleState.fileId, previewOf(w, idleState.fileId)]) expect(streamsOf(pathOf(w, file))).not.toContain("audio")

    await drive(w, () => {
      const row = w.built.db.raw.prepare('SELECT clips FROM item_definitions WHERE id = ?').get(character.itemId) as { clips: string }
      const states = (JSON.parse(row.clips) as { states?: Record<string, { fileId?: string }> }[])[0]?.states
      return typeof states?.signature?.fileId === 'string'
    })
    const signed = (await call(w.built, 'GET', `/api/mint/items/${character.itemId}`, w.alice)).json().item as {
      clips: { name: string; fileId: string }[]
    }
    const signature = signed.clips.find((clip) => clip.name === 'signature.mp4')!
    for (const file of [signature.fileId, previewOf(w, signature.fileId)]) {
      const streams = streamsOf(pathOf(w, file))
      expect(streams).toContain('video')
      expect(streams).not.toContain('audio')
    }
    // The detached state files must belong to the item, or the owner gets 403.
    expect((await call(w.built, 'GET', `/api/mint/media/${signature.fileId}`, w.alice)).statusCode).toBe(200)
  }, 60_000)
})


describe('turnaround sheet', () => {
  it('adds a turnaround image to the draft and the item', async () => {
    const w = await world()
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.files.map((file) => file.name)).toEqual(['portrait.png', 'turnaround.png', '3.mp4'])
    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    const item = confirmed.json().item as { turnaround: string | null; turnaroundSmall?: string }
    expect(item.turnaround).toContain('/api/mint/media/')
    const view = (await call(w.built, 'GET', `/api/mint/items/${(confirmed.json().item as { id: string }).id}`, w.alice)).json().item as { turnaround: string | null }
    expect(view.turnaround).toContain('/api/mint/media/')
  })

  it('redraws the turnaround once when its audit fails', async () => {
    const agent = fakeAgent()
    agent.turnaroundIssues.push(['背面多了一条尾巴'])
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(true)
    expect(draft.files.map((file) => file.name)).toContain('turnaround.png')
  })

  it('drops a turnaround that keeps failing its audit', async () => {
    const agent = fakeAgent()
    agent.turnaroundIssues.push(['背面的眼睛是圆的'], ['眼睛还是圆眼'], ['眼睛又一次不对'], ['眼睛再一次不对'])
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => {
      const order = (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as { status: string }
      return order.status === 'review'
    })
    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(true)
    expect(draft.files.map((file) => file.name)).not.toContain('turnaround.png')
    const order = (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as { generation: { state: string } }
    expect(order.generation.state).toBe('done')
  })
})

describe('portrait sizes', () => {
  async function probe(file: string): Promise<string> {
    const { stdout } = await new Promise<{ stdout: string }>((resolve, reject) => {
      execFile('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], (error, out) => (error ? reject(error) : resolve({ stdout: out })))
    })
    return stdout.trim()
  }

  it('keeps the master and serves 1024 and 384 web sizes, auditing the 1024 one', async () => {
    const w = await world()
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-2048-'))
    const big = path.join(dir, 'big.png')
    await new Promise<void>((resolve, reject) => {
      execFile('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=orange:s=2048x2048', '-frames:v', '1', big], (error) => (error ? reject(error) : resolve()))
    })
    w.images[0]!.bytes = await readFile(big)
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    const portrait = draft.files.find((file) => file.name === 'portrait.png')!
    for (const fileId of [portrait.fileId, portrait.detailFileId, portrait.smallFileId, portrait.previewSmallFileId]) expect(typeof fileId).toBe('string')
    const dims = await Promise.all(
      [portrait.fileId!, portrait.detailFileId!, portrait.smallFileId!, portrait.previewSmallFileId!].map((fileId) => probe(w.built.media.file(fileId)!.path)),
    )
    expect(dims).toEqual(['2048,2048', '1024,1024', '384,384', '384,384'])
    const audit = path.join(dir, 'audit.webp')
    await writeFile(audit, w.agent.images[0]!)
    expect(await probe(audit)).toBe('1024,1024')

    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    const item = confirmed.json().item as { portrait: string; portraitSmall?: string }
    expect(item.portrait).toBe(`/api/mint/media/${portrait.detailFileId}`)
    expect(item.portraitSmall).toBe(`/api/mint/media/${portrait.smallFileId}`)
  })
})


describe('admin mint views', () => {
  it('lets an admin read another user order and lists the owner in the queue', async () => {
    const w = await world()
    w.backends[0]!.holdPolls = 50
    const orderId = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.alice)
    await drive(w, () => (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM gen_jobs WHERE order_id = ?').get(orderId) as { n: number }).n > 0)

    const seen = await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.adminCookie)
    expect(seen.statusCode, seen.body).toBe(200)
    expect((seen.json().order as { viewer: string }).viewer).toBe('admin')
    const own = await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.alice)
    expect((own.json().order as { viewer: string }).viewer).toBe('owner')

    const adminId = (w.built.db.userByUsername('admin')!).id
    const snapshot = w.built.genScheduler.snapshot(adminId) as { jobs: { user: string; orderId: string | null; orderSummary: string | null }[] }
    const job = snapshot.jobs.find((one) => one.orderId === orderId)!
    expect(job.user).toBe('alice')
    expect(job.orderId).toBe(orderId)
    expect(job.orderSummary).toBe((w.built.db.raw.prepare('SELECT summary FROM mint_orders WHERE id = ?').get(orderId) as { summary: string }).summary.slice(0, 80))
  })
})

describe('model usage owner', () => {
  it('records every mint call on the orderer without an ops user', async () => {
    const agent = fakeAgent()
    const w = await world({ agent })
    agent.onUsage = (userId) => w.built.usage.record({ userId, purpose: 'task', source: 'platform', inputTokens: 1, outputTokens: 1 })
    expect((w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM users WHERE id = 'ops'").get() as { n: number }).n).toBe(0)

    // Matching animal with other colours walks the similarity model too.
    const created = await call(w.built, 'POST', '/api/mint/orders', w.alice, {
      kind: 'character',
      payWith: 'credits',
      request: { name: '蓝猫', description: '一只蓝色的猫，坐着挥爪子', appearance: { animal: 'cat', colors: ['blue fur'], accessories: [] } },
    })
    expect(created.statusCode, created.body).toBe(201)
    const orderId = (created.json().order as { id: string }).id
    await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, orderId)) !== undefined)

    expect(agent.usageSeen().length).toBeGreaterThan(0)
    for (const owner of agent.usageSeen()) expect(owner).toBe(w.aliceId)
    const rows = w.built.db.raw.prepare('SELECT user_id FROM model_usage').all() as { user_id: string }[]
    expect(rows.length).toBe(agent.usageSeen().length)
    expect(rows.every((row) => row.user_id === w.aliceId)).toBe(true)
  })
})
