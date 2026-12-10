import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { expect } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { Db } from '../src/db.js'
import { Defaults } from '../src/gen/defaults.js'
import { MintMedia } from '../src/gen/media.js'
import type { MintPipeline } from '../src/mint/pipeline.js'
import type { MintAction } from '../src/mint/constants.js'
import type { MintFile } from '../src/mint/types.js'
import type { ApiConfig, GenBackendConfig, ImageBackendConfig } from '../src/config.js'
import type { ImageBackend, ImageOptions, ImageResult } from '../src/gen/image.js'
import type { HealthProbe, PollResult, RemoteState, SubmitResult, VideoBackend, VideoJob } from '../src/gen/types.js'
import { GpuBusyError, TransportError } from '../src/gen/types.js'
import type { AuditResult, CollateInput, Collated, MintAgentModel, PhotoLook, Verdict } from '../src/mint/agent/model.js'
import { findingOf, toReport, type AuditFinding } from '../src/mint/audit-levels.js'

export const apps: BuiltApp[] = []
export const dirs: string[] = []

/** Guards against stale templates after the fixture writer changes shape. */
const FIXTURE_FORMAT = 7

/**
 * A DB already holding this exact fixture roster. Every case used to import
 * the material into its own DB; now the first case after a change builds one
 * and the rest copy it. The signature covers ids, names, prices and flags.
 */
let schemaSignature: Promise<string> | undefined

/**
 * Cached templates carry a user_version that makes Db skip every ensure_*
 * migration, so the cache key has to cover the migration sources, not only
 * the fixture rows.
 */
function schemaStamp(): Promise<string> {
  schemaSignature ??= (async () => {
    const files = [path.join(import.meta.dirname, '../src/db.ts')]
    for (const name of await readdir(path.join(import.meta.dirname, '../src'), { recursive: true })) {
      if (name.endsWith('schema.ts')) files.push(path.join(import.meta.dirname, '../src', name))
    }
    const hash = createHash('sha256')
    for (const file of files.sort()) hash.update(await readFile(file))
    return hash.digest('hex')
  })()
  return schemaSignature
}

async function templateDb(signature: string, defaultsDir: string, potionsDir: string): Promise<string> {
  signature = `${await schemaStamp()}-${signature}`
  const cache = process.env.ZING_TEST_CACHE
  if (cache === undefined) throw new Error('ZING_TEST_CACHE missing (global setup did not run)')
  const dir = path.join(cache, 'dbtemplates', signature)
  const file = path.join(dir, 'test.db')
  const ready = path.join(dir, 'ready')
  if (existsSync(ready)) return file
  await mkdir(path.dirname(dir), { recursive: true })
  const lock = `${dir}.lock`
  const deadline = Date.now() + 120_000
  while (!existsSync(ready)) {
    try {
      await mkdir(lock)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (Date.now() > deadline) await rm(lock, { recursive: true, force: true })
      else {
        const { promise, resolve } = Promise.withResolvers<void>()
        setTimeout(resolve, 25)
        await promise
      }
    }
  }
  if (existsSync(ready)) return file
  const tmp = `${dir}.build-${randomUUID()}`
  const db = new Db(path.join(tmp, 'test.db'))
  let published = false
  try {
    const media = new MintMedia(db, path.join(tmp, 'mint'), 'ffmpeg', path.join(cache, 'derived'))
    await media.init()
    await new Defaults(db, media, { characters: defaultsDir, potions: potionsDir }, signature).ensure()
    // A crash can leave a half-published tree; it has no ready file yet.
    await rm(dir, { recursive: true, force: true })
    await rename(tmp, dir)
    // Rows were written under the build path; the published tree has another.
    db.raw.prepare('UPDATE gen_files SET path = ? || substr(path, ?) WHERE path LIKE ?').run(dir, tmp.length + 1, `${tmp}/%`)
    // Copies of a compact file are cheaper than copies of a loose one.
    db.raw.exec('VACUUM')
    // Copies take only test.db, so the WAL has to be empty before the marker.
    db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    await writeFile(ready, '')
    published = true
  } catch (error) {
    await rm(lock, { recursive: true, force: true })
    throw error
  } finally {
    db.close()
    if (!published) await rm(tmp, { recursive: true, force: true })
  }
  await rm(lock, { recursive: true, force: true })
  return file
}

