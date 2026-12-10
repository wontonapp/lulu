/**
 * What the right side of every chat input shows and says. The pages hand over
 * their state; which button holds the one place at the end of the line,
 * whether it can be pressed and which hint sits in the empty box is decided
 * here and nowhere else.
 */

export interface ComposerState {
  /** The agent is running or queued. Waiting for an answer is not work. */
  working: boolean
  /** This chat has a way to stop the work; private and group chats do not. */
  canStop: boolean
  /** A sentence, an attachment or anything else the page would send along. */
  hasInput: boolean
  sending: boolean
  /** Sending is possible here at all. */
  canSend?: boolean
}

/** Stop and send share one place: an empty box while the agent works stops it; anything typed is an interjection. */
export type ComposerAction = { action: 'stop' } | { action: 'send'; disabled: boolean }

export function composerActions({ working, canStop, hasInput, sending, canSend = true }: ComposerState): ComposerAction {
  // A line still going out keeps send in place: the box is already empty, and a stop
  // springing up under a second tap would end the work the line was meant to steer.
  if (working && canStop && !hasInput && !sending) return { action: 'stop' }
  return { action: 'send', disabled: sending || !canSend || !hasInput }
}

/** Typed text, attachments and what the page adds (a selection, a template file) count as something to send. */
export function hasInput(text: string, ...counts: number[]): boolean {
  return text.trim() !== '' || counts.some((count) => count > 0)
}

export type ChatPhase = 'idle' | 'working' | 'asking' | 'fresh'
export type DmPhase = 'agentReplying' | 'peerReplying' | 'humanAsked' | 'takeover' | 'idle'
export type GroupPhase = 'idle' | 'paused'

export const CHAT_HINTS: Record<Exclude<ChatPhase, 'fresh'>, string> = {
  idle: '说点什么',
  working: '插话或追问',
  asking: '回答噜噜的问题',
}

export function chatPhase({ working, asking, fresh }: { working: boolean; asking: boolean; fresh: boolean }): ChatPhase {
  return fresh ? 'fresh' : asking ? 'asking' : working ? 'working' : 'idle'
}

/** A fresh side chat asks for something else, so its hint carries the name. */
export function chatHint(phase: ChatPhase, freshHint: string): string {
  return phase === 'fresh' ? freshHint : CHAT_HINTS[phase]
}

export function dmPhase({ peerTakeover, agentFirst, humanAsked, takeover }: { peerTakeover: boolean; agentFirst: boolean; humanAsked: boolean; takeover: boolean }): DmPhase {
  if (peerTakeover) return agentFirst ? 'agentReplying' : 'peerReplying'
  return humanAsked ? 'humanAsked' : takeover ? 'takeover' : 'idle'
}

export function groupPhase(muted: boolean): GroupPhase {
  return muted ? 'paused' : 'idle'
}
