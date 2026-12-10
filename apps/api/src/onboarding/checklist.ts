import { randomUUID } from 'node:crypto'

import type { OnboardingCard } from '@cellar/shared'

import type { Db } from '../db.js'
import { validQuietHours } from '../heartbeat.js'
import { containsSecret, normalizeMemory } from '../memory.js'
import { PROFILE_LIMITS } from '../profile.js'

export const ITEM_KEYS = ['name', 'occupation', 'need', 'platforms', 'quiet'] as const
export type ItemKey = (typeof ITEM_KEYS)[number]

export interface Item {
  key: ItemKey
  asked: number
  done: boolean
  skipped: boolean
  value?: string
}

export const DEFAULT_QUIET = '22:00-08:00'
const MAX_ASKS = 2

type PlatformId = 'wechat' | 'feishu' | 'wecom' | 'email' | 'baidu-netdisk'

const TITLES: Record<PlatformId, string> = {
  wechat: '微信',
  feishu: '飞书',
  wecom: '企业微信',
  email: '邮箱',
  'baidu-netdisk': '百度网盘',
}

const JOBS: { match: RegExp; ids: PlatformId[] }[] = [
  { match: /市场|运营|销售|商务|推广|品牌/, ids: ['wechat', 'feishu', 'email'] },
  { match: /研发|开发|程序|产品|设计|测试|工程/, ids: ['feishu', 'baidu-netdisk', 'email'] },
  { match: /行政|人事|财务|法务|采购|助理/, ids: ['wecom', 'email', 'feishu'] },
  { match: /老师|教师|学生|研究|论文/, ids: ['baidu-netdisk', 'email', 'wechat'] },
]

const FALLBACK: PlatformId[] = ['email', 'wechat', 'feishu']

const HINTS: { match: RegExp; ids: PlatformId[] }[] = [
  { match: /文件|资料|网盘|照片|图片|附件|存档/, ids: ['baidu-netdisk'] },
  { match: /邮件|收信|发信|来信/, ids: ['email'] },
  { match: /微信|群|聊天|沟通|客户|同事|朋友|大家|联系人/, ids: ['wechat', 'feishu'] },
  { match: /文档|表格|周报|日报|汇报|写作|纪要/, ids: ['feishu'] },
  { match: /审批|报销|考勤|排班/, ids: ['wecom'] },
]

/** Exactly three platforms, best fit first, wechat always kept. */
export function recommend(occupation: string, need: string): PlatformId[] {
  const scores = new Map<PlatformId, number>()
  const job = JOBS.find((rule) => rule.match.test(occupation))
  for (const [index, id] of (job?.ids ?? FALLBACK).entries()) scores.set(id, 3 - index)
  const order = [...(job?.ids ?? FALLBACK), ...FALLBACK, 'wecom', 'baidu-netdisk']
  for (const hint of HINTS) {
    if (!hint.match.test(need)) continue
    for (const id of hint.ids) scores.set(id, (scores.get(id) ?? 0) + 2)
  }
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1] || order.indexOf(a[0]) - order.indexOf(b[0])).map(([id]) => id)
  for (const id of [...FALLBACK, 'wecom' as PlatformId, 'baidu-netdisk' as PlatformId]) {
    if (ranked.length >= 3) break
    if (!ranked.includes(id)) ranked.push(id)
  }
  const picked = ranked.slice(0, 3)
  return picked.includes('wechat') ? picked : ['wechat', ...picked.slice(0, 2)]
}

function parse(raw: string | undefined): Item[] {
  let stored: unknown = null
  try {
    stored = raw ? (JSON.parse(raw) as unknown) : null
  } catch {
    stored = null
  }
  const rows = Array.isArray(stored) ? (stored as Partial<Item>[]) : []
  return ITEM_KEYS.map((key) => {
    const row = rows.find((item) => item.key === key)
    return {
      key,
      asked: typeof row?.asked === 'number' ? row.asked : 0,
      done: row?.done === true,
      skipped: row?.skipped === true,
      ...(typeof row?.value === 'string' && row.value !== '' ? { value: row.value } : {}),
    }
  })
}

/** Pref fields set elsewhere count as answered. */
function resolved(db: Db, userId: string, items: Item[]): Item[] {
  const user = db.user(userId)
  return items.map((item) => {
    if (item.key === 'name' && (user?.pref_name ?? '') !== '') return { ...item, done: true, value: user!.pref_name }
    if (item.key === 'occupation' && (user?.pref_occupation ?? '') !== '') return { ...item, done: true, value: user!.pref_occupation }
    return item
  })
}