export interface Clock {
  now(): number
  advance(ms: number): void
}

export function clock(start = Date.parse('2026-12-04T02:00:00Z')): Clock {
  let value = start
  return {
    now: () => value,
    advance: (ms) => {
      value += ms
    },
  }
}

export interface PipelineDouble {
  pipeline: MintPipeline
  attempts: number[]
  generateCalls: number
  drinkCalls: number
  drinks: boolean[]
}

export function pipelineDouble(options: { files?: MintFile[]; drink?: boolean[] } = {}): PipelineDouble {
  const attempts: number[] = []
  const drinks = options.drink ?? []
  const state: PipelineDouble = { attempts, generateCalls: 0, drinkCalls: 0, drinks, pipeline: {} as MintPipeline }
  let counter = 0
  state.pipeline = {
    normalize: async (kind, request) => ({ request: kind === 'character' ? { ...request, signature: { name: '歪头', durationSec: 3, motion: 'The character tilts its head to one side.' } } : request, summary: '照这个做。', needsImage: false, steps: [] }),
    checkText: async () => ({ ok: true, issues: [], steps: [] }),
    startDraft: async ({ attempt, request, kind }) => {
      attempts.push(attempt)
      state.generateCalls += 1
      if (options.files) return { files: options.files }
      const portrait: MintFile = { name: 'portrait.png', sha256: `sha-p${counter + 1}`, kind: 'image' }
      const wanted = Array.isArray(request.actions) ? request.actions.length : 0
      const files = Array.from({ length: Math.max(1, wanted) }, () => {
        counter += 1
        return { name: `draft-${counter}.png`, sha256: `sha-${counter}` }
      })
      return { files: kind === 'character' ? [portrait, ...files] : files }
    },
    anyBackendOnline: async () => true,
    imageBackendOnline: async () => true,
    precheckDraft: () => undefined,
    checkOutput: async () => ({ ok: true, issues: [] }),
    findSimilar: async () => ({ similarTo: [], embedding: null }),
    startDrink: async () => {
      state.drinkCalls += 1
      const ok = drinks[state.drinkCalls - 1] ?? true
      return {
        files: [{ name: `clip-${state.drinkCalls}.webm`, sha256: `clip-${state.drinkCalls}` }],
        check: { ok, issues: ok ? [] : ['画面糊了'] },
      }
    },
  }
  return state
}

