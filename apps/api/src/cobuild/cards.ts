import { randomUUID } from 'node:crypto'

import type { CobuildCardType } from '@cellar/shared'

import type { Db } from '../db.js'
import { HttpError } from '../tasks.js'
import { COBUILD_CARD_TYPES } from '@cellar/shared'

import { shanghaiDay } from '../activity/day.js'

import { normalizePatterns } from './paths.js'

const MAX_TITLE = 60
const MAX_TEXT = 500
const MAX_NOTE = 200
const MAX_CARDS = 40

export interface CardRow {
  id: string
  build_id: string
  proposer_id: string
  type: CobuildCardType
  needs_vote: number
  needs_dep: number
  title: string
  goal: string
  acceptance: string
  paths: string
  size: 'S' | 'M'
  core: number
  points: number
  status: string
  likes: number
  created_at: number
}

export interface CardView {
  id: string
  type: string
  title: string
  goal: string
  acceptance: string
  paths: string[]
  size: string
  core: boolean
  points: number
  status: string
  likes: number
  needsVote: boolean
  needsDep: boolean
  proposer: string
  claimant: string | null
  notes: number
  createdAt: string
}

/** One build's board, without per-submission detail. */
export function board(db: Db, buildId: string): CardView[] {
  const rows = db.raw.prepare('SELECT * FROM cobuild_cards WHERE build_id = ? ORDER BY likes DESC, created_at').all(buildId) as unknown as CardRow[]
  return rows.slice(0, 200).map((row) => {
    const claim = db.raw.prepare('SELECT user_id AS userId FROM cobuild_claims WHERE card_id = ? AND released_at IS NULL').get(row.id) as { userId: string } | undefined
    const notes = db.raw.prepare('SELECT COUNT(*) AS n FROM cobuild_card_notes WHERE card_id = ?').get(row.id) as { n: number } | undefined
    const proposer = db.user(row.proposer_id)
    return {
      id: row.id,
      type: row.type,
      title: row.title,
      goal: row.goal,
      acceptance: row.acceptance,
      paths: JSON.parse(row.paths) as string[],
      size: row.size,
      core: row.core === 1,
      points: row.points,
      status: row.status,
      likes: row.likes,
      needsVote: row.needs_vote === 1,
      needsDep: row.needs_dep === 1,
      proposer: proposer?.display_name.trim() || proposer?.username || '',
      claimant: claim ? db.user(claim.userId)?.display_name.trim() || db.user(claim.userId)?.username || '' : null,
      notes: notes?.n ?? 0,
      createdAt: new Date(row.created_at).toISOString(),
    }
  })
}

function text(raw: unknown, max: number): string {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (value === '') throw new HttpError(400, 'invalid_input', '内容不能为空')
  return value.slice(0, max)
}

