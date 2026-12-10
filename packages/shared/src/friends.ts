import type { MessageReactionView } from './reactions.js'

import type { CobuildTitle } from './events.js'
/** Public-business-card and contact shapes shared by API and web. */

export const HUMAN_BUTTONS = ['all', 'starred', 'off'] as const
export type HumanButton = (typeof HUMAN_BUTTONS)[number]

export type ContactStatus = 'pending_out' | 'pending_in' | 'accepted' | 'blocked'

/**
 * Card fields follow A2A's Agent Card where they overlap (`name`,
 * `description`, `skills`), so a remote agent can be plugged in later.
 */
export interface FriendCardSkill {
  id: string
  name: string
  description: string
}

export interface FriendCard {
  userId: string
  name: string
  username: string
  description: string
  skills: FriendCardSkill[]
  titles: CobuildTitle[]
  image: string | null
  /** External agent endpoint; null while everyone is local. */
  address: string | null
  local: boolean
  humanButton: HumanButton
}

export interface ContactView {
  userId: string
  name: string
  username: string
  image: string | null
  status: ContactStatus
  starred: boolean
  trusted: boolean
  dmId: string | null
  dmTaskId: string | null
  lastMessage: string | null
  unread: number
  updatedAt: string
}

export interface ContactSearchHit {
  card: FriendCard
  status: ContactStatus | null
  starred: boolean
  trusted: boolean
}

export interface DmPeer {
  userId: string
  name: string
  username: string
  image: string | null
  humanButton: HumanButton
}

export interface DmMessageView {
  id: string
  clientId?: string | null
  seq: number
  read?: boolean
  role: 'user' | 'assistant'
  text: string
  /** Server-decided gray-line category; public copy is in the web shell. */
  notice?: string | null
  noticeArg?: string | null
  attachments: string[]
  createdAt: string
  mine: boolean
  /** Assistant rows carry the answering Agent's display label. */
  agent: boolean
  agentName: string | null
  reactions?: MessageReactionView[]
}

import type { StatusNote } from './status-note.js'

export interface DmView {
  id: string
  taskId: string
  peer: DmPeer
  /** Epoch ms; 0 when the Agent answers. */
  takeoverUntil: number
  /** This viewer pressed 找本人聊 and nobody answered yet. */
  humanAsked: boolean
  /** Epoch ms until the peer's handover ends; 0 when their Agent answers. */
  peerTakeoverUntil: number
  /** The peer is answering by hand right now. */
  peerTakeover: boolean
  introSeen: boolean
  typing: boolean
  /** Label of the Agent typing, for `typing`. */
  typingName: string | null
  /** The peer lets this viewer press "找本人聊" right now. */
  mayAskHuman: boolean
  trusted: boolean
  statusNotes: StatusNote[]
  messages: DmMessageView[]
  /** Read boundary at open; fetches pass it back as `since`. */
  readSeq: number
  peerReadSeq?: number
  unread: number
  firstUnreadId: string | null
  firstUnreadSeq: number | null
}