export async function harness(
  extra: { pipeline?: MintPipeline; clock?: Clock; agent?: MintAgentModel; backends?: FakeBackend[]; images?: FakeImage[]; defaultsDir?: string; potionsDir?: string; config?: Partial<ApiConfig>; now?: () => number } = {},
): Promise<BuiltApp> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-mint-'))
  dirs.push(dir)
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const defaultsDir = extra.config?.defaultsDir ?? extra.defaultsDir ?? path.join(dir, 'defaults')
  const potionsDir = extra.config?.defaultPotionsDir ?? extra.potionsDir ?? path.join(dir, 'potions')
  // Without a fixture no case wants the 186 MB real roster; empty dirs scan instantly.
  await mkdir(defaultsDir, { recursive: true })
  await mkdir(potionsDir, { recursive: true })
  const signature = await materialSignature([defaultsDir, potionsDir])
  const template = await templateDb(signature, defaultsDir, potionsDir)
  const previousTemplate = process.env.ZING_TEST_DB_TEMPLATE
  if (template !== undefined) process.env.ZING_TEST_DB_TEMPLATE = template
  let built: BuiltApp
  try {
    built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      mintMediaDir: path.join(dir, 'mint'),
      defaultsDir,
      defaultPotionsDir: potionsDir,
      ...(signature === undefined ? {} : { defaultsSignature: signature }),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      adminPasswordFile: passwordFile,
      defaultQuota: { maxConcurrentTasks: 4, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
      modelApiKey: 'test',
      frameGate: extra.config?.frameGate ?? false,
      ...(extra.config ?? {}),
      ...(extra.backends && extra.backends.length > 0
        ? {
            genBackends: extra.backends.map((backend): GenBackendConfig => ({ id: backend.id, type: 'h3-http', url: `http://${backend.id}`, maxConcurrent: backend.maxConcurrent, label: backend.label, device: backend.device, edge: 768 })),
          }
        : {}),
      ...(extra.images && extra.images.length > 0
        ? {
            imageBackends: extra.images.map((image): ImageBackendConfig => ({ id: image.id, type: 'openai-images', baseUrl: `http://${image.id}`, maxConcurrent: 1, label: image.label, device: image.device })),
          }
        : {}),
    },
    ...(extra.backends ? { backendFactory: (config) => extra.backends!.find((backend) => backend.id === config.id)! } : {}),
    ...(extra.images ? { imageBackendFactory: (config) => extra.images!.find((image) => image.id === config.id)! } : {}),
    ...(extra.agent ? { agent: extra.agent } : {}),
    ...(extra.now ? { now: extra.now } : {}),
    ...(extra.pipeline || extra.clock
      ? {
          mint: {
            ...(extra.pipeline ? { pipeline: extra.pipeline } : {}),
            ...(extra.clock ? { now: () => extra.clock!.now() } : {}),
          },
        }
      : {}),
    logger: false,
    })
  } finally {
    if (previousTemplate === undefined) delete process.env.ZING_TEST_DB_TEMPLATE
    else process.env.ZING_TEST_DB_TEMPLATE = previousTemplate
  }
  await built.app.ready()
  apps.push(built)
  return built
}

export function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

export async function login(built: BuiltApp, username: string, password = 'password-123'): Promise<string> {
  const response = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } })
  expect(response.statusCode, response.body).toBe(200)
  return cookieOf(response.headers['set-cookie'])
}

export async function admin(built: BuiltApp): Promise<string> {
  return login(built, 'admin', 'admin-password-1')
}

/** The signup bonus is covered by its own tests; older fixtures start from zero. */
function clearSignupBonus(built: BuiltApp, username: string): void {
  const row = built.db.userByUsername(username)
  if (!row) return
  const tx = randomUUID()
  const at = Date.now()
  built.db.raw
    .prepare("INSERT INTO credit_entries (tx_id, account_id, delta, reason, ref, created_at) VALUES (?, ?, -10, 'signup_bonus', 'signup-bonus', ?), (?, 'issuance', 10, 'signup_bonus', 'signup-bonus', ?)")
    .run(tx, `user:${row.id}`, at, tx, at)
}

export async function user(built: BuiltApp, adminCookie: string, username: string): Promise<string> {
  const created = await built.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { cookie: adminCookie },
    payload: { username, password: 'password-123', displayName: username },
  })
  expect(created.statusCode, created.body).toBe(201)
  clearSignupBonus(built, username)
  return login(built, username)
}

let signups = 0

/** A fresh ordinary account; kept under the old name where tests used it as a second user. */
export async function guest(built: BuiltApp): Promise<string> {
  signups += 1
  const username = `guest${signups}`
  const response = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username, password: 'password-123' } })
  expect(response.statusCode, response.body).toBe(201)
  clearSignupBonus(built, username)
  return cookieOf(response.headers['set-cookie'])
}

export async function grant(built: BuiltApp, adminCookie: string, userId: string, amount: number): Promise<void> {
  const response = await built.app.inject({
    method: 'POST',
    url: '/api/mint/admin/credits',
    headers: { cookie: adminCookie },
    payload: { userId, amount },
  })
  expect(response.statusCode, response.body).toBe(200)
}

export async function userIdOf(built: BuiltApp, username: string): Promise<string> {
  const row = built.db.userByUsername(username)
  expect(row, username).toBeTruthy()
  return row!.id
}

export async function balance(built: BuiltApp, userId: string): Promise<number> {
  return built.mint.credits.userBalance(userId)
}

