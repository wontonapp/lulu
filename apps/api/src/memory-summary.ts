import { randomUUID } from 'node:crypto'

import type { Db, MemoryRow } from './db.js'
import { clipMemory, containsSecret, normalizeMemory } from './memory.js'

export interface SummaryTask {
  id: string
  user_id: string
  kind: string
  project_id: string | null
  cobuild_claim_id: string | null
  cobuild_role: string | null
  memory_off?: number
}

/**
 * R81 owns the full admission; R77-2 calls it with the same rules: only a
 * private main/side chat, the owner's own turn, memory on and this chat not
 * opted out.
 */
export interface Acting {
  userId: string
  visitor: boolean
  agentCheck: boolean
}

export function mayExtract(task: SummaryTask, user: { memory_enabled: number }, acting: Acting): boolean {
  return (task.kind === 'main' || task.kind === 'side')
    && task.project_id === null
    && task.cobuild_claim_id === null
    && task.cobuild_role === null
    && task.memory_off !== 1
    && user.memory_enabled === 1
    && !acting.visitor
    && !acting.agentCheck
    && acting.userId === task.user_id
}

const EMPTY_WORDS = new Set(['无', '暂无', '（无）', '(无)', '没有', '暂无。', '无。'])

/** Facts under the 约定 (1) and 称呼 (4) sections, one per `-`/`*` bullet. */
export function factsOf(summary: string): string[] {
  const out: string[] = []
  let section = ''
  for (const line of summary.split('\n')) {
    if (line.startsWith('## ') || /^\d+\.\s/.test(line)) {
      section = line.replace(/^##\s*/, '').trim()
      continue
    }
    if (!section.includes('称呼') && !section.includes('约定')) continue
    const bullet = line.trim().match(/^[-*]\s+(.*)$/)
    if (!bullet) continue
    const text = clipMemory(bullet[1] ?? '')
    if (text === '' || EMPTY_WORDS.has(text) || containsSecret(text)) continue
    out.push(text)
  }
  return out
}

/** Writes new facts as `auto`; returns how many were stored. */
export function applyFromSummary(db: Db, task: SummaryTask, summary: string, acting: Acting): number {
  const user = db.user(task.user_id)
  if (!user || !mayExtract(task, user, acting)) return 0
  const known = new Set((db.memories(task.user_id, 500) as MemoryRow[]).map((row) => normalizeMemory(row.text)))
  let saved = 0
  for (const text of factsOf(summary)) {
    const norm = normalizeMemory(text)
    if (known.has(norm)) continue
    known.add(norm)
    db.addMemory({ id: randomUUID(), userId: task.user_id, text, sourceTaskId: task.id, origin: 'auto', scope: 'about_me' })
    saved += 1
  }
  if (saved > 0) db.pruneMemories(task.user_id)
  return saved
}
