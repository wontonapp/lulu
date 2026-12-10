import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

import type { Db } from '../../db.js'
import { MAX_QUALITY_REDRAWS } from '../../gen/scheduler.js'
import type { AttemptPlan, AttemptRow, GenScheduler, JobRow } from '../../gen/scheduler.js'
import type { GenFile, MintMedia } from '../../gen/media.js'
import { appearancePrompt, characterPrompt, type AppearanceSlots } from '../../gen/image-prompt.js'
import { HttpError } from '../../tasks.js'
import { AUDIT_RETRY_MS, AUDIT_TRIES, CHARACTER_STATES, MAX_ACTION_MOTION, MINT_EXTRA_CREDITS, USER_TURNAROUND_PROMPT } from '../constants.js'
import { draftFileIds, forgetDrafts } from '../draft-files.js'
import { itemById, parseManifest } from '../items.js'
import { failReuse, settleReuse } from '../pets.js'
import { catOrDog } from '../animal.js'
import { settleAttempt, settleOrphans } from '../recover.js'
import type { CheckResult, MintPipeline, NormalizedRequest, StartResult, StepLog } from '../pipeline.js'
import type { Mint } from '../service.js'
import type { DraftRow, ItemRow, MintFile, MintKind, MintManifest, PetRow, PotionRow } from '../types.js'
import { reportAll, splitReports, type AuditReport } from '../audit-levels.js'
import { checkCollated, type AuditVote, type Collated, type MintAgentModel, type PhotoLook } from './model.js'

function motionFor(action: { name: string; motion?: string }): string {
  if (action.motion) return action.motion.slice(0, MAX_ACTION_MOTION)
  return 'The character makes one small movement in place,'
}

function designHasTail(request: Record<string, unknown>): boolean {
  const appearance = request.appearance as { accessories?: unknown } | undefined
  const text = `${typeof request.description === 'string' ? request.description : ''} ${JSON.stringify(appearance ?? {})}`
  return /尾巴|tail/i.test(text)
}

function designHasNose(request: Record<string, unknown>): boolean {
  const appearance = request.appearance as { animal?: unknown } | undefined
  const text = `${typeof request.description === 'string' ? request.description : ''} ${JSON.stringify(appearance ?? {})}`
  return /鼻|snout|\bnose\b/i.test(text)
}

const SLOT_BANNED = /\b(?:no|not|never|without)\b/gi