export async function boundBalance(built: BuiltApp, userId: string): Promise<number> {
  return built.mint.credits.boundBalance(userId)
}

export function call(
  built: BuiltApp,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  cookie: string,
  payload?: Record<string, unknown>,
): Promise<{ statusCode: number; json: () => Record<string, unknown>; body: string }> {
  return built.app
    .inject({ method, url, headers: { cookie }, ...(payload === undefined ? {} : { payload }) })
    .then((response) => ({ statusCode: response.statusCode, json: () => response.json() as Record<string, unknown>, body: response.body }))
}

export function errorCode(response: { json: () => Record<string, unknown> }): unknown {
  return ((response.json().error as Record<string, unknown> | undefined) ?? {}).code
}


/** In-memory H3 double: no network, controllable failures and foreign queue. */
export class FakeBackend implements VideoBackend {
  readonly id: string
  readonly label: string
  readonly maxConcurrent: number
  readonly device: string
  readonly capabilities = { maxDurationSec: 10, width: 768, height: 768, fps: 24, minFrames: 72 }
  online = true
  failSubmit = 0
  failFetch = 0
  holdPolls = 1
  trials = 0
  foreign: string[] = []
  submitted: VideoJob[] = []
  readonly jobs = new Map<string, number>()
  #clip: string

  constructor(id: string, clip: string, maxConcurrent = 1, device = id) {
    this.id = id
    this.label = id
    this.#clip = clip
    this.maxConcurrent = maxConcurrent
    this.device = device
  }

  async probe(): Promise<HealthProbe> {
    return this.online ? { ok: true } : { ok: false, reason: '拒连' }
  }

  async health(): Promise<boolean> {
    return this.online
  }

  async foreignQueue(): Promise<string[]> {
    return this.foreign
  }

  async submit(job: VideoJob): Promise<SubmitResult> {
    this.trials += 1
    if (this.failSubmit > 0) {
      this.failSubmit -= 1
      throw new TransportError(`${this.id}: refused`)
    }
    this.submitted.push(job)
    const remoteId = randomUUID()
    this.jobs.set(remoteId, 0)
    return { remoteId }
  }

  async poll(remoteId: string): Promise<PollResult> {
    const polls = this.jobs.get(remoteId)
    if (polls === undefined) throw new TransportError(`${this.id}: unknown job`)
    const next = polls + 1
    this.jobs.set(remoteId, next)
    if (next <= this.holdPolls) return { state: 'running' as RemoteState, progress: next * 20, etaSeconds: 3 }
    return { state: 'done', progress: 100, etaSeconds: 0, videoUrl: '/outputs/x.mp4' }
  }

  async fetch(_remoteId: string, _videoUrl: string | undefined, dest: string): Promise<void> {
    if (this.failFetch > 0) {
      this.failFetch -= 1
      throw new TransportError(`${this.id}: fetch refused`)
    }
    await copyFile(this.#clip, dest)
  }
}

export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)

/** OpenAI Images double: controllable busy, transport failure and audit input. */
export class FakeImage implements ImageBackend {
  readonly id: string
  readonly label: string
  readonly maxConcurrent = 1
  readonly device: string
  readonly capabilities = { maxWidth: 1024, maxHeight: 1024, supportsEdit: true }
  online = true
  busy = 0
  failEdit = 0
  edits: { prompt: string; references: number; names: string[] }[] = []
  active = 0
  peak = 0
  bytes = PNG
  gate?: Promise<void>

  constructor(id: string, device = id) {
    this.id = id
    this.label = id
    this.device = device
  }

  async probe(): Promise<HealthProbe> {
    return this.online ? { ok: true } : { ok: false, reason: '拒连' }
  }

  async health(): Promise<boolean> {
    return this.online
  }

  async generate(): Promise<ImageResult> {
    return { name: 'image.png', mime: 'image/png', bytes: this.bytes }
  }

