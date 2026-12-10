import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { generateText } from 'ai'

import type { ApiConfig } from '../config.js'
import { modelFor } from '../magpie.js'
import type { ModelService } from '../models/service.js'
import type { ConnectorTool } from '@cellar/shared'

export interface ToolInfo {
  name: string
  title?: string
  description: string
  write: boolean
}

export interface Description {
  original: string
  zh: string
  translated: boolean
}

interface CacheRow {
  original?: string
  body?: string
  zh?: string
  tools?: ToolInfo[]
  toolZh?: Record<string, string>
  sourceUrl?: string
  version?: string | null
  at?: number
}

/**
 * Official text (server.json, SKILL.md, tool list) translated on first sight and
 * kept on disk, so a detail page never calls the model twice for the same entry.
 */
const DIR = 'connect-describe'
const TIMEOUT_MS = 20_000
const BATCH = 20

const WRITE_RE = /\b(send|write|create|update|delete|remove|add|upload|move|share|post|put|patch|set|edit|modify|import|invite|reply|comment|archive|rename)\b|发送|写入|新建|创建|删除|移除|添加|上传|分享|修改|更新|编辑|回复|导入/i
const pending = new Map<string, Promise<CacheRow>>()

function chinese(text: string): boolean {
  return /[\u3400-\u9fff]/.test(text)
}

export function toolWrites(tool: Pick<ConnectorTool, 'name' | 'description' | 'readOnlyHint'>): boolean {
  if (tool.readOnlyHint === true) return false
  return tool.readOnlyHint === false || WRITE_RE.test(`${tool.name} ${tool.description}`)
}

export function toolInfos(tools: ConnectorTool[]): ToolInfo[] {
  return tools.map((tool) => ({ name: tool.name, ...(tool.title ? { title: tool.title } : {}), description: tool.description, write: toolWrites(tool) }))
}

function fileOf(config: ApiConfig, subject: string): string {
  const name = createHash('sha1').update(subject).digest('hex')
  return path.join(config.dataDir, DIR, `${name}.json`)
}

async function load(config: ApiConfig, subject: string): Promise<CacheRow> {
  try {
    const row = JSON.parse(await readFile(fileOf(config, subject), 'utf8')) as CacheRow
    return row && typeof row === 'object' ? row : {}
  } catch {
    return {}
  }
}

async function save(config: ApiConfig, subject: string, row: CacheRow): Promise<void> {
  const file = fileOf(config, subject)
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, JSON.stringify({ ...row, at: Date.now() }), { mode: 0o600 })
  await rename(temp, file)
}

/** Remember what install saw, so the detail page has the official words later. */
export async function remember(
  config: ApiConfig,
  subject: string,
  input: { original?: string; body?: string; sourceUrl?: string; version?: string | null },
): Promise<void> {
  const row = await load(config, subject)
  await save(config, subject, {
    ...row,
    ...(input.original ? { original: input.original, zh: chinese(input.original) ? input.original : row.zh } : {}),
    ...(input.body ? { body: input.body } : {}),
    ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
    ...(input.version !== undefined ? { version: input.version } : {}),
  })
}

export interface LocalizeInput {
  original?: string
  body?: string
  tools?: ToolInfo[]
  sourceUrl?: string
  version?: string | null
}

export interface Localized {
  description: Description
  body: string
  tools: (ToolInfo & { descriptionZh: string })[]
}

function parseReply(text: string): { text?: string; tools?: string[] } | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const value = JSON.parse(text.slice(start, end + 1)) as { text?: unknown; tools?: unknown }
    return {
      ...(typeof value.text === 'string' ? { text: value.text.trim() } : {}),
      ...(Array.isArray(value.tools) ? { tools: value.tools.map((entry) => (typeof entry === 'string' ? entry.trim() : '')) } : {}),
    }
  } catch {
    return null
  }
}

interface PendingText {
  text: string
  tools: string[]
  parsed?: { text?: string; tools?: string[] }
}

