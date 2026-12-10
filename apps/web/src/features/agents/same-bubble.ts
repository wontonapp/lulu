import type { Bubble } from './model'

/**
 * Whether a bubble from the live stream is one the rounds table already has.
 * A round that is still open is replayed on every visit, so a kind missing
 * here shows twice; the switch is exhaustive to make a new kind fail to compile
 * until it is given a rule.
 */
export function sameBubble(stored: Bubble, live: Bubble): boolean {
  if (stored.kind !== live.kind) return false
  switch (live.kind) {
    case 'text':
      return stored.kind === 'text' && (stored.id === live.id || stored.text === live.text)
    case 'page':
      return stored.kind === 'page' && stored.page.id === live.page.id
    case 'ask':
      return stored.kind === 'ask' && stored.questionId === live.questionId
    case 'owner_ask':
      return stored.kind === 'owner_ask' && stored.requestId === live.requestId
    case 'deliverable':
      return stored.kind === 'deliverable' && stored.deliverable.id === live.deliverable.id
    case 'file':
      return stored.kind === 'file' && stored.path === live.path
    case 'notice':
      return stored.kind === 'notice' && stored.text === live.text
    case 'image':
      return stored.kind === 'image' && stored.imageId === live.imageId
    default:
      return live satisfies never
  }
}