  async edit(images: ImageResult[], prompt: string, options?: ImageOptions): Promise<ImageResult> {
    this.edits.push({ prompt, references: images.length, names: images.map((image) => image.name) })
    this.active += 1
    this.peak = Math.max(this.peak, this.active)
    try {
      if (this.gate) await this.gate
      if (this.busy > 0) {
        this.busy -= 1
        throw new GpuBusyError(`${this.id}: busy`, 1_000)
      }
      if (this.failEdit > 0) {
        this.failEdit -= 1
        throw new TransportError(`${this.id}: refused`)
      }
      return { name: 'image.png', mime: 'image/png', bytes: this.bytes, seed: options?.seed }
    } finally {
      this.active -= 1
    }
  }
}
/**
 * Same bytes every call, so the suite-wide cache generated by global setup is
 * copied instead of re-encoded. Without it (single-file runs) we generate.
 */
async function fixtureClip(dir: string, name: string, args: string[]): Promise<string> {
  const file = path.join(dir, `${name}-${randomUUID()}.mp4`)
  const shared = process.env.ZING_TEST_CLIP_DIR === undefined ? '' : path.join(process.env.ZING_TEST_CLIP_DIR, `${name}.mp4`)
  if (shared !== '' && existsSync(shared)) {
    await copyFile(shared, file, constants.COPYFILE_FICLONE)
    return file
  }
  await promisify(execFile)('ffmpeg', [...args, file])
  if (shared !== '') {
    const temp = `${shared}.${randomUUID()}`
    await copyFile(file, temp)
    await rename(temp, shared).catch(() => rm(temp, { force: true }))
  }
  return file
}

export function makeClip(dir: string): Promise<string> {
  return fixtureClip(dir, 'gray', ['-y', '-f', 'lavfi', '-i', 'color=c=gray:s=64x64:d=4', '-pix_fmt', 'yuv420p', '-an'])
}

/** Four seconds of grey picture with a 440 Hz tone, like a voiced model clip. */
export function makeAudioClip(dir: string): Promise<string> {
  return fixtureClip(dir, 'voiced', ['-y', '-f', 'lavfi', '-i', 'color=c=gray:s=64x64:d=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'])
}

export interface FakeAgent extends MintAgentModel {
  collates: number
  judges: number
  /** Remaining judge calls that throw like an empty upstream reply. */
  judgeFails: number
  /** Raw bytes every portrait audit received. */
  images: Buffer[]
  /** Text answers appended by tests, consumed one per vote. */
  judgeIssues: string[][]
  /** Kept for tests that still assert the old planning call count. */
  generates: number
  /** Portrait audit answers, consumed one per vote. */
  portraitIssues: string[][]
  imageIssues: string[][]
  /** Structured answers appended by tests; take priority over the strings. */
  imageFindings: AuditFinding[][]
  judgeFindings: AuditFinding[][]
  /** What each clip audit was told and what it saw. */
  judgeCalls: { hasTail?: boolean; hasNose?: boolean; shares: number[] }[]
  imageMimes: string[]
  collatedInputs: CollateInput[]
  moderatedInputs: Parameters<MintAgentModel['moderate']>[0][]
  /** Photo looks the vision call returned, in call order. */
  photoCalls: number
  turnaroundMimes: { portrait: string; image: string }[]
  turnaroundIssues: string[][]
  turnaroundNoses: (boolean | undefined)[]
  /** Owner each model call claimed; `ops` means the caller forgot to pass one. */
  usageSeen(): string[]
  note(userId: string): void
  /** Tests attach this after the harness exists to feed a real ledger. */
  onUsage?: (userId: string) => void
}

/** One fake audit answer shaped like the real structured verdict. */
function voteOf(findings: AuditFinding[], hasTail: boolean, hasNose: boolean, allowBody = false): AuditResult {
  const reports = findings.map((finding) => toReport(finding, hasTail, hasNose, allowBody))
  return {
    issues: findings.filter((_finding, index) => reports[index]!.level === 'block').map((finding) => finding.detail),
    warnings: reports.filter((report) => report.level === 'warn').map((report) => report.text),
    findings,
    votes: [{ ok: reports.every((report) => report.level !== 'block'), issues: findings.map((finding) => finding.detail), warnings: [], findings }],
  }
}

