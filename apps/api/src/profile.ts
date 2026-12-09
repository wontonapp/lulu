import type { MemoryRow } from './db.js'

/** Injected memory budget: at most this many facts and this many characters. */
export const MEMORY_LIMIT = 20
export const MEMORY_CHARS = 2_000

export const PROFILE_LIMITS = { name: 40, occupation: 80, reply: 1_000 } as const

/** The stable part of "about me": address, job, reply style only. */
export function preferencePrompt(user: { pref_name: string; pref_occupation: string; pref_reply: string }): string | undefined {
  const lines: string[] = []
  const name = user.pref_name.trim()
  const occupation = user.pref_occupation.trim()
  const reply = user.pref_reply.trim()
  if (name) lines.push(`- 称呼用户：${name}`)
  if (occupation) lines.push(`- 职业/部门：${occupation}`)
  if (reply) lines.push(`- 回复偏好：${reply}`)
  if (lines.length === 0) return undefined
  return ['## 关于我（个人偏好，每个人自己的）', lines.join('\n'), '偏好和项目要求冲突时，以项目要求为准。'].join('\n\n')
}

/** Latest memories within the budget, in the order they are rendered. */
export function snapshotMemories(memories: MemoryRow[]): { id: string; text: string }[] {
  const picked: { id: string; text: string }[] = []
  let used = 0
  for (const row of memories.slice(0, MEMORY_LIMIT)) {
    const text = row.text.trim()
    if (!text) continue
    if (used + text.length > MEMORY_CHARS) break
    picked.push({ id: row.id, text })
    used += text.length
  }
  return picked.reverse()
}
