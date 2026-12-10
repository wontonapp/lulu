/**
 * A picked element from a preview frame. The frame is untrusted, so every
 * field is bounded here before it reaches React, the composer or the Agent.
 */
export interface PreviewPick {
  pageId: string
  path: string
  selector: string
  tag: string
  id: string
  classes: string[]
  text: string
  html: string
  truncated: boolean
  rect: { x: number; y: number; width: number; height: number }
  viewport: { width: number; height: number }
}

export const MAX_PICKS = 5
const MAX_HTML = 2_048

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function num(value: unknown, max = 100_000): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(value, 0), max) : 0
}

export function parsePick(raw: unknown): PreviewPick | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  const rect = value.rect && typeof value.rect === 'object' ? (value.rect as Record<string, unknown>) : {}
  const viewport = value.viewport && typeof value.viewport === 'object' ? (value.viewport as Record<string, unknown>) : {}
  const tag = text(value.tag, 32).toLowerCase()
  if (tag === '') return null
  const classes = Array.isArray(value.classes)
    ? value.classes.filter((item): item is string => typeof item === 'string').slice(0, 20).map((item) => item.slice(0, 80))
    : []
  const pageId = text(value.pageId, 64)
  return {
    pageId,
    path: text(value.path, 300),
    selector: text(value.selector, 500),
    tag,
    id: text(value.id, 200),
    classes,
    text: text(value.text, 200),
    html: text(value.html, MAX_HTML),
    truncated: value.truncated === true,
    rect: { x: num(rect.x), y: num(rect.y), width: num(rect.width), height: num(rect.height) },
    viewport: { width: num(viewport.width), height: num(viewport.height) },
  }
}

/** `<button.buy> 立即购买`, devtools-ish but readable. */
export function pickLabel(pick: PreviewPick): string {
  const classes = pick.classes.length ? `.${pick.classes.slice(0, 2).join('.')}` : ''
  const id = pick.id ? `#${pick.id}` : ''
  const label = `<${pick.tag}${id}${classes}>`
  return pick.text ? `${label} ${pick.text}` : label
}

/**
 * Formatted for the Agent message. JSON is escaped so no pick field can close
 * the block early (`<` → `\u003c`); the UI hides the whole block.
 */
export function picksBlock(picks: PreviewPick[]): string {
  const json = JSON.stringify(picks).replaceAll('<', '\\u003c')
  return `<zing-picks>\n${json}\n</zing-picks>`
}

/** Only the preview frame's own window may drive the picker; its origin is "null". */
export function trustedPickMessage(event: Pick<MessageEvent, 'source'>, frame: { contentWindow: Window | null } | null): boolean {
  return event.source !== null && !!frame?.contentWindow && event.source === frame.contentWindow
}

const BLOCK = /<zing-picks>\n?([\s\S]*?)<\/zing-picks>/i

export interface ParsedMessage {
  text: string
  picks: PreviewPick[]
}

function parseBlock(body: string): PreviewPick[] {
  if (body.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(body) as unknown
      return Array.isArray(parsed) ? parsed.map(parsePick).filter((pick): pick is PreviewPick => pick !== null) : []
    } catch {
      return []
    }
  }
  // Messages from before the JSON block used a line-oriented format.
  const picks: PreviewPick[] = []
  for (const chunk of body.split(/\n(?=- 页面：)/)) {
    const selector = /选择器：([^\n]*)/.exec(chunk)?.[1] ?? ''
    const tag = /元素：<([a-z0-9-]+)/i.exec(chunk)?.[1] ?? ''
    if (!tag) continue
    const idAttr = / id="([^"]*)"/.exec(chunk)?.[1] ?? ''
    const classAttr = / class="([^"]*)"/.exec(chunk)?.[1] ?? ''
    const path = /页面：([^\n]*)/.exec(chunk)?.[1] ?? ''
    const label = /文字：([^\n]*)/.exec(chunk)?.[1] ?? ''
    picks.push({
      pageId: '',
      path,
      selector,
      tag: tag.toLowerCase(),
      id: idAttr,
      classes: classAttr ? classAttr.split(/\s+/).filter(Boolean) : [],
      text: label === '（无）' ? '' : label,
      html: '',
      truncated: /已截断/.test(chunk),
      rect: { x: 0, y: 0, width: 0, height: 0 },
      viewport: { width: 0, height: 0 },
    })
  }
  return picks
}

/** Splits the machine block out of a stored user message for display. */
export function splitPicks(text: string): ParsedMessage {
  const match = BLOCK.exec(text)
  if (!match) return { text, picks: [] }
  return { text: text.replace(BLOCK, '').trim(), picks: parseBlock(match[1] ?? '') }
}