/** Deterministic minting agent; motions are fixed English, as production. */
export function fakeAgent(options: { needsImage?: boolean; badDesign?: boolean; vision?: boolean | 'unavailable'; judgeIssues?: string[][]; judgeFails?: number; imageIssues?: string[][]; skipOnce?: boolean; flaky?: number; usage?: (userId: string) => void; animal?: string; photo?: Partial<PhotoLook> } = {}): FakeAgent {
  const issues = options.judgeIssues ?? []
  const portraitIssues = options.imageIssues ?? []
  const turnaroundIssues: string[][] = []
  const turnaroundNoses: (boolean | undefined)[] = []
  const usage: string[] = []
  const state: FakeAgent = {
    collates: 0,
    judges: 0,
    judgeFails: options.judgeFails ?? 0,
    images: [],
    judgeIssues: issues,
    imageIssues: portraitIssues,
    generates: 0,
    portraitIssues,
    imageFindings: [],
    photoCalls: 0,
    judgeFindings: [],
    judgeCalls: [],
    imageMimes: [],
    collatedInputs: [] as CollateInput[],
    moderatedInputs: [] as Parameters<MintAgentModel['moderate']>[0][],
    turnaroundMimes: [],
    turnaroundIssues,
    turnaroundNoses,
    usageSeen: () => usage,
    note(userId: string): void {
      usage.push(userId)
      state.onUsage?.(userId)
    },
    async collate(input: CollateInput): Promise<Collated> {
      state.note(input.usage.userId)
      state.collatedInputs.push(input)
      const note = typeof input.request.signatureNote === 'string' ? input.request.signatureNote.trim() : ''
      const given = Array.isArray(input.request.actions) ? (input.request.actions as { name: string; motion?: string; durationSec: number }[]) : []
      const actions =
        input.kind === 'character'
          ? []
          : (given.length > 0 ? given : [{ name: '眨眼', durationSec: 3 }]).map((action, index) => ({
              name: action.name,
              durationSec: action.durationSec,
              motion: action.motion ?? `The character blinks softly ${index === 0 ? 'once' : 'again'}.`,
            }))
      return {
        kind: input.kind,
        name: typeof input.request.name === 'string' && input.request.name !== '' ? input.request.name : '小变身',
        description: typeof input.request.description === 'string' ? input.request.description : '',
        actions: options.badDesign ? [] : actions,
        appearance: { animal: options.animal ?? 'fox', colors: ['grey fur'], accessories: [] },
        signature: input.kind === 'character' ? { name: note === '' ? '歪头' : note.replace(/\s+/g, '').slice(0, 6), durationSec: 3, motion: 'The character tilts its head to one side.' } : undefined,
        needsImage: input.kind === 'character' || options.needsImage === true,
        imageReason: '要换外观',
        summary: `我要做的变身是：${actions.map((action) => action.name).join('、') || '新角色'}${input.kind === 'character' ? `；专属动作：${note === '' ? '歪头' : note}（3 秒）` : ''}（${actions.reduce((sum, action) => sum + action.durationSec, 0)} 秒）`,
      }
    },
    async moderate(input): Promise<Verdict> {
      state.note(input.usage.userId)
      state.moderatedInputs.push(input)
      return { ok: true, issues: [] }
    },
    async inspectPhoto(input): Promise<PhotoLook> {
      state.note(input.usage.userId)
      state.photoCalls += 1
      return { animal: 'cat', colors: ['orange tabby fur'], features: [], description: '照片里是一只橘猫', ...options.photo }
    },
    async visionAvailable(): Promise<boolean | 'unavailable'> {
      return options.vision === 'unavailable' ? 'unavailable' : options.vision !== false
    },
    async judge(input): Promise<AuditResult> {
      state.note(input.usage.userId)
      state.judges += 1
      if (state.judgeFails > 0) {
        state.judgeFails -= 1
        throw new Error('ds-depin: an empty reply')
      }
      const findings = state.judgeFindings.shift() ?? (issues.shift() ?? []).map(findingOf)
      state.judgeCalls.push({ hasTail: input.hasTail, hasNose: input.hasNose, shares: input.shares })
      return voteOf(findings, input.hasTail === true, input.hasNose === true, input.allowBody === true)
    },
    async judgeImage(input): Promise<AuditResult> {
      state.note(input.usage.userId)
      state.judges += 1
      state.images.push(input.image)
      state.imageMimes.push(input.mime)
      const findings = state.imageFindings.shift() ?? (portraitIssues.shift() ?? []).map(findingOf)
      return voteOf(findings, input.hasTail === true, input.hasNose === true, input.allowBody === true)
    },
    async judgeTurnaround(input): Promise<AuditResult> {
      state.note(input.usage.userId)
      state.turnaroundNoses.push(input.nose)
      state.turnaroundMimes.push({ portrait: input.portraitMime, image: input.imageMime })
      const findings = (state.turnaroundIssues.shift() ?? []).map(findingOf)
      return voteOf(findings, input.tail, input.nose === true, input.allowBody === true)
    },
  }
  return state
}