function slotSafe(value: string): string {
  return value.toLowerCase().replace(SLOT_BANNED, ' ').replace(/[^a-z0-9 ,.':-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).trim()
}

function photoSlots(look: PhotoLook): string[] {
  const slots: string[] = []
  for (const text of [...look.colors, ...look.features]) {
    const slot = slotSafe(text)
    if (slot !== '' && !slots.includes(slot)) slots.push(slot)
  }
  return slots.slice(0, 4)
}

function slotsOf(request: Record<string, unknown>): AppearanceSlots {
  const appearance = (request.appearance as Partial<AppearanceSlots> | undefined) ?? { animal: '', colors: [], accessories: [] }
  return { animal: appearance.animal ?? '', colors: appearance.colors ?? [], accessories: appearance.accessories ?? [], ...(appearance.background ? { background: appearance.background } : {}) }
}

const STOP: Record<string, true> = Object.fromEntries(['the', 'and', 'with', 'that', 'its', 'into', 'from', 'for', 'very', 'has', 'have', 'are', 'was', 'one', 'two', 'over', 'under', 'above', 'below', 'slightly', 'resting', 'worn'].map((word) => [word, true]))

const ANIMAL_TEMPLATE: Record<string, true> = Object.fromEntries(['small', 'little', 'cute', 'round', 'plush', 'fluffy', 'fuzzy', 'chubby', 'tiny', 'big', 'large', 'pointed', 'head', 'ear', 'ears', 'body', 'tail', 'face', 'faced', 'shape', 'shaped', 'style'].map((word) => [word, true]))
const COLOR_TEMPLATE: Record<string, true> = Object.fromEntries(['pale', 'dark', 'pastel', 'warm', 'cool', 'bright', 'deep', 'soft', 'light', 'fur', 'metal', 'accent', 'accents', 'face', 'belly', 'cheek', 'tip', 'tips', 'shading', 'white'].map((word) => [word, true]))
const ACCESSORY_TEMPLATE: Record<string, true> = Object.fromEntries(['head', 'ear', 'ears', 'neck', 'top', 'side', 'clipped', 'placed', 'perched', 'sitting', 'above', 'below', 'worn', 'resting', 'slightly'].map((word) => [word, true]))
const MOTION_TEMPLATE: Record<string, true> = Object.fromEntries(['character', 'head', 'place', 'gently', 'slowly', 'back', 'once', 'twice', 'softly', 'its', 'in', 'the', 'and'].map((word) => [word, true]))

/** Lowercase words with a light plural fold; Chinese stays as bigrams. */
function words(text: string): Set<string> {
  const out = new Set<string>()
  for (const part of text.toLowerCase().match(/[a-z0-9]+|[\u4e00-\u9fff]+/g) ?? []) {
    if (/^[a-z0-9]+$/.test(part)) {
      const word = part.endsWith('es') && part.length > 4 ? part.slice(0, -2) : part.length > 3 && part.endsWith('s') ? part.slice(0, -1) : part
      if (word.length > 2 && !STOP[word]) out.add(word)
      continue
    }
    if (part.length <= 2) out.add(part)
    else for (let index = 0; index < part.length - 1; index += 1) out.add(part.slice(index, index + 2))
  }
  return out
}

function core(text: string, template: Record<string, true>): Set<string> {
  const set = words(text)
  for (const word in template) set.delete(word)
  return set
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const word of a) if (b.has(word)) shared += 1
  return shared / (a.size + b.size - shared)
}

function keyOf(slots: { animal: string; colors: string | string[]; accessories: string | string[] }): string {
  const list = (value: string | string[]) => (Array.isArray(value) ? value : value.split('\n')).map((part) => part.trim().toLowerCase().replace(/\s+/g, ' ')).filter((part) => part !== '').sort()
  return [slots.animal.trim().toLowerCase().replace(/\s+/g, ' '), ...list(slots.colors), '|', ...list(slots.accessories)].join('|')
}

export class AgentPipeline implements MintPipeline {
  readonly #db: Db
  readonly #media: MintMedia
  readonly #scheduler: GenScheduler
  readonly #agent: MintAgentModel
  readonly #mint: () => Mint
  readonly #tailControlPath?: string
  #tailControl?: Buffer | null

  constructor(input: { db: Db; media: MintMedia; scheduler: GenScheduler; agent: MintAgentModel; mint: () => Mint; tailControl?: string }) {
    this.#db = input.db
    this.#media = input.media
    this.#scheduler = input.scheduler
    this.#agent = input.agent
    this.#mint = input.mint
    this.#tailControlPath = input.tailControl
  }

  #step(orderId: string | null, log: StepLog): void {
    if (orderId === null) return
    const clip = (value: unknown): string => JSON.stringify(value ?? null).slice(0, 8_000)
    this.#db.raw
      .prepare('INSERT INTO mint_order_steps (order_id, step, input, output, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(orderId, log.step, clip(log.input), clip(log.output), Date.now())
  }

  #portrait(pet: PetRow): { fileId: string; path: string } {
    const character = itemById(this.#db, pet.character_id)
    if (!character) throw new HttpError(409, 'conflict', '噜噜对应的角色不在了')
    const clips = JSON.parse(character.clips) as { portrait?: { fileId?: string } }[]
    const fileId = clips[0]?.portrait?.fileId
    const file = fileId ? this.#media.file(fileId) : undefined
    if (!file) throw new HttpError(409, 'conflict', '这只噜噜还没有定妆图')
    return { fileId: file.id, path: file.path }
  }

  #catPortrait(): string {
    const cat = this.#db.raw.prepare("SELECT clips FROM item_definitions WHERE id = 'cat' AND kind = 'character'").get() as { clips: string } | undefined
    const fileId = cat ? (JSON.parse(cat.clips) as { portrait?: { fileId?: string } }[])[0]?.portrait?.fileId : undefined
    if (!fileId || !this.#media.file(fileId)) throw new HttpError(409, 'conflict', 'F0 灰猫的定妆图不在了，铸不了新角色')
    return fileId
  }

  #faceRef?: string
  async #faceReference(): Promise<string> {
    if (this.#faceRef !== undefined) return this.#faceRef
    const cat = this.#media.file(this.#catPortrait())
    if (!cat) throw new HttpError(409, 'conflict', 'F0 灰猫的定妆图不在了，铸不了新角色')
    const face = await this.#media.cropImage(cat, { name: 'face.png', mime: 'image/png' }, { x: 0.367, y: 0.383, width: 0.494, height: 0.446 }).catch(() => cat)
    this.#faceRef = face.id
    return face.id
  }

  async anyBackendOnline(): Promise<boolean> {
    const backends = this.#scheduler.pool.list()
    if (backends.length === 0) return false
    // A just-restarted tunnel must not be missed by the 10 s cache.
    await this.#scheduler.probeNow()
    return backends.some((backend) => this.#scheduler.pool.cachedHealth(backend.id))
  }

  async imageBackendOnline(): Promise<boolean> {
    const backends = this.#scheduler.imagePool.list()
    if (backends.length === 0) return false
    await this.#scheduler.probeNow()
    return backends.some((backend) => this.#scheduler.imagePool.cachedHealth(backend.id))
  }

  async #photoLook(photo: string, usage: { userId: string }): Promise<PhotoLook> {
    const file = this.#media.file(photo)
    if (!file) throw new HttpError(409, 'conflict', '照片不在了，换一张')
    if (!file.mime.startsWith('image/')) throw new HttpError(400, 'invalid_input', '照片要是一张图片，换一张')
    const vision = await this.#agent.visionAvailable()
    if (vision === 'unavailable') throw new HttpError(502, 'vision_unavailable', '看图没跑完（上游出错），稍后再试', { retry: true })
    if (!vision) throw new HttpError(503, 'vision_not_connected', '平台模型看不了图，先不带照片')
    const look = await this.#agent.inspectPhoto({ photo: await this.#media.read(file), mime: file.mime, usage })
    if (look.animal === 'other') {
      const said = look.description.trim().replace(/[。.!！]\s*$/, '')
      throw new HttpError(400, 'invalid_input', `${said || '照片里没认出猫还是狗'}，换一张`)
    }
    if (photoSlots(look).length === 0) throw new HttpError(400, 'invalid_input', '照片里看不清毛色，换一张')
    return look
  }

  #photoFile(request: Record<string, unknown>): string | undefined {
    const photo = request.photo
    if (typeof photo !== 'string') return undefined
    if (!this.#media.file(photo)) throw new HttpError(409, 'conflict', '照片不在了，换一张')
    return photo
  }

  async offlineReasons(kinds: Array<'video' | 'image'>): Promise<string[]> {
    return this.#scheduler
      .backendRows()
      .filter((row) => kinds.includes(row.kind) && !row.online)
      .map((row) => {
        const last = row.lastOnlineAt === null ? '，本次启动后没连上过' : `，最后在线 ${new Date(row.lastOnlineAt).toLocaleString('zh-CN', { hour12: false })}`
        return `${row.label}：${row.reason ?? '连不上'}${last}`
      })
  }

  precheckDraft(order: { kind: MintKind; base_pet_id: string | null }): void {
    if (order.kind === 'character') {
      this.#catPortrait()
      return
    }
    if (!order.base_pet_id) throw new HttpError(409, 'conflict', '变身没有底下的噜噜')
    const pet = this.#db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(order.base_pet_id) as unknown as PetRow | undefined
    if (!pet) throw new HttpError(409, 'conflict', '底下的噜噜不在了')
    if (pet.status !== 'active') throw new HttpError(409, 'frozen', '底下的噜噜已被冻结')
    this.#portrait(pet)
  }

  async normalize(kind: MintKind, request: Record<string, unknown>, context: { pet?: PetRow; usage: { userId: string } }): Promise<NormalizedRequest> {
    const pet = context?.pet
    const collate = async (feedback?: string): Promise<Collated> => checkCollated(
      await this.#agent.collate({
        usage: context.usage,
        kind,
        request,
        ...(feedback === undefined ? {} : { feedback }),
        ...(pet
          ? {
              pet: {
                name: pet.name,
                animal: (itemById(this.#db, pet.character_id) ? parseManifest(itemById(this.#db, pet.character_id)!).attributes.animal : null) ?? null,
                colors: [],
                accessories: [],
              },
            }
          : {}),
      }),
      kind,
    )
    // Small format misses are repairable; the model gets the reason once more.
    let collated: Collated
    let feedback: string | undefined
    for (let round = 0; ; round += 1) {
      try {
        collated = await collate(feedback)
        break
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (round >= 2 || !(error instanceof HttpError && error.code === 'invalid_input')) throw error
        feedback = message
      }
    }
    const photo = kind === 'character' && typeof request.photo === 'string' ? request.photo : undefined
    if (photo !== undefined) {
      const look = await this.#photoLook(photo, context.usage)
      collated.appearance.animal = look.animal
      collated.appearance.colors = photoSlots(look)
      if (look.description.trim() !== '') collated.description = [collated.description.trim(), look.description.trim()].filter((line) => line !== '').join('\n')
    }
    if (kind === 'transform' && pet) {
      const character = itemById(this.#db, pet.character_id)
      if (character) {
        const attributes = parseManifest(character).attributes
        collated.appearance.animal ||= attributes.animal ?? ''
        if (collated.appearance.colors.length === 0 && attributes.color) collated.appearance.colors.push(attributes.color)
      }
    }
    const normalized: Record<string, unknown> = {
      name: collated.name,
      description: collated.description,
      actions: collated.actions,
      appearance: collated.appearance,
      ...(collated.signature ? { signature: collated.signature } : {}),
      ...(collated.needsImage ? { imageReason: collated.imageReason } : {}),
      ...(photo === undefined ? {} : { photo }),
      ...(kind === 'character' && typeof request.signatureNote === 'string' && request.signatureNote.trim() !== '' ? { signatureNote: request.signatureNote.trim() } : {}),
    }
    const steps: StepLog[] = [{ step: 'collate', input: request, output: collated }]
    return { request: normalized, summary: collated.summary, needsImage: collated.needsImage, steps }
  }

  #slotsOf(row: ItemRow): { animal: string; colors: string; accessories: string } {
    const attributes = parseManifest(row).attributes
    return { animal: attributes.animal ?? '', colors: attributes.colors ?? '', accessories: attributes.accessories ?? '' }
  }

  #candidates(kind: MintKind): ItemRow[] {
    return this.#db.raw
      .prepare("SELECT * FROM item_definitions WHERE kind = ? AND status = 'active' ORDER BY created_at DESC")
      .all(kind) as unknown as ItemRow[]
  }

  #changesLook(row: ItemRow): boolean {
    return row.manifest.includes('"imageReason"')
  }

  /** Structured comparison only: no picture and no model call. */
  async similarOrders(kind: MintKind, request: Record<string, unknown>, _usage: { userId: string }): Promise<ItemRow[]> {
    const appearance = (request.appearance ?? {}) as { animal?: unknown; colors?: unknown; accessories?: unknown }
    const ours = {
      animal: typeof appearance.animal === 'string' ? appearance.animal : '',
      colors: Array.isArray(appearance.colors) ? appearance.colors.map(String) : [],
      accessories: Array.isArray(appearance.accessories) ? appearance.accessories.map(String) : [],
      description: typeof request.description === 'string' ? request.description : '',
    }
    if (catOrDog(request)) return []
    const rows = this.#candidates(kind)
    if (kind === 'transform') {
      const action = (Array.isArray(request.actions) ? request.actions[0] : undefined) as { motion?: string; durationSec?: number } | undefined
      if (!action) return []
      const changesLook = request.imageReason !== undefined
      const motion = core(action.motion ?? '', MOTION_TEMPLATE)
      const subject = core(ours.animal, ANIMAL_TEMPLATE)
      const exact = rows.filter((row) => {
        const other = parseManifest(row).actions[0]
        return other?.durationSec === action.durationSec && other?.motion === action.motion && this.#changesLook(row) === changesLook
      })
      if (exact.length > 0) return exact.slice(0, 3)
      return rows
        .map((row) => {
          const other = parseManifest(row).actions[0]
          const otherMotion = core(other?.motion ?? '', MOTION_TEMPLATE)
          const otherSubject = core(this.#slotsOf(row).animal, ANIMAL_TEMPLATE)
          return {
            row,
            motion: similarity(motion, otherMotion),
            subject: similarity(subject, otherSubject),
            description: similarity(words(ours.description), words(parseManifest(row).description)),
          }
        })
        .filter(({ row, motion, subject }) => {
          const other = parseManifest(row).actions[0]
          return other?.durationSec === action.durationSec &&
            this.#changesLook(row) === changesLook &&
            motion >= 0.5 &&
            subject >= 0.6
        })
        .sort((a, b) => b.motion + b.subject + b.description - (a.motion + a.subject + a.description))
        .slice(0, 3)
        .map(({ row }) => row)
    }
    if (ours.animal === '') return []
    const oursKey = keyOf(ours)
    const exact = rows.filter((row) => keyOf(this.#slotsOf(row)) === oursKey)
    if (exact.length > 0) return exact.slice(0, 3)
    const subject = core(ours.animal, ANIMAL_TEMPLATE)
    const colors = core(ours.colors.join(' '), COLOR_TEMPLATE)
    const accessories = core(ours.accessories.join(' '), ACCESSORY_TEMPLATE)
    return rows
      .map((row) => {
        const other = this.#slotsOf(row)
        const otherSubject = core(other.animal, ANIMAL_TEMPLATE)
        const otherColors = core(other.colors, COLOR_TEMPLATE)
        const otherAccessories = core(other.accessories, ACCESSORY_TEMPLATE)
        return {
          row,
          subject: similarity(subject, otherSubject),
          colors: similarity(colors, otherColors),
          accessories: similarity(accessories, otherAccessories),
          description: similarity(words(ours.description), words(parseManifest(row).description)),
        }
      })
      .filter(({ subject, colors, accessories }) => subject >= 0.6 && colors >= 0.5 && accessories >= 0.5)
      .sort((a, b) => b.subject + b.colors + b.accessories + b.description - (a.subject + a.colors + a.accessories + a.description))
      .slice(0, 3)
      .map(({ row }) => row)
  }

  async checkText(request: Record<string, unknown>, raw: Record<string, unknown> | undefined, usage: { userId: string }): Promise<CheckResult & { steps: StepLog[] }> {
    const verdict = await this.#agent.moderate({
      usage,
      name: typeof request.name === 'string' ? request.name : '',
      description: typeof request.description === 'string' ? request.description : '',
      actions: [
        ...(Array.isArray(request.actions) ? (request.actions as { name: string; motion: string; durationSec: number }[]) : []),
        ...(request.signature && typeof request.signature === 'object' ? [request.signature as { name: string; motion: string; durationSec: number }] : []),
      ],
      appearance: (request.appearance as { animal: string; colors: string[]; accessories: string[] } | undefined) ?? { animal: '', colors: [], accessories: [] },
      ...(raw ? { raw } : {}),
    })
    return { ...verdict, steps: [{ step: 'text_check', input: request, output: verdict }] }
  }

  #actions(request: Record<string, unknown>): { name: string; motion?: string; durationSec: number }[] {
    return Array.isArray(request.actions) ? (request.actions as { name: string; motion?: string; durationSec: number }[]) : []
  }

  #userCharacter(characterId: string): boolean {
    return itemById(this.#db, characterId)?.creator_id !== 'platform'
  }

  #videoActions(request: Record<string, unknown>, pet: PetRow, refFrom?: number, allowBody = this.#userCharacter(pet.character_id)): AttemptPlan['actions'] {
    return this.#actions(request).map((action) => ({
      name: action.name,
      motion: motionFor(action),
      tail: 'once' as const,
      hasTail: designHasTail(request),
      hasNose: designHasNose(request),
      ...(allowBody ? { allowBody: true as const } : {}),
      durationSec: action.durationSec,
      petId: pet.id,
      ...(refFrom === undefined ? {} : { refFrom }),
    }))
  }

  #plan(pet: PetRow, request: Record<string, unknown>): AttemptPlan {
    return { portraitFile: this.#portrait(pet).fileId, actions: this.#videoActions(request, pet) }
  }

  async #characterPlan(request: Record<string, unknown>): Promise<AttemptPlan> {
    const reference = this.#catPortrait()
    const face = await this.#faceReference()
    const photo = this.#photoFile(request)
    const idle = CHARACTER_STATES[0]
    return {
      portraitFile: reference,
      actions: [
        { name: '定妆图', motion: characterPrompt(slotsOf(request), designHasTail(request), photo !== undefined), tail: 'once' as const, hasTail: designHasTail(request), hasNose: designHasNose(request), allowBody: true, durationSec: 0, petId: '', kind: 'image', refFile: reference, refExtraFile: face, ...(photo === undefined ? {} : { refPhoto: photo }), audit: true, auditKind: 'portrait' },
        { name: '多角度图', motion: USER_TURNAROUND_PROMPT, tail: 'once' as const, hasTail: designHasTail(request), hasNose: designHasNose(request), allowBody: true, durationSec: 0, petId: '', kind: 'image', refFrom: 0, audit: true, auditKind: 'turnaround' },
        // Display only: the idle clip starts as soon as the portrait lands, and a
        // failed turnaround sheet never cancels it.
        { name: idle.label, motion: idle.motion, tail: 'loop' as const, hasTail: designHasTail(request), hasNose: designHasNose(request), allowBody: true, durationSec: idle.durationSec, petId: '', refFrom: 0, state: idle.key }
      ],
    }
  }

  #appearancePlan(pet: PetRow, request: Record<string, unknown>): AttemptPlan {
    const portrait = this.#portrait(pet)
    return {
      portraitFile: portrait.fileId,
      actions: [
        { name: '定妆图', motion: appearancePrompt(slotsOf(request)), tail: 'once' as const, hasTail: designHasTail(request), hasNose: designHasNose(request), ...(this.#userCharacter(pet.character_id) ? { allowBody: true as const } : {}), durationSec: 0, petId: pet.id, kind: 'image', refFile: portrait.fileId, audit: true, auditKind: 'portrait' },
        ...this.#videoActions(request, pet, 0),
      ],
    }
  }

  async startDraft(input: { orderId: string; userId: string; kind: MintKind; request: Record<string, unknown>; attempt: number; charged?: { bound: number; tradable: number } }): Promise<StartResult> {
    const order = this.#db.raw.prepare('SELECT base_pet_id, user_id FROM mint_orders WHERE id = ?').get(input.orderId) as
      | { base_pet_id: string | null; user_id: string }
      | undefined
    if (!order) throw new HttpError(409, 'conflict', '单子不在了')
    let plan: AttemptPlan
    if (input.kind === 'character') {
      if (!(await this.imageBackendOnline())) throw new HttpError(503, 'image_backend_not_connected', '生图还没接上，先别铸新角色')
      plan = await this.#characterPlan(input.request)
    } else {
      if (!order.base_pet_id) throw new HttpError(409, 'conflict', '变身没有底下的噜噜')
      const pet = this.#db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(order.base_pet_id) as unknown as PetRow | undefined
      if (!pet) throw new HttpError(409, 'conflict', '底下的噜噜不在了')
      const needsImage = input.request.imageReason !== undefined
      if (needsImage && !(await this.imageBackendOnline())) throw new HttpError(503, 'image_backend_not_connected', '生图还没接上，先做纯动作的变身')
      plan = needsImage ? this.#appearancePlan(pet, input.request) : this.#plan(pet, input.request)
    }
    const attempt = this.#scheduler.createAttempt({ orderId: input.orderId, userId: input.userId, ordinal: input.attempt, plan, charged: input.charged })
    void this.#run(attempt, input.orderId)
    return {}
  }

  resumeAttempt(attemptId: string): void {
    this.#scheduler.resume(attemptId)
  }

  async startDrink(input: { pet: PetRow; potion: PotionRow; manifest: MintManifest; reuseId?: string }): Promise<StartResult> {
    const plan = { ...this.#plan(input.pet, { actions: input.manifest.actions }), ...(input.reuseId ? { reuseId: input.reuseId } : {}) }
    const attempt = this.#scheduler.createAttempt({ potionId: input.potion.id, userId: input.pet.owner_id, ordinal: 1, plan })
    void this.#run(attempt, null)
    return {}
  }

  async backgroundStates(input: { itemId: string; userId: string; signature: { name: string; motion: string; durationSec: number } }): Promise<void> {
    const item = itemById(this.#db, input.itemId)
    if (!item) return
    const clips = JSON.parse(item.clips) as { portrait?: { fileId?: string } }[]
    const portraitFile = clips[0]?.portrait?.fileId
    if (!portraitFile) return
    const working = CHARACTER_STATES[1]
    const allowBody = item.creator_id !== 'platform'
    const plan: AttemptPlan = {
      portraitFile,
      itemId: input.itemId,
      actions: [
        { name: working.label, motion: working.motion, tail: 'loop' as const, durationSec: working.durationSec, petId: '', refFile: portraitFile, state: working.key, ...(allowBody ? { allowBody: true as const } : {}) },
        { name: input.signature.name, motion: input.signature.motion, tail: 'once' as const, durationSec: input.signature.durationSec, petId: '', refFile: portraitFile, state: 'signature', ...(allowBody ? { allowBody: true as const } : {}) },
      ],
    }
    const attempt = this.#scheduler.createAttempt({ userId: input.userId, ordinal: 1, plan })
    this.#scheduler.enqueueMissing(attempt.id)
    this.#db.raw.prepare('UPDATE mint_attempts SET planned = 1 WHERE id = ?').run(attempt.id)
  }

  #liveState(itemId: string, key: string): boolean {
    const live = this.#db.raw.prepare("SELECT plan FROM mint_attempts WHERE state IN ('running', 'assembling')").all() as unknown as { plan: string }[]
    return live.some((row) => {
      const plan = JSON.parse(row.plan) as AttemptPlan
      return plan.itemId === itemId && plan.actions.some((action) => action.state === key)
    })
  }

  async retryState(input: { itemId: string; userId: string; key: string }): Promise<void> {
    const item = itemById(this.#db, input.itemId)
    if (!item) throw new HttpError(404, 'not_found', '作品不存在')
    if (item.kind !== 'character') throw new HttpError(409, 'conflict', '只有角色有状态片')
    if (item.status === 'frozen') throw new HttpError(409, 'frozen', '作品被冻住了')
    const clips = JSON.parse(item.clips) as { portrait?: { fileId?: string }; states?: Record<string, unknown> }[]
    const container = clips[0]
    const raw = container?.states?.[input.key]
    if (!container || raw === null || typeof raw !== 'object') throw new HttpError(404, 'not_found', '没有这个状态')
    const state = raw as { label?: string; pending?: boolean; failed?: boolean; motion?: string; durationSec?: number; tail?: string }
    if (state.pending !== true && state.failed !== true) throw new HttpError(409, 'conflict', '这段已经拍好了')
    const portraitFile = container.portrait?.fileId
    if (!portraitFile) throw new HttpError(409, 'conflict', '定妆图没了，拍不了')
    if (this.#liveState(input.itemId, input.key)) throw new HttpError(409, 'conflict', '这段正在拍，等它出片')
    // Older items did not store the motion; pending states carry it since then.
    const manifest = parseManifest(item)
    const allowBody = item.creator_id !== 'platform'
    const fallback = input.key === 'working' ? CHARACTER_STATES[1] : undefined
    const plan: AttemptPlan = {
      portraitFile,
      itemId: input.itemId,
      actions: [
        {
          name: state.label ?? manifest.signature?.name ?? input.key,
          motion: state.motion ?? fallback?.motion ?? 'The character moves slightly in place.',
          tail: state.tail === 'once' ? 'once' : 'loop',
          durationSec: state.durationSec ?? fallback?.durationSec ?? manifest.signature?.durationSec ?? 4,
          petId: '',
          refFile: portraitFile,
          state: input.key,
          ...(allowBody ? { allowBody: true as const } : {}),
        },
      ],
    }
    const attempt = this.#scheduler.createAttempt({ userId: input.userId, ordinal: 1, plan })
    this.#scheduler.enqueueMissing(attempt.id)
    this.#db.raw.prepare('UPDATE mint_attempts SET planned = 1 WHERE id = ?').run(attempt.id)
    // The page has to see it shooting again; a crash resumes through recover().
    const action = plan.actions[0]!
    container.states![input.key] = { name: `${input.key}.mp4`, label: action.name, motion: action.motion, durationSec: action.durationSec, tail: action.tail, pending: true }
    this.#db.raw.prepare('UPDATE item_definitions SET clips = ? WHERE id = ?').run(JSON.stringify(clips), input.itemId)
    this.#scheduler.notify()
  }

  async #run(attempt: AttemptRow, orderId: string | null): Promise<void> {
    const plan = this.#scheduler.plan(attempt)
    this.#db.raw.prepare('UPDATE mint_attempts SET planned = 1 WHERE id = ?').run(attempt.id)
    // An order abandoned while the plan was being built owns no queue slot.
    if (orderId !== null) {
      const order = this.#db.raw.prepare('SELECT status FROM mint_orders WHERE id = ?').get(orderId) as { status: string } | undefined
      if (order?.status === 'abandoned') this.#db.raw.prepare("UPDATE gen_jobs SET state = 'cancelled' WHERE attempt_id = ? AND state = 'queued'").run(attempt.id)
    }
    this.#step(orderId, {
      step: 'generate',
      input: { attempt: attempt.ordinal, actions: plan.actions.length },
      output: { jobs: this.#scheduler.jobs(attempt.id).length },
    })
  }

  async checkOutput(files: MintFile[], usage: { userId: string }, attemptId?: string): Promise<CheckResult> {
    return this.#check(files, attemptId === undefined ? undefined : this.#scheduler.attempt(attemptId), usage.userId)
  }

  async #control(): Promise<Buffer | undefined> {
    if (this.#tailControl !== undefined) return this.#tailControl ?? undefined
    try {
      this.#tailControl = this.#tailControlPath ? await readFile(this.#tailControlPath) : null
    } catch {
      this.#tailControl = null
    }
    return this.#tailControl ?? undefined
  }

  async #audit<T>(work: () => Promise<T>): Promise<{ value: T } | { error: string }> {
    let last = '审核没跑完'
    for (let attempt = 0; attempt < AUDIT_TRIES; attempt += 1) {
      try {
        return { value: await work() }
      } catch (error) {
        last = error instanceof Error ? error.message : String(error)
        if (attempt + 1 < AUDIT_TRIES) await delay(AUDIT_RETRY_MS * (attempt + 1))
      }
    }
    return { error: last }
  }

  async #check(files: MintFile[], attempt: AttemptRow | undefined, userId: string): Promise<CheckResult> {
    const videos = files.filter((file) => file.kind !== 'image')
    if (videos.length === 0) return { ok: false, issues: ['没有产出短片'], vision: true }
    const vision = await this.#agent.visionAvailable()
    if (vision === 'unavailable') {
      return { ok: false, issues: ['画面审核暂时不可用（上游出错），可以稍后重试审核'], vision: true, upstream: '审核模型暂时不可用' }
    }
    if (!vision) return { ok: true, issues: ['平台模型不能看图，草稿未审核'], vision: false }
    const upstreams: string[] = []
    const reports: AuditReport[] = []
    const missing: AuditReport[] = []
    const blocked: { jobId: string; detail: string }[] = []
    const votes: { segment: number; votes: AuditVote[] }[] = []
    const jobs = attempt ? this.#scheduler.jobs(attempt.id).filter((job) => job.kind === 'video' && job.run === attempt.run) : []
    if (attempt) {
      for (const image of this.#scheduler.jobs(attempt.id).filter((job) => job.kind === 'image' && job.run === attempt.run && job.state === 'done' && job.audit_result !== null)) {
        const past = JSON.parse(image.audit_result!) as { reports?: AuditReport[]; upstream?: string }
        if (past.upstream !== undefined) upstreams.push(`${image.action_name}：${past.upstream}`)
        for (const report of past.reports ?? []) {
          if (report.level !== 'warn') continue
          reports.push({ ...report, text: `${image.action_name}：${report.text}` })
        }
      }
    }
    let upstream: string | undefined = upstreams.length === 0 ? undefined : upstreams.join('；')
    // The portrait is the red baseline: a red scarf is not a mouth.
    const plan = attempt ? this.#scheduler.plan(attempt) : undefined
    const referenceId = attempt
      ? (() => {
          const action = plan!.actions.find((one) => one.kind !== 'image' && one.refFrom !== undefined) ?? plan!.actions.find((one) => one.refFile !== undefined)
          const index = action?.refFrom
          return (index === undefined ? action?.refFile : this.#scheduler.jobs(attempt.id).find((one) => one.action_index === index && one.run === attempt.run)?.file_id) ?? plan!.portraitFile
        })()
      : undefined
    const reference = referenceId === undefined ? undefined : this.#media.file(referenceId)
    const baseShare = reference === undefined ? 0 : (await this.#media.redShares([await this.#media.read(reference)]))[0] ?? 0
    for (const [index, file] of videos.entries()) {
      const planAction = attempt ? this.#scheduler.plan(attempt).actions.find((action) => action.name === (file.action ?? file.name)) : undefined
      const job = jobs.find((one) => one.file_id !== null && one.file_id === file.fileId)
      const stored = file.fileId ? this.#media.file(file.fileId) : undefined
      if (!stored) {
        missing.push({ code: 'other', level: 'block', text: `第 ${index + 1} 段文件丢了`, raw: `第 ${index + 1} 段文件丢了` })
        continue
      }
      // An unchanged clip keeps its last verdict; only a re-drawn file is re-judged.
      let judgedReports: AuditReport[] | undefined
      if (job?.audit_result) {
        const past = JSON.parse(job.audit_result) as { fileId?: string; reports?: AuditReport[]; votes?: AuditVote[] }
        if (past.fileId === file.fileId && past.reports) {
          judgedReports = past.reports
          if (past.votes) votes.push({ segment: index + 1, votes: past.votes })
        }
      }
      if (judgedReports === undefined) {
        const frames = await this.#media.frames(stored.path, file.durationSec ?? 3)
        const [sheet, rawShares, control] = await Promise.all([this.#media.contactSheet(frames), this.#media.redShares(frames), this.#control()])
        const shares = rawShares.map((share) => Math.round((share - baseShare) * 100) / 100)
        const judged = await this.#audit(() =>
          this.#agent.judge({ sheet, action: file.action ?? file.name, shares, ...(control ? { control } : {}), hasTail: planAction?.hasTail === true, hasNose: planAction?.hasNose === true, allowBody: planAction?.allowBody === true, usage: { userId } }),
        )
        if ('error' in judged) {
          upstream ??= `第 ${index + 1} 段：${judged.error}`
          continue
        }
        judgedReports = reportAll(judged.value.findings, planAction?.hasTail === true, planAction?.hasNose === true, planAction?.allowBody === true).map((report) => ({
          ...report,
          text: `第 ${index + 1} 段：${report.text}`,
        }))
        votes.push({ segment: index + 1, votes: judged.value.votes })
        if (job && file.fileId) this.#db.raw.prepare('UPDATE gen_jobs SET audit_result = ? WHERE id = ?').run(JSON.stringify({ fileId: file.fileId, reports: judgedReports, votes: judged.value.votes }), job.id)
      }
      reports.push(...judgedReports)
      const blockedHere = judgedReports.filter((report) => report.level === 'block')
      if (job && blockedHere.length > 0) {
        blocked.push({ jobId: job.id, detail: blockedHere.map((report) => report.text.replace(/^第 \d+ 段：/, '')).join('；') })
      }
    }
    const split = splitReports([...missing, ...reports])
    if (upstream !== undefined) split.issues.unshift('画面审核没跑完（上游出错），可以重试审核')
    return { ok: upstream === undefined && split.issues.length === 0, ...split, vision: true, blocked, votes, ...(upstream === undefined ? {} : { upstream }) }
  }

  async imageCheck(job: JobRow, fileId: string): Promise<CheckResult> {
    const attempt = this.#scheduler.attempt(job.attempt_id)
    const started = job.started_at ?? Date.now()
    const stored = this.#media.file(fileId)
    let verdict: CheckResult
    if (job.audit === 0 || !stored) {
      verdict = { ok: stored !== undefined, issues: stored ? [] : ['定妆图文件丢了'], vision: true }
    } else {
      const vision = await this.#agent.visionAvailable()
      if (vision === 'unavailable') verdict = { ok: false, issues: ['图片审核暂时不可用（上游出错），可以稍后重试审核'], vision: true, upstream: '审核模型暂时不可用' }
      else if (!vision) verdict = { ok: true, issues: ['平台模型不能看图，定妆图未审核'], vision: false }
      else verdict = await this.#judgeImage(job, stored, attempt)
    }
    this.#step(attempt?.order_id ?? null, {
      step: 'image',
      input: { attempt: attempt?.ordinal, action: job.action_name, prompt: job.prompt, backend: job.backend_id, seed: job.seed },
      output: { ...verdict, fileId, ms: Date.now() - started },
    })
    return verdict
  }

  async #judgeImage(job: JobRow, stored: GenFile, attempt: AttemptRow | undefined): Promise<CheckResult> {
    let verdict: CheckResult
    {
      const bytes = await this.#media.read(stored)
      const orderUser = job.order_id ? (this.#db.raw.prepare('SELECT user_id FROM mint_orders WHERE id = ?').get(job.order_id) as { user_id: string } | undefined)?.user_id : undefined
      const userId = orderUser ?? attempt?.user_id
      const usage = userId === undefined ? undefined : { userId }
      const action = attempt ? this.#scheduler.plan(attempt).actions[job.action_index] : undefined
      if (action?.auditKind === 'turnaround') {
        const portraitJob = this.#scheduler.jobs(job.attempt_id).find((one) => one.action_index === 0 && one.run === job.run)
        const portrait = portraitJob?.file_id ? this.#media.file(portraitJob.file_id) : undefined
        if (!portrait) {
          verdict = { ok: false, issues: ['定妆图文件丢了'], vision: true }
        } else {
          const portraitBytes = await this.#media.read(portrait)
          const judged = await this.#audit(() =>
            this.#agent.judgeTurnaround({ image: bytes, imageMime: stored.mime, portrait: portraitBytes, portraitMime: portrait.mime, tail: action.hasTail === true, nose: action.hasNose === true, allowBody: action.allowBody === true, usage: usage! }),
          )
          if ('error' in judged) verdict = { ok: false, issues: [`多角度图审核没跑完（上游出错）：${judged.error}`], vision: true, upstream: judged.error }
          else {
            const split = splitReports(reportAll(judged.value.findings, action.hasTail === true, action.hasNose === true, action.allowBody === true))
            verdict = { ok: split.issues.length === 0, ...split, vision: true, retryLimit: 2, votes: [{ segment: 1, votes: judged.value.votes }] }
          }
        }
      } else {
        const judged = await this.#audit(() =>
          this.#agent.judgeImage({ image: bytes, mime: stored.mime, tail: action?.hasTail === true, nose: action?.hasNose === true, hasTail: action?.hasTail === true, hasNose: action?.hasNose === true, allowBody: action?.allowBody === true, usage: usage! }),
        )
        if ('error' in judged) verdict = { ok: false, issues: [`定妆图审核没跑完（上游出错）：${judged.error}`], vision: true, upstream: judged.error }
        else {
          // The prompt and the classifier agree: a designed tail is only a note.
          const split = splitReports(reportAll(judged.value.findings, action?.hasTail === true, action?.hasNose === true, action?.allowBody === true))
          verdict = { ok: split.issues.length === 0, ...split, vision: true, retryLimit: 3, votes: [{ segment: 1, votes: judged.value.votes }] }
        }
      }
    }
    return verdict
  }

  /** Draft clips appear as they land; state clips wait for the attempt audit. */
  async jobDone(job: JobRow): Promise<void> {
    if (job.state !== 'done' || job.file_id === null || job.cover_file_id === null) return
    const attempt = this.#scheduler.attempt(job.attempt_id)
    if (!attempt) return
    if (this.#scheduler.plan(attempt).itemId) return
    this.#scheduler.notify()
  }

  #publishState(itemId: string, key: string, label: string, job: JobRow): void {
    const item = itemById(this.#db, itemId)
    if (!item) return
    const clips = JSON.parse(item.clips) as { states?: Record<string, Record<string, unknown>> }[]
    const container = clips[0]
    if (!container) return
    container.states ??= {}
    container.states[key] = {
      name: `${key}.mp4`,
      label,
      fileId: job.file_id,
      url: `/api/mint/media/${job.file_id}`,
      poster: `/api/mint/media/${job.cover_file_id}`,
    }
    // The media route serves a file once it belongs to a settled item.
    for (const id of [job.file_id, job.preview_file_id, job.cover_file_id]) {
      if (id !== null) this.#db.raw.prepare('UPDATE gen_files SET item_id = ? WHERE id = ?').run(itemId, id)
    }
    this.#db.raw.prepare('UPDATE item_definitions SET clips = ? WHERE id = ?').run(JSON.stringify(clips), itemId)
    this.#scheduler.notify()
  }

  #markStateFailed(itemId: string, key: string, label: string, detail: string): void {
    const item = itemById(this.#db, itemId)
    if (!item) return
    const clips = JSON.parse(item.clips) as { states?: Record<string, Record<string, unknown>> }[]
    const container = clips[0]
    if (!container) return
    container.states ??= {}
    container.states[key] = { name: `${key}.mp4`, label, failed: true, error: detail }
    this.#db.raw.prepare('UPDATE item_definitions SET clips = ? WHERE id = ?').run(JSON.stringify(clips), itemId)
    this.#scheduler.notify()
  }

  async findSimilar(): Promise<{ similarTo: string[]; embedding: number[] | null }> {
    return { similarTo: [], embedding: null }
  }

  #filesFromJobs(jobs: JobRow[], keepFailed = false, skip?: Set<string>): MintFile[] {
    const rows = jobs
      .filter((job) => !skip?.has(job.id))
      .filter((job) => (keepFailed || job.state === 'done') && job.file_id && job.preview_file_id && job.cover_file_id)
      .map((job) => {
        const clean = this.#media.file(job.file_id!)!
        const preview = this.#media.file(job.preview_file_id!)!
        const cover = this.#media.file(job.cover_file_id!)!
        const detail = job.detail_file_id === null ? undefined : this.#media.file(job.detail_file_id)
        const small = job.small_file_id === null ? undefined : this.#media.file(job.small_file_id)
        const previewSmall = job.preview_small_file_id === null ? undefined : this.#media.file(job.preview_small_file_id)
        if (job.kind === 'image') {
          return {
            name: job.action_name === '多角度图' ? 'turnaround.png' : 'portrait.png',
            sha256: clean.sha256,
            bytes: clean.bytes,
            fileId: clean.id,
            previewFileId: preview.id,
            coverFileId: cover.id,
            ...(detail ? { detailFileId: detail.id } : {}),
            ...(small ? { smallFileId: small.id } : {}),
            ...(previewSmall ? { previewSmallFileId: previewSmall.id } : {}),
            kind: 'image' as const,
          }
        }
        return {
          name: `${job.action_index + 1}.mp4`,
          sha256: clean.sha256,
          bytes: clean.bytes,
          fileId: clean.id,
          previewFileId: preview.id,
          coverFileId: cover.id,
          durationSec: job.duration_sec,
          action: job.action_name,
        }
      })
    const still = keepFailed ? jobs.find((job) => job.frame_thumb_file_id !== null)?.frame_thumb_file_id : null
    const thumb = still === null || still === undefined ? undefined : this.#media.file(still)
    const thumbs: MintFile[] = thumb === undefined ? [] : [{ name: thumb.name, sha256: thumb.sha256, bytes: thumb.bytes, fileId: thumb.id, previewFileId: thumb.id, coverFileId: thumb.id, kind: 'image' as const }]
    return [...thumbs, ...rows]
  }

  #retry(attempt: AttemptRow): void {
    this.#step(attempt.order_id, { step: 'retry', input: { run: attempt.run }, output: '自动重来一次' })
    this.#db.raw.prepare("UPDATE mint_attempts SET run = 2, state = 'running', check_result = NULL WHERE id = ?").run(attempt.id)
    this.#scheduler.enqueueMissing(attempt.id)
  }

  /**
   * Re-queues only the segments whose audit blocked, with a new seed. Each
   * segment has its own audit re-draw; the whole version also shares a budget.
   */
  async #requeueBlocked(attempt: AttemptRow, blocked: { jobId: string; detail: string }[]): Promise<number> {
    let requeued = 0
    for (const { jobId, detail } of blocked) {
      const job = this.#scheduler.jobs(attempt.id).find((one) => one.id === jobId)
      if (!job) continue
      if (await this.#scheduler.requeueQuality(job, `这一段没过，换种子重画：${detail}`)) requeued += 1
    }
    return requeued
  }

  #orderSettled(orderId: string | null): void {
    if (orderId === null) return
    this.#db.raw.prepare("UPDATE mint_orders SET status = 'review' WHERE id = ? AND status = 'drafting'").run(orderId)
  }

  #refundUncounted(attempt: AttemptRow): void {
    if (attempt.order_id === null) return
    const mint = this.#mint()
    mint.db.raw.prepare('UPDATE mint_orders SET attempts = MAX(attempts - 1, 0) WHERE id = ?').run(attempt.order_id)
    if (attempt.charged === 1) {
      const bound = attempt.charged_bound
      const tradable = attempt.charged_tradable || (bound === 0 ? MINT_EXTRA_CREDITS : 0)
      mint.credits.refundExtra(randomUUID(), attempt.user_id, bound, tradable, attempt.order_id, Date.now())
      mint.db.raw.prepare('UPDATE mint_attempts SET charged = 0, charged_bound = 0, charged_tradable = 0 WHERE id = ?').run(attempt.id)
    }
  }

  #insertDraft(attempt: AttemptRow, files: MintFile[], check: CheckResult, similar: string[] = []): string {
    this.#orderSettled(attempt.order_id)
    const existing = this.#db.raw.prepare('SELECT * FROM mint_drafts WHERE attempt_id = ?').get(attempt.id) as DraftRow | undefined
    if (existing) {
      // A retry replaced every clip: the old draft must not be confirmable.
      forgetDrafts(this.#db, [existing], new Set(draftFileIds(files)))
      this.#db.raw.prepare('UPDATE mint_drafts SET files = ?, check_result = ?, similar_to = ? WHERE id = ?').run(JSON.stringify(files), JSON.stringify(check), JSON.stringify(similar), existing.id)
      for (const file of files) {
        for (const fileId of [file.fileId, file.previewFileId, file.coverFileId, file.detailFileId, file.smallFileId, file.previewSmallFileId]) {
          if (typeof fileId === 'string') this.#db.raw.prepare('UPDATE gen_files SET draft_id = ? WHERE id = ?').run(existing.id, fileId)
        }
      }
      this.#db.raw.prepare("UPDATE mint_attempts SET state = 'done', result_files = ?, finished_at = ? WHERE id = ?").run(JSON.stringify(files), Date.now(), attempt.id)
      return existing.id
    }
    if (check.upstream !== undefined) this.#refundUncounted(attempt)
    const id = randomUUID()
    const at = Date.now()
    this.#db.raw
      .prepare('INSERT INTO mint_drafts (id, order_id, files, check_result, similar_to, attempt_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, attempt.order_id, JSON.stringify(files), JSON.stringify(check), JSON.stringify(similar), attempt.id, at)
    for (const file of files) {
      for (const fileId of [file.fileId, file.previewFileId, file.coverFileId, file.detailFileId, file.smallFileId, file.previewSmallFileId]) {
        if (typeof fileId === 'string') this.#db.raw.prepare('UPDATE gen_files SET draft_id = ? WHERE id = ?').run(id, fileId)
      }
    }
    this.#db.raw.prepare("UPDATE mint_attempts SET state = 'done', result_files = ?, finished_at = ? WHERE id = ?").run(JSON.stringify(files), at, attempt.id)
    if (attempt.order_id) {
      this.#db.addNotification({
        id: randomUUID(),
        userId: attempt.user_id,
        kind: 'mint_draft',
        target: { type: 'mint_order', orderId: attempt.order_id },
        title: '变身草稿好了',
        body: check.upstream === undefined ? '打开铸造单看草稿，满意就确认铸造。' : '画面审核没跑完，可以打开铸造单重试审核，或直接确认这一版。',
      })
    }
    return id
  }

  #applyDrink(attempt: AttemptRow, files: MintFile[]): boolean {
    const mint = this.#mint()
    if (!attempt.potion_id) return false
    const petId = this.#scheduler.plan(attempt).actions[0]?.petId
    if (!petId) return false
    let applied = false
    const reuseId = this.#scheduler.plan(attempt).reuseId
    mint.tx(() => {
      const potion = mint.db.raw.prepare('SELECT * FROM potions WHERE id = ?').get(attempt.potion_id!) as unknown as PotionRow | undefined
      if (!potion || potion.status !== 'generating') return
      const transform = itemById(mint.db, potion.transform_id)
      if (!transform || transform.status === 'frozen') return
      const pet = mint.db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(petId) as unknown as PetRow | undefined
      if (!pet || pet.status !== 'active') return
      const at = Date.now()
      mint.db.raw.prepare("UPDATE potions SET status = 'used', used_on_pet = ?, used_at = ? WHERE id = ?").run(petId, at, potion.id)
      mint.db.raw
        .prepare('INSERT INTO pet_transforms (id, pet_id, transform_id, potion_id, clips, public, reuse_id, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)')
        .run(randomUUID(), petId, transform.id, potion.id, JSON.stringify(files), reuseId ?? null, at)
      mint.ledger.append(at, { definitionId: transform.id, petId, potionId: potion.id, type: 'drink', to: attempt.user_id })
      applied = true
    })
    if (applied && reuseId) settleReuse(mint, reuseId, files)
    if (!applied) {
      mint.db.raw
        .prepare("UPDATE mint_attempts SET state = 'failed', error_category = 'conflict', error = ?, finished_at = ? WHERE id = ?")
        .run('药水、噜噜或变身刚刚变了，这次喝不成', Date.now(), attempt.id)
      return false
    }
    mint.db.raw.prepare("UPDATE mint_attempts SET state = 'done', result_files = ?, finished_at = ? WHERE id = ?").run(JSON.stringify(files), Date.now(), attempt.id)
    mint.db.addNotification({
      id: randomUUID(),
      userId: attempt.user_id,
      kind: 'potion_done',
      target: { type: 'pet', petId },
      title: '变身喝好了',
      body: '这只噜噜多了一段新片子，点开就能看。',
    })
    return true
  }

  #orderStatus(orderId: string | null): string | undefined {
    if (orderId === null) return undefined
    return (this.#db.raw.prepare('SELECT status FROM mint_orders WHERE id = ?').get(orderId) as { status: string } | undefined)?.status
  }

  #orderClosed(attempt: AttemptRow): boolean {
    const status = this.#orderStatus(attempt.order_id)
    if (status !== 'abandoned' && status !== 'minted') return false
    for (const job of this.#scheduler.jobs(attempt.id)) {
      for (const column of ['file_id', 'preview_file_id', 'cover_file_id', 'detail_file_id', 'small_file_id', 'preview_small_file_id']) {
        const fileId = job[column as keyof JobRow] as string | null
        if (fileId === null) continue
        const file = this.#media.file(fileId)
        // A draft or item keeps its own copy even when this attempt is stale.
        if (file && file.item_id === null && file.draft_id === null) void this.#media.forget(file).catch(() => undefined)
        this.#db.raw.prepare(`UPDATE gen_jobs SET ${column} = NULL WHERE id = ?`).run(job.id)
      }
    }
    this.#db.raw.prepare("UPDATE gen_jobs SET state = 'cancelled' WHERE attempt_id = ? AND state = 'queued'").run(attempt.id)
    this.#db.raw.prepare("UPDATE mint_attempts SET state = 'done', finished_at = ? WHERE id = ?").run(Date.now(), attempt.id)
    return true
  }

  async #finishStates(attempt: AttemptRow): Promise<void> {
    const plan = this.#scheduler.plan(attempt)
    const itemId = plan.itemId!
    const jobs = this.#scheduler.jobs(attempt.id).filter((job) => job.state !== 'cancelled' && job.run === attempt.run)
    let check: CheckResult
    try {
      check = await this.#check(this.#filesFromJobs(jobs), attempt, attempt.user_id)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      check = { ok: false, issues: [`状态片审核没跑完（上游出错）：${message}`], vision: true, upstream: message }
    }
    this.#step(null, { step: 'output_check', input: { run: attempt.run, files: jobs.map((job) => job.action_name) }, output: check })
    this.#db.raw.prepare('UPDATE mint_attempts SET check_result = ? WHERE id = ?').run(JSON.stringify(check), attempt.id)
    const requeued = check.blocked === undefined ? 0 : await this.#requeueBlocked(attempt, check.blocked)
    if (requeued > 0) {
      this.#step(null, { step: 'retry_segment', input: { run: attempt.run }, output: `换种子重画 ${requeued} 段` })
      this.#db.raw.prepare("UPDATE mint_attempts SET state = 'running', check_result = NULL WHERE id = ?").run(attempt.id)
      return
    }
    const blocked = new Map((check.blocked ?? []).map((one) => [one.jobId, one.detail]))
    const failures: string[] = []
    for (const job of jobs) {
      const key = plan.actions[job.action_index]?.state
      if (!key) continue
      const lost = job.error ?? blocked.get(job.id) ?? check.upstream
      const problem = job.state === 'done' && job.file_id !== null && job.cover_file_id !== null ? blocked.get(job.id) ?? check.upstream : (lost ?? '这段没出成')
      if (problem === undefined) this.#publishState(itemId, key, job.action_name, job)
      else {
        const detail = problem.slice(0, 500)
        failures.push(`${job.action_name}：${detail}`)
        this.#markStateFailed(itemId, key, job.action_name, detail)
      }
    }
    const failed = failures.length > 0
    this.#db.raw
      .prepare("UPDATE mint_attempts SET state = ?, error_category = ?, error = ?, finished_at = ? WHERE id = ?")
      .run(failed ? 'failed' : 'done', failed ? (check.upstream === undefined ? 'image_audit' : 'audit_unavailable') : null, failed ? failures.join('；').slice(0, 500) : null, Date.now(), attempt.id)
    if (failed) {
      const pet = this.#db.raw.prepare("SELECT id FROM pets WHERE owner_id = ? AND character_id = ? ORDER BY status = 'active' DESC, created_at LIMIT 1").get(attempt.user_id, itemId) as { id: string } | undefined
      this.#db.addNotification({
        id: randomUUID(),
        userId: attempt.user_id,
        kind: 'mint_states',
        target: pet ? { type: 'pet', petId: pet.id } : { type: 'pets' },
        title: '有几个状态没出成',
        body: `${failures.join('；').slice(0, 160)}。到噜噜页可以重拍。`,
      })
    }
  }

  async finish(attemptId: string): Promise<void> {
    const attempt = this.#scheduler.attempt(attemptId)
    if (!attempt || attempt.state !== 'assembling') return
    if (this.#scheduler.plan(attempt).itemId) {
      await this.#finishStates(attempt)
      return
    }
    if (this.#orderClosed(attempt)) return
    const plan = this.#scheduler.plan(attempt)
    // The turnaround sheet is display only: its failure neither fails the
    // version nor keeps a rejected sheet in the draft.
    const optional = (job: JobRow): boolean => plan.actions[job.action_index]?.auditKind === 'turnaround'
    const jobs = this.#scheduler.jobs(attemptId).filter((job) => job.state !== 'cancelled' && job.run === attempt.run)
    const held = jobs.filter((job) => job.state === 'failed' && plan.actions[job.action_index]?.auditKind === 'portrait' && job.error_category === 'portrait_release')
    const failed = jobs.filter((job) => job.state === 'failed' && !optional(job) && !held.includes(job))
    const skipped = new Set(jobs.filter((job) => job.state !== 'done' && optional(job)).map((job) => job.id))
    const files = this.#filesFromJobs(jobs)

    if (held.length > 0) {
      // The portrait used up its re-draws: park the version until the owner
      // either waves this picture through or starts another version.
      const reports = held.flatMap((job) => {
        if (job.audit_result === null) return []
        return (JSON.parse(job.audit_result) as { reports?: AuditReport[] }).reports ?? []
      })
      const split = splitReports(reports)
      for (const job of held) {
        if (job.frame_thumb_file_id === null) continue
        const thumb = this.#media.file(job.frame_thumb_file_id)
        if (thumb) await this.#media.forget(thumb)
        this.#db.raw.prepare('UPDATE gen_jobs SET frame_thumb_file_id = NULL WHERE id = ?').run(job.id)
      }
      const kept = this.#filesFromJobs(jobs, true, skipped)
      this.#insertDraft(attempt, kept, { ok: false, ...split, vision: true, release: 'portrait' })
      return
    }

    if (failed.length > 0) {
      const why = failed.map((job) => job.error ?? job.error_category ?? '失败').join('；')
      const transport = failed.every((job) => job.error_category === 'backend_unavailable')
      // The gate and the audit already spent their one re-roll per segment.
      const quality = failed.every((job) => job.error_category === 'image_audit' || job.error_category === 'frame_off' || job.error_category === 'portrait_release')
      if (attempt.run === 1 && !transport && !quality) {
        this.#retry(attempt)
        return
      }
      // A partial run is not a usable draft: the clip count would not match
      // the manifest. Keep it on the order as a failed version, then fail.
      if (!attempt.potion_id) {
        const reports = failed.flatMap((job) => {
          if (job.audit_result === null) return []
          const past = JSON.parse(job.audit_result) as { reports?: AuditReport[] }
          return past.reports ?? []
        })
        const split = reports.length > 0 ? splitReports(reports) : { issues: [why], warnings: [], reports: [] }
        this.#insertDraft(attempt, this.#filesFromJobs(jobs, true, skipped), { ok: false, ...split, vision: true })
      }
      this.#db.raw
        .prepare("UPDATE mint_attempts SET state = 'failed', error_category = ?, error = ?, finished_at = ? WHERE id = ?")
        .run(failed[0]!.error_category ?? 'generator_failed', why.slice(0, 500), Date.now(), attempt.id)
      this.#orderSettled(attempt.order_id)
      if (attempt.potion_id) this.#potionReturned(attempt)
      return
    }

    let check: CheckResult
    let orderRow: { user_id: string; request: string } | undefined
    try {
      orderRow = attempt.order_id === null ? undefined : (this.#db.raw.prepare('SELECT user_id, request FROM mint_orders WHERE id = ?').get(attempt.order_id) as { user_id: string; request: string } | undefined)
      const orderUser = orderRow?.user_id
      check = await this.#check(files, attempt, orderUser ?? attempt.user_id)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      check = { ok: false, issues: ['画面审核没跑完（上游出错），可以重试审核'], vision: true, upstream: message }
    }
    this.#step(attempt.order_id, { step: 'output_check', input: { run: attempt.run, files: files.map((file) => file.name) }, output: check })
    // Vision takes seconds; the user may have abandoned or confirmed meanwhile.
    if (this.#orderClosed(attempt)) return
    this.#db.raw.prepare('UPDATE mint_attempts SET check_result = ? WHERE id = ?').run(JSON.stringify(check), attempt.id)
    let issueText = check.issues.join('；')
    if (check.upstream !== undefined) {
      // The clips are fine; only the audit could not run. Do not burn the
      // user's attempt, and do not regenerate clips that already exist.
      if (attempt.potion_id) {
        this.#db.raw
          .prepare("UPDATE mint_attempts SET state = 'failed', error_category = 'audit_unavailable', error = ?, finished_at = ? WHERE id = ?")
          .run(`${issueText}：${check.upstream}`.slice(0, 500), Date.now(), attempt.id)
        this.#potionReturned(attempt)
        return
      }
      this.#insertDraft(attempt, files, check)
      return
    }
    if (!check.ok) {
      const requeued = await this.#requeueBlocked(attempt, check.blocked ?? [])
      if (requeued > 0) {
        this.#step(attempt.order_id, { step: 'retry_segment', input: { run: attempt.run }, output: `换种子重画 ${requeued} 段` })
        this.#db.raw.prepare("UPDATE mint_attempts SET state = 'running', check_result = NULL WHERE id = ?").run(attempt.id)
        return
      }
      if ((check.blocked?.length ?? 0) > 0 && this.#scheduler.qualityUsed(attempt.id) >= MAX_QUALITY_REDRAWS) {
        check.issues.push(`本版后台重画到上限（${MAX_QUALITY_REDRAWS} 次），剩下的段不再重画`)
        issueText = check.issues.join('；')
      }
    }
    // Nothing left to re-roll: a run-wide retry only helps when the audit gave
    // no per-segment report (nothing was produced, or vision is off).
    if (!check.ok && attempt.run === 1 && !(check.reports ?? []).some((report) => report.level === 'block')) {
      this.#retry(attempt)
      return
    }
    if (attempt.potion_id) {
      if (check.ok && this.#applyDrink(attempt, files)) return
      if (check.ok) {
        this.#potionReturned(attempt)
        return
      }
      {
        this.#db.raw
          .prepare("UPDATE mint_attempts SET state = 'failed', error_category = 'generator_failed', error = ?, finished_at = ? WHERE id = ?")
          .run(issueText.slice(0, 500), Date.now(), attempt.id)
        this.#potionReturned(attempt)
      }
      return
    }
    this.#insertDraft(attempt, files, check)
  }

  settleOrphans(): void {
    settleOrphans(this.#mint(), this.#media)
  }

  aborted(attemptId: string): void {
    const attempt = this.#scheduler.attempt(attemptId)
    if (!attempt) return
    const mint = this.#mint()
    settleAttempt(mint, this.#media, attempt, '收尾没跑完')
    mint.db.raw.prepare("UPDATE mint_orders SET status = 'review' WHERE id = ? AND status = 'drafting'").run(attempt.order_id ?? '')
    if (attempt.potion_id) this.#potionReturned(attempt)
  }

  #potionReturned(attempt: AttemptRow): void {
    const mint = this.#mint()
    mint.db.raw.prepare("UPDATE potions SET status = 'unused', used_on_pet = NULL, used_at = NULL WHERE id = ? AND status = 'generating'").run(attempt.potion_id!)
    const reuseId = this.#scheduler.plan(attempt).reuseId
    if (reuseId) failReuse(mint, reuseId, { potionId: attempt.potion_id!, userId: attempt.user_id })
    mint.db.addNotification({
      id: randomUUID(),
      userId: attempt.user_id,
      kind: 'potion_failed',
      target: { type: 'potions' },
      title: '变身没喝成',
      body: '药水还在背包里，可以稍后再试。',
    })
  }
}
