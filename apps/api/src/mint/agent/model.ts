import { randomUUID } from 'node:crypto'

import { generateText, stepCountIs, tool, type UserContent } from 'ai'
import { z } from 'zod'

import type { ApiConfig } from '../../config.js'
import { modelFor, type ChatTarget } from '../../magpie.js'
import type { ModelService } from '../../models/service.js'
import type { UsageLedger } from '../../usage.js'
import { HttpError } from '../../tasks.js'
import { findingOf, reportAll, type AuditFinding } from '../audit-levels.js'
import { bannedSlotWord, slotText } from '../../gen/image-prompt.js'
import { bannedWord, MAX_MOTION_CHARS, stripTail } from '../../gen/prompt.js'
import { AGENT_MAX_TOKENS, AUDIT_MAX_TOKENS, MAX_ACTION_SEC, MIN_ACTION_SEC } from '../constants.js'
import { AUDIT_CODES_LINE, COLLATE_SYSTEM, PHOTO_SYSTEM, PORTRAIT_SYSTEM, SIMILAR_IMAGE_SYSTEM, SIMILAR_TEXT_SYSTEM, TEXT_SYSTEM, VISION_QUESTIONS, VISION_SYSTEM } from './prompts.js'

export interface CollatedAction {
  name: string
  motion: string
  durationSec: number
}

/** Whose model usage this is; every call must name the owner. */
export interface UsageRef {
  userId: string
  scope?: `friend:${string}` | `group:${string}`
}

export interface CollateInput {
  kind: 'character' | 'transform'
  request: Record<string, unknown>
  /** Why the previous answer was rejected, so the model can fix it. */
  feedback?: string
  pet?: { name: string; animal: string | null; colors: string[]; accessories: string[] }
  usage: UsageRef
}

export interface Collated {
  kind: 'character' | 'transform'
  name: string
  description: string
  actions: CollatedAction[]
  /** Character-only special action the user confirms in the summary. */
  signature?: CollatedAction
  appearance: { animal: string; colors: string[]; accessories: string[]; background?: string }
  needsImage: boolean
  imageReason: string
  summary: string
}

export interface Verdict {
  ok: boolean
  issues: string[]
}

/** A picture audit answer: codes and severities instead of free sentences. */
export interface AuditVerdict {
  ok: boolean
  issues: AuditFinding[]
}

/** One audit vote; a verdict is blocked when it lists block findings. */
export interface AuditVote {
  ok: boolean
  issues: string[]
  /** Warn-level sentences this vote saw. */
  warnings: string[]
  /** Structured form of `issues`, kept for the log. */
  findings?: AuditFinding[]
}

export interface AuditResult {
  issues: string[]
  warnings: string[]
  /** Every finding of every vote, also when the verdict passes. */
  findings: AuditFinding[]
  votes: AuditVote[]
}

/** What one look at an owner's photo yields; `other` is neither cat nor dog. */
export interface PhotoLook {
  animal: 'cat' | 'dog' | 'other'
  /** Coat colour and marking phrases, English, ready for the appearance slots. */
  colors: string[]
  /** Distinctive marks not covered by the coat, same slot style. */
  features: string[]
  /** One Chinese sentence for the design description. */
  description: string
}

/** The model side of the pipeline; tests swap in a deterministic double. */
export interface MintAgentModel {
  collate(input: CollateInput): Promise<Collated>
  moderate(input: { name: string; description: string; actions: CollatedAction[]; appearance: Collated['appearance']; usage: UsageRef }): Promise<Verdict>
  /** `unavailable` means the probe itself failed, not that the model cannot see. */
  visionAvailable(): Promise<boolean | 'unavailable'>
  judge(input: { sheet: Buffer; control?: Buffer; action: string; shares: number[]; hasTail?: boolean; hasNose?: boolean; usage: UsageRef }): Promise<AuditResult>
  judgeImage(input: { image: Buffer; mime: string; tail?: boolean; nose?: boolean; hasTail?: boolean; hasNose?: boolean; usage: UsageRef }): Promise<AuditResult>
  /** Same design? Text compares slot/action JSON, vision compares two portraits. */
  sameDesign(input: { kind: 'character' | 'transform'; ours: string; candidate: string; usage: UsageRef }): Promise<boolean>
  samePortrait(input: { ours: Buffer; candidate: Buffer; usage: UsageRef }): Promise<boolean>
  /** Reads an owner's photo: species plus the coat and marks to copy. */
  inspectPhoto(input: { photo: Buffer; mime: string; usage: UsageRef }): Promise<PhotoLook>
  judgeTurnaround(input: { image: Buffer; imageMime: string; portrait: Buffer; portraitMime: string; tail: boolean; nose?: boolean; usage: UsageRef }): Promise<AuditResult>
}