/** Cards are proposed by people; only the lead moves them past `proposed`. */
export function propose(db: Db, buildId: string, userId: string, input: Record<string, unknown>, maxPerDay: number): CardView {
  const type = String(input.type ?? 'feature') as CobuildCardType
  if (!COBUILD_CARD_TYPES.includes(type)) throw new HttpError(400, 'invalid_input', '卡类型不对')
  const count = db.raw.prepare('SELECT COUNT(*) AS n FROM cobuild_cards WHERE build_id = ?').get(buildId) as { n: number } | undefined
  if ((count?.n ?? 0) >= MAX_CARDS) throw new HttpError(409, 'card_limit', '这个共建的卡满了')
  let paths: string[]
  try {
    paths = normalizePatterns(input.paths)
  } catch (error) {
    throw new HttpError(400, 'invalid_input', (error as Error).message)
  }
  const title = text(input.title, MAX_TITLE)
  const goal = text(input.goal, MAX_TEXT)
  const acceptance = text(input.acceptance, MAX_TEXT)
  if (input.size !== undefined && input.size !== 'S' && input.size !== 'M') throw new HttpError(400, 'invalid_input', 'size 只有 S 或 M')
  const size = input.size === 'M' ? 'M' : 'S'
  const points = type === 'trial' ? 0 : size === 'M' ? 2 : 1
  const id = randomUUID()
  const day = shanghaiDay(Date.now())
  const bumped = db.raw
    .prepare("INSERT INTO cobuild_daily (user_id, day, new_cards) VALUES (?, ?, 1) ON CONFLICT(user_id, day) DO UPDATE SET new_cards = new_cards + 1 WHERE new_cards < ?")
    .run(userId, day, maxPerDay)
  if (bumped.changes === 0) throw new HttpError(429, 'daily_cap', `今天提的卡到上限了（${maxPerDay} 张）`)
  db.raw
    .prepare('INSERT INTO cobuild_cards (id, build_id, proposer_id, type, needs_vote, needs_dep, title, goal, acceptance, paths, size, core, points, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, buildId, userId, type, 0, input.needsDep === true ? 1 : 0, title, goal, acceptance, JSON.stringify(paths), size, 0, points, Date.now())
  return board(db, buildId).find((card) => card.id === id)!
}

export function like(db: Db, buildId: string, cardId: string, userId: string): { likes: number; changed: boolean } {
  const card = db.raw.prepare('SELECT likes FROM cobuild_cards WHERE id = ? AND build_id = ?').get(cardId, buildId) as { likes: number } | undefined
  if (!card) throw new HttpError(404, 'not_found', '没有这张卡')
  const added = db.raw.prepare('INSERT OR IGNORE INTO cobuild_card_likes (card_id, user_id, created_at) VALUES (?, ?, ?)').run(cardId, userId, Date.now())
  if (added.changes > 0) db.raw.prepare('UPDATE cobuild_cards SET likes = likes + 1 WHERE id = ?').run(cardId)
  return { likes: (db.raw.prepare('SELECT likes FROM cobuild_cards WHERE id = ?').get(cardId) as { likes: number }).likes, changed: added.changes > 0 }
}

export function note(db: Db, buildId: string, cardId: string, userId: string, raw: unknown): string {
  const body = text(raw, MAX_NOTE)
  const card = db.raw.prepare('SELECT 1 FROM cobuild_cards WHERE id = ? AND build_id = ?').get(cardId, buildId)
  if (!card) throw new HttpError(404, 'not_found', '没有这张卡')
  const id = randomUUID()
  db.raw.prepare('INSERT INTO cobuild_card_notes (id, card_id, user_id, text, created_at) VALUES (?, ?, ?, ?, ?)').run(id, cardId, userId, body, Date.now())
  return id
}

export function notes(db: Db, cardId: string): { id: string; text: string; by: string; at: string }[] {
  const rows = db.raw.prepare('SELECT * FROM cobuild_card_notes WHERE card_id = ? ORDER BY created_at DESC LIMIT 50').all(cardId) as unknown as { id: string; text: string; user_id: string; created_at: number }[]
  return rows.map((row) => {
    const user = db.user(row.user_id)
    return { id: row.id, text: row.text, by: user?.display_name.trim() || user?.username || '', at: new Date(row.created_at).toISOString() }
  })
}

export function decide(db: Db, buildId: string, cardId: string, action: 'accept' | 'reject' | 'merge', input: { reason?: string; intoCardId?: string }): void {
  const card = db.raw.prepare('SELECT * FROM cobuild_cards WHERE id = ? AND build_id = ?').get(cardId, buildId) as unknown as CardRow | undefined
  if (!card) throw new HttpError(404, 'not_found', '没有这张卡')
  if (card.status !== 'proposed') throw new HttpError(409, 'conflict', '这张卡已经处理过了')
  if (action === 'accept') {
    db.raw.prepare("UPDATE cobuild_cards SET status = 'open' WHERE id = ?").run(cardId)
    return
  }
  const reason = text(input.reason, MAX_NOTE)
  if (action === 'reject') {
    db.raw.prepare("UPDATE cobuild_cards SET status = 'rejected' WHERE id = ?").run(cardId)
    db.raw.prepare('INSERT INTO cobuild_card_notes (id, card_id, user_id, text, created_at) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), cardId, card.proposer_id, `退回：${reason}`, Date.now())
    return
  }
  const into = input.intoCardId ? db.raw.prepare('SELECT * FROM cobuild_cards WHERE id = ? AND build_id = ?').get(input.intoCardId, buildId) as unknown as CardRow | undefined : undefined
  if (!into) throw new HttpError(400, 'invalid_input', '要并进的卡不存在')
  const mergedPaths = [...new Set([...JSON.parse(into.paths) as string[], ...JSON.parse(card.paths) as string[]])]
  db.raw.prepare('UPDATE cobuild_cards SET goal = ?, acceptance = ?, paths = ?, likes = likes + ? WHERE id = ?')
    .run(`${into.goal}\n\n并进：${card.goal}`, `${into.acceptance}\n\n并进：${card.acceptance}`, JSON.stringify(mergedPaths), card.likes, into.id)
  db.raw.prepare("UPDATE cobuild_cards SET status = 'done' WHERE id = ?").run(cardId)
}
