import type { MemoryRow } from './db.js'

/** Injected memory budget: at most this many facts and this many characters. */
export const MEMORY_LIMIT = 20
export const MEMORY_CHARS = 2_000

export const PROFILE_LIMITS = { name: 40, occupation: 80, reply: 1_000 } as const

/**
 * Personal block for the system prompt. The caller appends project
 * requirements after it, so a conflict is resolved in favour of the project.
 * Returns undefined when the user filled nothing in and memory is empty.
 */
export function personalPrompt(
  user: { pref_name: string; pref_occupation: string; pref_reply: string; memory_enabled: number },
  memories: MemoryRow[],
): string | undefined {
  const name = user.pref_name.trim()
  const occupation = user.pref_occupation.trim()
  const reply = user.pref_reply.trim()
  const lines: string[] = []
  if (name) lines.push(`- 称呼用户：${name}`)
  if (occupation) lines.push(`- 职业/部门：${occupation}`)
  if (reply) lines.push(`- 回复偏好：${reply}`)

  const facts = user.memory_enabled === 1 ? memoryLines(memories) : []
  if (lines.length === 0 && facts.length === 0) return undefined

  const parts = ['## 关于我（个人偏好，每个人自己的）']
  if (lines.length > 0) parts.push(lines.join('\n'))
  if (facts.length > 0) {
    parts.push(['## 记忆（用户明确让你记住的事实）', ...facts.map((fact) => `- ${fact}`)].join('\n'))
  }
  parts.push('个人偏好和记忆与项目要求冲突时，以项目要求为准；记忆只是背景，不要主动复述。')
  return parts.join('\n\n')
}

/** Newest-first rows, emitted oldest-first, capped by count and characters. */
function memoryLines(memories: MemoryRow[]): string[] {
  const picked: string[] = []
  let used = 0
  for (const row of memories.slice(0, MEMORY_LIMIT)) {
    const text = row.text.trim()
    if (!text) continue
    if (used + text.length > MEMORY_CHARS) break
    picked.push(text)
    used += text.length
  }
  return picked.reverse()
}