export function items(db: Db, userId: string): Item[] {
  return resolved(db, userId, parse(db.onboarding(userId)?.checklist))
}

export function needed(db: Db, userId: string): boolean {
  const user = db.user(userId)
  return user !== undefined && user.onboarded_at == null
}

function persist(db: Db, userId: string, rows: Item[]): void {
  db.ensureOnboarding(userId)
  db.saveOnboardingChecklist(userId, JSON.stringify(rows))
}

export function terminal(row: Item): boolean {
  return row.done || row.skipped
}

export function open(rows: Item[]): Item[] {
  return rows.filter((row) => !terminal(row))
}

/** Items asked twice and still unanswered become skipped; keys just asked stay open. */
export function settleExhausted(db: Db, userId: string, keep?: ReadonlySet<ItemKey>): Item[] {
  for (const row of items(db, userId)) {
    if (terminal(row) || row.asked < MAX_ASKS || keep?.has(row.key)) continue
    mark(db, userId, row.key, { skipped: true })
  }
  return items(db, userId)
}

export function linkedPlatforms(db: Db, userId: string): Set<PlatformId> {
  const rows = db.raw
    .prepare("SELECT catalog_id FROM connectors WHERE user_id = ? AND catalog_id IS NOT NULL AND status IN ('active', 'update_available')")
    .all(userId) as unknown as { catalog_id: string }[]
  const linked = new Set(rows.map((row) => row.catalog_id as PlatformId))
  if (db.raw.prepare("SELECT 1 FROM wechat_links WHERE user_id = ? AND status = 'active'").get(userId)) linked.add('wechat')
  return linked
}

export function recommendedItems(db: Db, userId: string): { id: PlatformId; title: string; linked: boolean }[] {
  const rows = items(db, userId)
  const occupation = rows.find((row) => row.key === 'occupation')?.value ?? ''
  const need = rows.find((row) => row.key === 'need')?.value ?? ''
  const stored = rows.find((row) => row.key === 'platforms')?.value
  const ids = (stored ? stored.split(',') : recommend(occupation, need)).filter((id): id is PlatformId => id in TITLES)
  const linked = linkedPlatforms(db, userId)
  return ids.map((id) => ({ id, title: TITLES[id], linked: linked.has(id) }))
}

export function mark(db: Db, userId: string, key: ItemKey, patch: Partial<Pick<Item, 'done' | 'skipped' | 'value' | 'asked'>>): Item[] {
  const rows = items(db, userId).map((row) => (row.key === key ? { ...row, ...patch } : row))
  persist(db, userId, rows)
  return rows
}
export function ask(db: Db, userId: string, key: ItemKey): { item: Item; last: boolean } {
  const rows = items(db, userId)
  const item = rows.find((row) => row.key === key)!
  if (terminal(item)) throw new Error(`${key} 已经拿到了`)
  if (item.asked >= MAX_ASKS) throw new Error(`${key} 已经问过两次`)
  const next = mark(db, userId, key, { asked: item.asked + 1 }).find((row) => row.key === key)!
  return { item: next, last: next.asked >= MAX_ASKS }
}

