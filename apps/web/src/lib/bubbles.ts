import type { Bubble } from '../features/agents/model'

/** Identity of a bubble for history/live merging: same content, same bubble. */
function bubbleKey(bubble: Bubble): string {
  switch (bubble.kind) {
    case 'text':
      return `t:${bubble.text}`
    case 'notice':
      return `n:${bubble.text}`
    case 'page':
      return `p:${bubble.page.id}`
    case 'ask':
      return `a:${bubble.questionId}`
    case 'owner_ask':
      return `o:${bubble.requestId}`
    case 'file':
      return `f:${bubble.path}`
    case 'deliverable':
      return `d:${bubble.deliverable.id}`
    case 'image':
      return `i:${bubble.imageId}`
  }
}

/** Keeps the first bubble of each identity; the wire may deliver one twice. */
export function dedupeBubbles(bubbles: Bubble[]): Bubble[] {
  const seen = new Set<string>()
  return bubbles.filter((bubble) => {
    const key = bubbleKey(bubble)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
