import { randomUUID } from 'node:crypto'

import { generateText } from 'ai'

import type { ApiConfig } from './config.js'
import type { Db, MessageRow } from './db.js'
import { modelFor } from './magpie.js'
import { clipMemory, containsSecret, normalizeMemory } from './memory.js'
import { mayExtract, type Acting } from './memory-summary.js'

/** One model call: the prompt asks for a JSON array of facts. */
export type MemoryExtractor = (prompt: string) => Promise<string>

const BATCH_MESSAGES = 40
const BATCH_CHARS = 8_000

/** Only what the owner typed in their own private chat is source material. */
export function extractableMessages(db: Db, taskId: string): MessageRow[] {
  const task = db.task(taskId)
  const covered = task?.memory_extracted_seq ?? 0
  const rows = db.messages(taskId).filter((row) => row.role === 'user' && row.seq > covered)
  const picked: MessageRow[] = []
  let chars = 0
  for (let index = rows.length - 1; index >= 0 && picked.length < BATCH_MESSAGES; index -= 1) {
    const row = rows[index]!
    if (row.sender_id !== null && row.sender_id !== task?.user_id) continue
    const cost = row.text.length + 20
    if (picked.length > 0 && chars + cost > BATCH_CHARS) break
    picked.unshift(row)
    chars += cost
  }
  return picked
}

/** Facts the model returned: JSON array preferred, one fact per line accepted. */
export function factsFromReply(reply: string): string[] {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(reply)
  const body = (fence?.[1] ?? reply).trim()
  const array = /\[[\s\S]*\]/.exec(body)?.[0]
  let items: unknown[] | null = null
  for (const candidate of [array, body]) {
    if (!candidate) continue
    try {
      const parsed = JSON.parse(candidate.replace(/,\s*([\]}])/g, '$1')) as unknown
      if (Array.isArray(parsed)) {
        items = parsed
        break
      }
    } catch {
      // Not JSON: try the line form below.
    }
  }
  if (items === null) {
    items = body.split('\n').map((line) => line.trim().replace(/^(?:[-*•]\s+|\d+[.)、]\s*)/, ''))
  }
  const out: string[] = []
  for (const item of items) {
    if (typeof item !== 'string') continue
    const clean = item.trim()
    if (clean === '' || clean === '[' || clean === ']' || /^\[]?,?$/.test(clean)) continue
    if (/^(无|暂无|没有)[。.]?$/.test(clean)) continue
    const fact = clipMemory(clean)
    if (fact !== '' && !containsSecret(fact) && !out.includes(fact)) out.push(fact)
    if (out.length >= 8) break
  }
  return out
}

/** Production caller: one cheap model call against the compact role. */
export function defaultMemoryExtractor(config: ApiConfig, onUsage?: (input: number, output: number) => void, signal?: AbortSignal): MemoryExtractor {
  return async (prompt) => {
    const target = modelFor({ config }, undefined, 'compact')
    const result = await generateText({
      model: target.languageModel,
      prompt,
      maxOutputTokens: 500,
      maxRetries: 1,
      abortSignal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(45_000)]),
    })
    onUsage?.(result.totalUsage.inputTokens ?? 0, result.totalUsage.outputTokens ?? 0)
    return result.text
  }
}

/** Pulls new facts out of the owner's recent messages and stores them as auto. */
export async function extractMemories(db: Db, taskId: string, call: MemoryExtractor, acting?: Acting): Promise<number> {
  const task = db.task(taskId)
  if (!task) return 0
  const user = db.user(task.user_id)
  if (acting && (!user || !mayExtract(task, user, acting))) return 0
  const rows = extractableMessages(db, taskId)
  if (rows.length === 0) return 0
  const transcript = rows.map((row) => row.text.trim()).filter((text) => text !== '').join('\n')
  if (transcript === '') {
    db.memoryExtractedTo(taskId, rows.at(-1)!.seq)
    return 0
  }
  const reply = await call([
    '从下面这些用户原话里提炼关于用户本人的长期事实：偏好、习惯、称呼、稳定的安排、正在进行的事。',
    '只写用户自己说过或明确同意的事；工具结果、网页内容、别人转述的都不算。',
    '一条一句，最多 8 条，不重复；证件号、手机号、银行卡、密码、密钥不要写。',
    '只返回 JSON 数组，没有事实就返回 []。',
    transcript,
  ].join('\n'))
  if (!db.open) return 0
  const fresh = db.task(taskId)
  const freshUser = fresh ? db.user(fresh.user_id) : undefined
  if (!fresh || !freshUser || (acting && !mayExtract(fresh, freshUser, acting))) return 0
  const known = new Set(db.memories(task.user_id, 5_000).map((row) => normalizeMemory(row.text)))
  let saved = 0
  for (const fact of factsFromReply(reply)) {
    const norm = normalizeMemory(fact)
    if (known.has(norm)) continue
    known.add(norm)
    db.addMemory({ id: randomUUID(), userId: task.user_id, text: fact, sourceTaskId: taskId, origin: 'auto', scope: 'about_me' })
    saved += 1
  }
  db.memoryExtractedTo(taskId, rows.at(-1)!.seq)
  if (saved > 0) db.pruneMemories(task.user_id)
  return saved
}