/** Waits for a status predicate, for async queue work. */
export async function until(check: () => Promise<boolean> | boolean, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('condition timed out')
}

/** Counter for the default names, so repeated mints never collide. */
let mintNames = 0

export async function mintItem(
  built: BuiltApp,
  cookie: string,
  kind: 'character' | 'transform',
  options: { basePetId?: string; name?: string; actions?: MintAction[]; authorPrice?: number; operator?: string } = {},
): Promise<{ itemId: string; petId?: string }> {
  const name = options.name ?? `${kind === 'character' ? '团子' : '跃起'}${mintNames++}`
  const request = {
    name,
    description: '测试用',
    actions: options.actions ?? (kind === 'transform' ? [{ name: 'jump', durationSec: 3 }] : []),
  }
  const opened = await call(built, "POST", "/api/mint/orders", cookie, {

    kind,
    request,
    ...(options.basePetId ? { basePetId: options.basePetId } : {}),
  })
  expect(opened.statusCode, opened.body).toBe(201)
  const order = opened.json().order as Record<string, unknown>
  const generated = await call(built, "POST", `/api/mint/orders/${order.id}/drafts`, cookie)
  expect(generated.statusCode, generated.body).toBe(202)
  let draftId = generated.json().draftId as string | undefined
  if (!draftId) {
    // Real scheduler: tick until the draft lands.
    await until(async () => {
      await built.genScheduler.tick()
      const detail = (await call(built, 'GET', `/api/mint/orders/${order.id}`, cookie)).json().order as { drafts?: { id: string }[] }
      return (detail.drafts ?? []).length > 0
    }, 15_000)
    const detail = (await call(built, 'GET', `/api/mint/orders/${order.id}`, cookie)).json().order as { drafts?: { id: string }[] }
    draftId = detail.drafts![0]!.id
  }
  expect(await built.genScheduler.drain(15_000)).toBe(true)
  const confirmed = await call(built, 'POST', `/api/mint/orders/${order.id}/confirm`, cookie, { draftId, name })
  expect(confirmed.statusCode, confirmed.body).toBe(200)
  const item = confirmed.json().item as Record<string, unknown>
  if (options.authorPrice !== undefined) {
    const listed = await call(built, 'POST', `/api/mint/items/${item.id}/list`, options.operator ?? cookie, { authorPrice: options.authorPrice })
    expect(listed.statusCode, listed.body).toBe(200)
  }
  const pets = await call(built, "GET", "/api/mint/pets", cookie)
  const pet = ((pets.json().pets as Record<string, unknown>[]) ?? [])[0]
  return { itemId: item.id as string, ...(kind === 'character' && pet ? { petId: pet.id as string } : {}) }
}

export async function cleanup(): Promise<void> {
  for (const built of apps.splice(0)) await built.app.close().catch(() => undefined)
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
}

interface FixtureRole {
  id: string
  name: string
  pending?: boolean
  edition?: number
  price?: number
  /** Omit from index.json while keeping the directory, like a dropped role. */
  unlisted?: boolean
}

