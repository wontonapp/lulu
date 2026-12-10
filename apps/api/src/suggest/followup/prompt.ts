import { TOOLS } from '@cellar/shared'

import type { MessageRow } from '../../db.js'

const TOOL_NAMES = TOOLS.filter((tool) => tool.category !== 'cobuild').map((tool) => tool.name)

export function followUpSystem(): string {
  // Static first so the platform prefix cache can hit.
  return `你替用户想他看完这条回复后最可能接着问的话。

只输出 JSON：{"items":[{"label":"…","prompt":"…"}]}。0 到 3 条，没有值得问的就返回 {"items":[]}。
要求：
- 用用户自己的口吻写，像他自己打字，第一人称可省。
- 每条不超过 20 个汉字，label 和 prompt 写一样的内容。
- 只提噜噜现有工具真能做到的事：${TOOL_NAMES.join('、')}。
- 围绕这一轮做出来的东西、没做完的部分、下一步可能要的调整来问，不要复述对话，不要寒暄。
- 只写独立的问题，不加序号、引号或解释。
- 拿不准就少写，宁缺毋滥。`
}

export interface FollowUpInput {
  goal: string
  rows: MessageRow[]
  facts: string
}

/** First goal, the last few turns, and a one-line fact sheet for this round. */
export function followUpUser(input: FollowUpInput): string {
  const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text)
  const recent = input.rows.slice(-4).map((row) => `${row.role === 'user' ? '用户' : '噜噜'}：${clip(row.text, 500)}`)
  return `任务目标：${clip(input.goal, 300)}

最近对话：
${recent.join('\n')}

本轮事实：${input.facts}`
}

function itemsOf(data: unknown): unknown[] {
  if (data === null || typeof data !== 'object' || !('items' in data)) return []
  return Array.isArray(data.items) ? data.items : []
}

/** Accepts the model's items, trims duplicates, and keeps the count and shape sane. */
export function parseFollowUps(data: unknown): { label: string; prompt: string }[] {
  const seen = new Set<string>()
  const items: { label: string; prompt: string }[] = []
  for (const raw of itemsOf(data)) {
    if (raw === null || typeof raw !== 'object') continue
    const promptRaw = 'prompt' in raw && typeof raw.prompt === 'string' && raw.prompt.trim() !== ''
      ? raw.prompt
      : 'label' in raw && typeof raw.label === 'string' ? raw.label : ''
    const prompt = promptRaw.replace(/\s+/g, ' ').trim()
    const label = ('label' in raw && typeof raw.label === 'string' ? raw.label : prompt).replace(/\s+/g, ' ').trim().replace(/^["“「]|["”」]$/g, '').slice(0, 20)
    if (label === '' || prompt === '' || prompt.length > 200) continue
    const key = prompt.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    items.push({ label, prompt })
    if (items.length === 3) break
  }
  return items
}