async function translate(
  input: { config: ApiConfig; models?: ModelService },
  userId: string,
  texts: PendingText[],
): Promise<void> {
  if (texts.length === 0) return
  if (texts.every((entry) => entry.text === '' && entry.tools.every((tool) => tool === ''))) return
  const target = modelFor(input, userId, 'page', input.config.connectorDescribeModel || input.config.voicePolishModel || undefined)
  try {
    const result = await generateText({
      model: target.languageModel,
      system: '你把产品目录里的英文说明翻成简体中文：短、准确，专有名词和工具名保留英文，不解释、不加标点以外的内容。只输出 JSON，形状和输入相同，text 与 tools 数组逐项对应。',
      prompt: JSON.stringify(texts),
      temperature: 0,
      reasoning: 'none',
      maxOutputTokens: 1_500,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const rows = (() => {
      const start = result.text.indexOf('[')
      const end = result.text.lastIndexOf(']')
      if (start < 0 || end <= start) return [] as { text?: string; tools?: string[] }[]
      try {
        const value = JSON.parse(result.text.slice(start, end + 1)) as unknown
        return Array.isArray(value) ? value.map((entry) => parseReply(JSON.stringify(entry)) ?? {}) : []
      } catch {
        return []
      }
    })()
    // One text per call would be simpler, but detail pages ask for a description
    // plus every tool line at once; order is the only key we need.
    const single = texts.length === 1 ? parseReply(result.text) : null
    if (single) rows[0] = single
    texts.forEach((entry, index) => {
      entry.parsed = rows[index] ?? {}
    })
  } catch {
    // The page shows the original wording; the next open tries again.
  }
}

/** Translate missing pieces once per subject; concurrent callers share a run. */
export async function localize(
  input: { config: ApiConfig; models?: ModelService },
  userId: string,
  subject: string,
  fresh: LocalizeInput,
): Promise<Localized> {
  let row = await load(input.config, subject)
  // The first official wording wins; a tool line from a list page must not
  // replace the server's own description saved at install.
  if (fresh.original && !row.original) {
    row = { original: fresh.original, ...(chinese(fresh.original) ? { zh: fresh.original } : {}) }
  }
  if (fresh.body) row.body = fresh.body
  if (fresh.sourceUrl) row.sourceUrl = fresh.sourceUrl
  if (fresh.version !== undefined) row.version = fresh.version
  if (fresh.tools) row.tools = fresh.tools

  const tools = row.tools ?? []
  const missingDesc = (row.original ?? '') !== '' && !chinese(row.original ?? '') && !row.zh
  const missingTools = tools.filter((tool) => !chinese(tool.description) && !row.toolZh?.[tool.name])
  if (missingDesc || missingTools.length > 0) {
    let run = pending.get(subject)
    if (!run) {
      run = (async () => {
        const texts: PendingText[] = [
          {
            text: missingDesc ? row.original ?? '' : '',
            tools: missingTools.map((tool) => (chinese(tool.description) ? '' : tool.description)),
          },
        ]
        await translate(input, userId, texts)
        const parsed = texts[0]?.parsed ?? {}
        if (missingDesc && parsed.text) row.zh = parsed.text
        parsed.tools?.forEach((line, index) => {
          const tool = missingTools[index]
          if (tool && line) row.toolZh = { ...row.toolZh, [tool.name]: line }
        })
        await save(input.config, subject, row)
        return row
      })().finally(() => pending.delete(subject))
      pending.set(subject, run)
    }
    row = await run
  } else if (fresh.tools) {
    await save(input.config, subject, row)
  }

  return {
    body: row.body ?? '',
    description: (() => {
      const original = row.original ?? ''
      const zh = row.zh && row.zh.trim() !== '' ? row.zh : chinese(original) ? original : ''
      return { original, zh, translated: zh !== '' }
    })(),
    tools: (row.tools ?? []).map((tool) => ({
      ...tool,
      descriptionZh: row.toolZh?.[tool.name] ?? (chinese(tool.description) ? tool.description : ''),
    })),
  }
}

/** One call for a whole search page instead of one per row. */
export async function localizeLines(
  input: { config: ApiConfig; models?: ModelService },
  userId: string,
  entries: { subject: string; text: string }[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const rows = await Promise.all(entries.map(async (entry) => ({ entry, row: await load(input.config, entry.subject) })))
  const missing = rows.filter(({ entry, row }) => entry.text.trim() !== '' && !row.zh && !chinese(entry.text))
  for (const { entry, row } of rows) if (row.zh) out.set(entry.subject, row.zh)
  if (missing.length === 0) return out
  const batch = missing.slice(0, BATCH)
  const texts: PendingText[] = batch.map(({ entry }) => ({ text: entry.text, tools: [] }))
  await translate(input, userId, texts)
  await Promise.all(
    batch.map(async ({ entry }, index) => {
      const zh = texts[index]?.parsed?.text
      if (!zh) return
      out.set(entry.subject, zh)
      const row = await load(input.config, entry.subject)
      await save(input.config, entry.subject, { ...row, original: entry.text, zh })
    }),
  )
  return out
}