async function material(root: string, role: FixtureRole, key = 'idle.mp4', extra: Record<string, unknown> = {}): Promise<void> {
  const folder = path.join(root, role.id)
  await mkdir(folder, { recursive: true })
  await writeFile(path.join(folder, 'portrait.png'), PNG)
  // Registration extracts a poster from the clip, so it must be real video.
  await writeFile(path.join(folder, key), await readFile(await makeClip(folder)))
  await writeFile(
    path.join(folder, 'manifest.json'),
    JSON.stringify({ id: role.id, name: role.name, animal: 'cat', portrait: 'portrait.png', clips: { idle: key }, source: 'test', ...(role.pending ? { pending: true } : {}), ...extra }),
  )
}

function roleIndex(roles: FixtureRole[]): Record<string, unknown> {
  return {
    characters: roles
      .filter((role) => role.unlisted !== true)
      .map((role, order) => ({
        id: role.id,
        name: role.name,
        order,
        ...(role.pending ? { pending: true } : {}),
        ...(role.edition === undefined ? {} : { edition: role.edition }),
        ...(role.price === undefined ? {} : { price: role.price }),
      })),
  }
}

/** Content signature; an edit made after the fixture was written changes it. */
async function materialSignature(dirs: string[]): Promise<string> {
  const digest = createHash('sha256').update(`${FIXTURE_FORMAT}\0`)
  const walk = async (dir: string, rel: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      digest.update(`${rel}:missing\0`)
      return
    }
    for (const entry of entries.sort((left, right) => (left.name < right.name ? -1 : 1))) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(file, `${rel}${entry.name}/`)
      else if (entry.isSymbolicLink()) digest.update(`${rel}${entry.name}:link:${await readlink(file).catch(() => '')}\0`)
      else {
        digest.update(`${rel}${entry.name}:`)
        digest.update(await readFile(file).catch(() => Buffer.from('?')))
        digest.update('\0')
      }
    }
  }
  for (const dir of dirs) await walk(dir, '')
  return digest.digest('hex')
}

/** Writes a default-character material directory; returns the root. */
export async function defaultsFixture(dir: string, roles: FixtureRole[]): Promise<string> {
  const root = path.join(dir, 'defaults')
  await mkdir(root, { recursive: true })
  for (const role of roles) await material(root, role)
  await writeFile(path.join(root, 'index.json'), JSON.stringify(roleIndex(roles)))
  return root
}

/** Writes an official-potion material directory; returns the root. */
export async function potionsFixture(dir: string, potions: FixtureRole[]): Promise<string> {
  const root = path.join(dir, 'potions')
  for (const potion of potions) {
    await material(root, potion, 'shine.mp4', { actions: [{ name: '发光', durationSec: 3, motion: 'glow' }] })
  }
  await writeFile(
    path.join(root, 'index.json'),
    JSON.stringify({
      potions: potions.map((potion, order) => ({
        id: potion.id,
        name: potion.name,
        order,
        ...(potion.pending ? { pending: true } : {}),
        ...(potion.edition === undefined ? {} : { edition: potion.edition }),
        ...(potion.price === undefined ? {} : { price: potion.price }),
      })),
    }),
  )
  return root
}

/** Drives a scheduler by its change events instead of a wall-clock deadline. */
export async function driveUntil(
  scheduler: { tick(): Promise<void>; drain(ms: number): Promise<boolean>; subscribe(listener: () => void): () => void },
  done: () => boolean | Promise<boolean>,
  snapshot: () => Record<string, unknown>,
): Promise<void> {
  let previous = JSON.stringify(snapshot())
  let stale = 0
  for (;;) {
    if (await done()) return
    const { promise: changed, resolve } = Promise.withResolvers<void>()
    const stop = scheduler.subscribe(resolve)
    try {
      await scheduler.tick()
      if (await done()) return
      if (!(await scheduler.drain(0))) {
        await changed
        stale = 0
        previous = JSON.stringify(snapshot())
        continue
      }
    } finally {
      stop()
    }
    const current = JSON.stringify(snapshot())
    stale = current === previous ? stale + 1 : 0
    previous = current
    if (stale >= 2) throw new Error(`no progress: ${current}`)
  }
}