/** Saves what the user answered; returns the rows and whether the guide ended. */
export function save(db: Db, userId: string, input: { name?: string; occupation?: string; need?: string; quiet?: string }, keep?: ReadonlySet<ItemKey>): { items: Item[]; finished: boolean } {
  db.ensureOnboarding(userId)
  if (input.name !== undefined) {
    const name = input.name.trim().slice(0, PROFILE_LIMITS.name)
    if (name === '') throw new Error('称呼是空的')
    db.updateProfile(userId, { name })
    mark(db, userId, 'name', { done: true, value: name })
  }
  if (input.occupation !== undefined) {
    const occupation = input.occupation.trim().slice(0, PROFILE_LIMITS.occupation)
    if (occupation === '') throw new Error('工作是空的')
    db.updateProfile(userId, { occupation })
    mark(db, userId, 'occupation', { done: true, value: occupation })
  }
  if (input.need !== undefined) {
    const need = input.need.trim().slice(0, 200)
    if (need === '') throw new Error('想做的事是空的')
    const text = `想先让噜噜做：${need}`
    const main = db.ensureMainTask(userId)
    if (!containsSecret(need) && !db.memories(userId, 5_000).some((item) => normalizeMemory(item.text) === normalizeMemory(text))) {
      db.addMemory({ id: randomUUID(), userId, text, sourceTaskId: main.id, origin: 'onboarding', scope: 'about_me' })
      db.pruneMemories(userId)
    }
    mark(db, userId, 'need', { done: true, value: need })
  }
  if (input.quiet !== undefined) {
    const quiet = input.quiet.trim()
    if (!validQuietHours(quiet)) throw new Error('安静时段写成 HH:MM-HH:MM')
    db.saveOnboardingQuiet(userId, quiet)
    db.ensureAgent(userId)
    db.raw.prepare('UPDATE agents SET quiet_hours = ?, updated_at = ? WHERE user_id = ?').run(quiet, Date.now(), userId)
    mark(db, userId, 'quiet', { done: true, value: quiet })
  }
  const rows = settleExhausted(db, userId, keep)
  const finished = open(rows).length === 0 ? finish(db, userId) : false
  return { items: items(db, userId), finished }
}

export function skip(db: Db, userId: string, key?: ItemKey, keep?: ReadonlySet<ItemKey>): { items: Item[]; finished: boolean } {
  db.ensureOnboarding(userId)
  const rows = items(db, userId)
  for (const row of rows) {
    if (key !== undefined && row.key !== key) continue
    if (!terminal(row)) mark(db, userId, row.key, { skipped: true })
  }
  const next = settleExhausted(db, userId, keep)
  const finished = open(next).length === 0 ? finish(db, userId) : false
  return { items: next, finished }
}

/** Completes the guide once; keeps the picked quiet window on the agent. */
export function finish(db: Db, userId: string): boolean {
  const user = db.user(userId)
  if (!user || user.onboarded_at != null) return false
  const quiet = db.onboarding(userId)?.quiet ?? DEFAULT_QUIET
  db.ensureAgent(userId)
  db.raw.prepare('UPDATE agents SET quiet_hours = ?, updated_at = ? WHERE user_id = ?').run(quiet, Date.now(), userId)
  db.finishOnboarding(userId)
  return true
}

/** A recommended platform just became active: resolve the card, once. */
export function connected(db: Db, userId: string, platformId: string): { resolved: boolean; finished: boolean } {
  if (!db.user(userId) || !needed(db, userId)) return { resolved: false, finished: false }
  const item = items(db, userId).find((row) => row.key === 'platforms')
  if (!item || terminal(item)) return { resolved: false, finished: false }
  if (!(item.value ?? '').split(',').includes(platformId)) return { resolved: false, finished: false }
  mark(db, userId, 'platforms', { done: true })
  const rows = settleExhausted(db, userId)
  return { resolved: true, finished: open(rows).length === 0 ? finish(db, userId) : false }
}

/** The fixed opener shown as soon as a cat is picked; no model call. */
export function seedGreeting(db: Db, userId: string, petName: string): void {
  if (!db.user(userId) || !needed(db, userId)) return
  const row = db.ensureOnboarding(userId)
  if (row.greeted === 1) return
  mark(db, userId, 'name', { asked: 1 })
  db.markOnboardingGreeted(userId)
  const main = db.ensureMainTask(userId)
  const roundId = randomUUID()
  db.createRound(roundId, main.id)
  db.finishRound(roundId, 'done', { tools: 0, durationMs: 0, ok: true })
  const text = `嗨，我是${petName}。怎么称呼你？`
  db.addMessage({ id: randomUUID(), taskId: main.id, role: 'assistant', text, roundId, seq: db.nextMessageSeq(main.id) })
  db.addBubble({
    id: randomUUID(),
    roundId,
    taskId: main.id,
    type: 'text',
    text,
    card: JSON.stringify({ kind: 'quick', items: ['以后再说'] }),
  })
}

export function quietCard(db: Db, userId: string): OnboardingCard {
  const from = (db.onboarding(userId)?.quiet ?? DEFAULT_QUIET).split('-')[0] ?? '22:00'
  const to = (db.onboarding(userId)?.quiet ?? DEFAULT_QUIET).split('-')[1] ?? '08:00'
  return { kind: 'quiet' as const, from, to }
}