const RED_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)

const designSchema = z.object({
  kind: z.enum(['character', 'transform']),
  name: z.string(),
  description: z.string(),
  appearance: z.object({ animal: z.string(), colors: z.array(z.string()), accessories: z.array(z.string()), background: z.string().optional() }),
  actions: z.array(z.object({ name: z.string(), motion: z.string(), durationSec: z.number() })),
  signature: z.object({ name: z.string(), motion: z.string(), durationSec: z.number() }).optional(),
  needsImage: z.boolean(),
  imageReason: z.string().optional(),
  summary: z.string(),
})

const verdictSchema = z.object({ ok: z.boolean(), issues: z.array(z.string()) })
const auditSchema = z.object({
  ok: z.boolean(),
  issues: z.array(z.object({ code: z.string(), severity: z.string(), detail: z.string() })),
})
const photoSchema = z.object({
  animal: z.enum(['cat', 'dog', 'other']),
  colors: z.array(z.string()),
  features: z.array(z.string()),
  description: z.string(),
})

/** Validates the pieces the agent can get wrong; throws a user-facing reason. */
export function checkCollated(raw: Collated, kind: 'character' | 'transform'): Collated {
  const bad = (message: string): never => {
    throw new HttpError(400, 'invalid_input', message)
  }
  if (raw.kind !== kind) bad('kind 被改了')
  const checkMotion = (action: CollatedAction, minSec: number, maxSec: number): void => {
    if (action.name.trim() === '' || action.name.length > 20) bad('动作名要不空且不超过二十字')
    if (!Number.isInteger(action.durationSec) || action.durationSec < minSec || action.durationSec > maxSec) {
      bad(`动作时长要是 ${minSec}–${maxSec} 秒的整数`)
    }
    const motion = stripTail(action.motion.trim().replace(/\s+/g, ' '))
    if (motion.length === 0 || motion.length > MAX_MOTION_CHARS) bad('motion 要 1–300 字符')
    if (!/^[A-Za-z0-9 ,.'\-:;!/()]+$/.test(motion)) bad('motion 只许英文、数字和常见标点')
    if (!/^The character\b/.test(motion)) bad('motion 要以 The character 开头')
    if (!/[.!?]$/.test(motion)) bad('motion 要以句号结尾')
    const hit = bannedWord(motion)
    if (hit !== undefined) bad(`motion 里不要写 ${hit} 这个词（写了画面里会长出来）`)
    action.motion = motion
  }
  if (kind === 'character') {
    if (raw.actions.length > 0) raw.actions = []
    if (!raw.signature) bad('新角色要提一个特色动作')
    checkMotion(raw.signature!, MIN_ACTION_SEC, MAX_ACTION_SEC)
  } else {
    if (raw.actions.length !== 1) bad('变身恰好一个动作（一瓶药水就是一段片子）')
    for (const action of raw.actions) checkMotion(action, MIN_ACTION_SEC, MAX_ACTION_SEC)
  }
  if (raw.needsImage) {
    // These go verbatim into the image prompt; a Chinese slot draws nonsense.
    try {
      slotText(raw.appearance.animal, 'animal')
      if (raw.appearance.colors.length === 0) throw new Error('外观槽位 colors 空着')
      raw.appearance.colors.forEach((color, index) => slotText(color, `colors[${index}]`))
      raw.appearance.accessories.forEach((item, index) => slotText(item, `accessories[${index}]`))
      if (raw.appearance.background) slotText(raw.appearance.background, 'background')
      const hit = bannedSlotWord(raw.appearance)
      if (hit !== undefined) bad(`外观里不要写 ${hit} 这个词（写了画面里会长出来）`)
    } catch (error) {
      bad(error instanceof Error ? error.message : String(error))
    }
  }
  const base = raw.summary.trim() || '照这个做。'
  raw.summary = kind === 'character' && raw.signature && !base.includes(raw.signature.name) ? `${base}；特色动作：${raw.signature.name}（${raw.signature.durationSec} 秒）` : base
  return raw
}

const ALLOWANCE = {
  tail: '设计里有尾巴，可以有一条尾巴；设计里没写尾巴就不许有。',
  nose: '设计里明确要了鼻子（例如猪鼻子），有一个鼻子算合格；其它五官仍然不许有。',
}

function allowance(tail: boolean, nose: boolean): string {
  const lines = [tail ? ALLOWANCE.tail : '', nose ? ALLOWANCE.nose : ''].filter((line) => line !== '')
  return lines.join('\n')
}

export class MagpieMintAgent implements MintAgentModel {
  readonly #config: ApiConfig
  readonly #usage: UsageLedger
  readonly #models: () => ModelService | undefined
  #vision?: Promise<boolean>

  constructor(config: ApiConfig, usage: UsageLedger, models: () => ModelService | undefined = () => undefined) {
    this.#config = config
    this.#usage = usage
    this.#models = models
  }

  /** Design and audit always use the platform model, even for a user who picked one. */
  #model(): ChatTarget {
    // The getter is only called after the app has built its services.
    return modelFor({ config: this.#config, models: this.#models() }, undefined, 'mint')
  }

  async #toolCall<T>(input: {
    system: string
    prompt: string | UserContent
    name: string
    description: string
    schema: z.ZodType<T>
    maxSteps?: number
    maxTokens?: number
    timeoutMs?: number
    usage: UsageRef
  }): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const calls: T[] = []
      const result = await generateText({
        model: this.#model().languageModel,
        system: input.system,
        messages: [
          {
            role: 'user',
            content:
              typeof input.prompt === 'string' && attempt > 0 ? `${input.prompt}\n\n上一次没调用工具，这次必须调用 ${input.name}。` : input.prompt,
          },
        ],
        tools: {
          [input.name]: tool({
            description: input.description,
            inputSchema: input.schema,
            execute: async (args) => {
              calls.push(args as T)
              return 'ok'
            },
          }),
        },
        toolChoice: 'required',
        stopWhen: stepCountIs(input.maxSteps ?? 3),
        maxOutputTokens: input.maxTokens ?? 2_000,
        maxRetries: 1,
        reasoning: this.#config.modelReasoning,
        abortSignal: AbortSignal.timeout(input.timeoutMs ?? this.#config.modelTimeoutMs),
      })
      const promptText = typeof input.prompt === 'string' ? input.prompt : input.prompt.map((part) => (part.type === 'text' ? part.text : '')).join('')
      const usage = result.totalUsage
      const reported = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) > 0
      const owner = input.usage.userId
      if (owner === '') throw new Error(`模型调用 ${input.name} 没带用量归属用户`)
      this.#usage.record({
        userId: owner,
        purpose: 'task',
        source: 'platform',
        inputTokens: reported ? usage.inputTokens ?? 0 : Math.ceil((input.system.length + promptText.length) / 2.5) + 300,
        cachedInputTokens: usage.inputTokenDetails?.cacheReadTokens ?? 0,
        outputTokens: reported ? usage.outputTokens ?? 0 : Math.ceil(result.text.length / 2.5),
        estimated: !reported,
      })
      if (calls.length > 0) return calls[calls.length - 1]!
    }
    throw new Error(`模型没有调用 ${input.name}`)
  }

  /**
   * Two votes run together; a split on "any block-level finding" calls a third.
   * Each vote is classified with the same levels as the draft; only a majority
   * of blocking votes blocks, and only majority reasons are shown.
   */
  async #vote(run: () => Promise<AuditVerdict>, fallback: string, hasTail: boolean, hasNose: boolean, total = 2): Promise<AuditResult> {
    const once = async (): Promise<AuditVote & { findings: AuditFinding[] }> => {
      const verdict = await run()
      // Findings are kept even when the vote passes, for the log and the page.
      const findings = verdict.issues.length > 0 ? verdict.issues : verdict.ok ? [] : [findingOf(fallback)]
      const reports = reportAll(findings, hasTail, hasNose)
      return {
        ok: reports.every((report) => report.level !== 'block'),
        issues: findings.map((finding) => finding.detail),
        warnings: reports.filter((report) => report.level === 'warn').map((report) => report.text),
        findings,
      }
    }
    const votes = total <= 1 ? [await once()] : await Promise.all([once(), once()])
    if (votes.length === 2 && votes[0]!.ok !== votes[1]!.ok) votes.push(await once())
    const blocked = votes.filter((vote) => !vote.ok)
    const ok = blocked.length * 2 < votes.length
    const issues = ok ? [] : [...new Set(blocked.flatMap((vote) => reportAll(vote.findings, hasTail, hasNose).filter((report) => report.level === 'block').map((report) => report.text)))]
    const warnings = [...new Set(votes.flatMap((vote) => vote.warnings))].filter((text) => votes.filter((vote) => vote.warnings.includes(text)).length * 2 >= votes.length)
    const findings = votes.flatMap((vote) => vote.findings)
    return { issues, warnings, findings, votes }
  }

  async collate(input: CollateInput): Promise<Collated> {
    const lines = [
      `kind: ${input.kind}`,
      `用户的话：${typeof input.request.description === 'string' ? input.request.description : ''}`,
      `用户填的名字：${typeof input.request.name === 'string' ? input.request.name : '（空）'}`,
    ]
    if (input.pet) {
      lines.push(`底宠物：${input.pet.name}，动物 ${input.pet.animal ?? '未知'}，颜色 ${input.pet.colors.join('、') || '未知'}，配饰 ${input.pet.accessories.join('、') || '无'}`)
    }
    const feedback = input.feedback ?? ''
    return this.#toolCall<Collated>({
      system: feedback === '' ? COLLATE_SYSTEM : `${COLLATE_SYSTEM}\n上次没通过：${feedback}。按这条重写。`,
      prompt: lines.join('\n'),
      name: 'save_design',
      usage: input.usage,
      description: '保存整理后的铸造单',
      schema: designSchema as unknown as z.ZodType<Collated>,
      maxTokens: AGENT_MAX_TOKENS,
    })
  }

  async moderate(input: { name: string; description: string; actions: CollatedAction[]; appearance: Collated['appearance']; raw?: Record<string, unknown>; usage: UsageRef }): Promise<Verdict> {
    // Everything untrusted sits inside JSON fields; the raw sentence and the
    // English motions are both checked, not only the collated names.
    const text = JSON.stringify({
      userSaid: typeof input.raw?.description === 'string' ? input.raw.description : '',
      userName: typeof input.raw?.name === 'string' ? input.raw.name : '',
      design: {
        name: input.name,
        description: input.description,
        appearance: input.appearance,
        actions: input.actions.map((action) => ({ name: action.name, motion: action.motion })),
      },
    })
    return this.#toolCall<Verdict>({
      system: TEXT_SYSTEM,
      prompt: text,
      name: 'save_verdict',
      usage: input.usage,
      description: '保存文字审核结论',
      schema: verdictSchema as unknown as z.ZodType<Verdict>,
      maxTokens: AUDIT_MAX_TOKENS,
    })
  }


  /**
   * One real vision request. A definitive answer (either way) is cached for the
   * process; a transport or gateway failure is not, so one blip does not turn
   * vision off until restart.
   */
  async visionAvailable(): Promise<boolean | 'unavailable'> {
    if (this.#vision) return this.#vision
    let result
    try {
      result = await generateText({
        model: this.#model().languageModel,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: '这张图是什么颜色？只回颜色两个字。' },
              { type: 'file', mediaType: 'image/png', data: { type: 'data', data: RED_PNG } },
            ],
          },
        ],
        maxOutputTokens: 16,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(20_000),
      })
    } catch {
      // Not cached: a blip must not turn vision off for the rest of the process.
      return 'unavailable'
    }
    const ok = /红|red/i.test(result.text)
    this.#vision = Promise.resolve(ok)
    return ok
  }

  async judge(input: { sheet: Buffer; control?: Buffer; action: string; shares: number[]; hasTail?: boolean; hasNose?: boolean; votes?: number; usage: UsageRef }): Promise<AuditResult> {
    return this.#vote(
      () =>
        this.#toolCall<AuditVerdict>({
          system: `${VISION_SYSTEM}\n${allowance(input.hasTail === true, input.hasNose === true)}`,
          prompt: [
            { type: 'text' as const, text: `动作：${input.action}。各格比定妆图多出的红色像素占比（%）：${input.shares.map((share, index) => `${index + 1}: ${share}`).join('，')}。${VISION_QUESTIONS}` },
            ...(input.control ? [{ type: 'text' as const, text: '对照（这张有尾巴）：' }, { type: 'file' as const, mediaType: 'image/png', data: { type: 'data' as const, data: input.control } }] : []),
            { type: 'text' as const, text: '待审总览（格号就是帧序）：' },
            { type: 'file' as const, mediaType: 'image/jpeg', data: { type: 'data' as const, data: input.sheet } },
          ],
          name: 'save_verdict',
          usage: input.usage,
          description: '保存成品审核结论',
          schema: auditSchema as unknown as z.ZodType<AuditVerdict>,
          maxSteps: 2,
          maxTokens: AUDIT_MAX_TOKENS,
        }),
      '成品审核没过',
      input.hasTail === true,
      input.hasNose === true,
      input.votes,
    )
  }

  async judgeImage(input: { image: Buffer; mime: string; tail?: boolean; nose?: boolean; hasTail?: boolean; hasNose?: boolean; usage: UsageRef }): Promise<AuditResult> {
    return this.#vote(
      () =>
        this.#toolCall<AuditVerdict>({
          system: `${PORTRAIT_SYSTEM}\n${allowance(input.tail === true, input.nose === true)}`,
          prompt: [{ type: 'text', text: '检查这张定妆图.' }, { type: 'file', mediaType: input.mime, data: { type: 'data', data: input.image } }],
          name: 'save_verdict',
          usage: input.usage,
          description: '保存定妆图审核结论',
          schema: auditSchema as unknown as z.ZodType<AuditVerdict>,
          maxSteps: 2,
          maxTokens: AUDIT_MAX_TOKENS,
        }),
      '定妆图审核没过',
      input.hasTail === true,
      input.hasNose === true,
    )
  }
  async sameDesign(input: { kind: 'character' | 'transform'; ours: string; candidate: string; usage: UsageRef }): Promise<boolean> {
    const verdict = await this.#toolCall<{ same: boolean }>({
      system: SIMILAR_TEXT_SYSTEM,
      prompt: `kind: ${input.kind}\nours: ${input.ours}\ncandidate: ${input.candidate}`,
      name: 'save_same',
      usage: input.usage,
      description: '保存查重结论',
      schema: z.object({ same: z.boolean() }),
      maxSteps: 2,
      maxTokens: AUDIT_MAX_TOKENS,
    })
    return verdict.same
  }

  async samePortrait(input: { ours: Buffer; candidate: Buffer; usage: UsageRef }): Promise<boolean> {
    const verdict = await this.#toolCall<{ same: boolean }>({
      system: SIMILAR_IMAGE_SYSTEM,
      prompt: [
        { type: 'text' as const, text: '第一张（刚生成）：' },
        { type: 'file' as const, mediaType: 'image/webp', data: { type: 'data' as const, data: input.ours } },
        { type: 'text' as const, text: '第二张（已有作品）：' },
        { type: 'file' as const, mediaType: 'image/webp', data: { type: 'data' as const, data: input.candidate } },
      ],
      name: 'save_same',
      usage: input.usage,
      description: '保存查重结论',
      schema: z.object({ same: z.boolean() }),
      maxSteps: 2,
      maxTokens: AUDIT_MAX_TOKENS,
    })
    return verdict.same
  }

  async inspectPhoto(input: { photo: Buffer; mime: string; usage: UsageRef }): Promise<PhotoLook> {
    return this.#toolCall<PhotoLook>({
      system: PHOTO_SYSTEM,
      prompt: [
        { type: 'text' as const, text: '看这张照片。' },
        { type: 'file' as const, mediaType: input.mime, data: { type: 'data' as const, data: input.photo } },
      ],
      name: 'save_look',
      usage: input.usage,
      description: '保存照片里的毛色和花纹',
      schema: photoSchema as unknown as z.ZodType<PhotoLook>,
      maxSteps: 2,
      maxTokens: AUDIT_MAX_TOKENS,
    })
  }

  async judgeTurnaround(input: { image: Buffer; imageMime: string; portrait: Buffer; portraitMime: string; tail: boolean; nose?: boolean; usage: UsageRef }): Promise<AuditResult> {
    const system = `你是 Zing 的多角度图审核员。第一张是定妆图，第二张是同一角色的多角度图（2×2：正、两个 3/4 侧、背）。判断：
1. 四个角度都是同一个角色，颜色和耳朵一致；
2. 没有嘴、鼻子${input.nose === true ? '（设计里明确要了鼻子，鼻子可以出现）' : ''}；
3. ${input.tail ? '设计里有尾巴，背面可以出现同一条尾巴，四个角度要一致' : '设计里没有尾巴，任何角度都不许出现尾巴'}；
4. 背景纯色、没有文字水印。
${AUDIT_CODES_LINE}
必须调用工具 save_verdict。`
    return this.#vote(
      () =>
        this.#toolCall<AuditVerdict>({
          system,
          prompt: [
            { type: 'text' as const, text: '定妆图：' },
            { type: 'file' as const, mediaType: input.portraitMime, data: { type: 'data' as const, data: input.portrait } },
            { type: 'text' as const, text: '多角度图：' },
            { type: 'file' as const, mediaType: input.imageMime, data: { type: 'data' as const, data: input.image } },
          ],
          name: 'save_verdict',
          usage: input.usage,
          description: '保存多角度图审核结论',
          schema: auditSchema as unknown as z.ZodType<AuditVerdict>,
          maxSteps: 2,
          maxTokens: AUDIT_MAX_TOKENS,
        }),
      '多角度图审核没过',
      input.tail,
      input.nose === true,
    )
  }

}

