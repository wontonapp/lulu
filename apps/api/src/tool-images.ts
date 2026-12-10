import type { ModelMessage } from 'ai'

/** An image a tool wants the model to see on the next step. */
export interface ToolImage {
  /** Short human label, e.g. the screenshot name or file path. */
  label: string
  mime: string
  data: Uint8Array
}

const PREFIX = '图片：'
const KEEP = 2
const TRIM_AT = 4

function labelOf(message: ModelMessage): string | null {
  if (message.role !== 'user' || typeof message.content === 'string') return null
  const first = message.content[0]
  if (first?.type !== 'text' || !first.text.startsWith(PREFIX)) return null
  if (!message.content.some((part) => part.type === 'file')) return null
  return first.text.slice(PREFIX.length).replace(/（下面这张图是刚看到的画面）$/, '')
}

export function imageMessage(image: ToolImage): ModelMessage {
  return {
    role: 'user',
    content: [
      { type: 'text', text: `${PREFIX}${image.label}（下面这张图是刚看到的画面）` },
      { type: 'file', mediaType: image.mime, data: { type: 'data', data: image.data } },
    ],
  }
}

/** Keeps only the newest images; older ones stay as a one-line record. */
export function pruneImages(messages: ModelMessage[], keep = KEEP): void {
  const withImages: number[] = []
  messages.forEach((message, index) => {
    if (labelOf(message) !== null) withImages.push(index)
  })
  // Trim in one batch: rewriting earlier positions on every new image would
  // break the implicit prefix cache after each shot.
  if (withImages.length <= TRIM_AT) return
  while (withImages.length > keep) {
    const index = withImages.shift()!
    const message = messages[index]!
    const label = labelOf(message) ?? ''
    messages[index] = { role: 'user', content: `已看过的图片 ${label}` }
  }
}
