import type { MessageReactionView } from './reactions.js'

/** Group chat shapes shared by API and web. */

/** `小明的噜噜`, with a space only after a Latin name to keep it readable. */
export function agentLabel(name: string): string {
  const clean = name.trim()
  return /[A-Za-z0-9]$/.test(clean) ? `${clean} 的噜噜` : `${clean}的噜噜`
}

/** `阿木的小白`; a lulu still on the default name is just 噜噜. */
export function luluLabel(owner: string, agent: string): string {
  const clean = agent.trim()
  const name = clean === '' || clean === '小助手' ? '噜噜' : clean
  return `${owner.trim()}的${name}`
}

/** One `@[...]` token in a group line, resolved against the current names. */
export interface GroupMentionView {
  /** `user:<id>` or `lulu:<id>`, as stored in the text. */
  token: string
  /** Current label; greys out when `gone`. */
  name: string
  agent: boolean
  /** The person has left or was removed from the group. */
  gone: boolean
}

export interface GroupSender {
  userId: string
  name: string
  /** `阿木的小白` when this row was said by that Agent. */
  agentName: string | null
  /** The owner's current pet when this row was said by that Agent. */
  image: string | null
}

export interface GroupMember {
  userId: string
  name: string
  username: string
  joined: boolean
  /** Stable identity of the person, `user:<id>` in a line. */
  code: string
  /** `阿木的小白`; stable identity of their lulu, `lulu:<id>` in a line. */
  agentName: string
  agentCode: string
  /** The owner's pet portrait. */
  image: string | null
  owner: boolean
  me: boolean
}

export interface GroupMessageView {
  id: string
  seq: number
  clientId?: string | null
  read?: boolean
  role: 'user' | 'assistant' | 'system'
  text: string
  /** Server-decided gray-line category; public copy is in the web shell. */
  notice?: string | null
  noticeArg?: string | null
  attachments: string[]
  reactions?: MessageReactionView[]
  createdAt: string
  mine: boolean
  agent: boolean
  sender: GroupSender | null
  mentions: GroupMentionView[]
}

import type { StatusNote } from './status-note.js'

export interface GroupView {
  id: string
  taskId: string
  name: string
  ownerId: string
  owner: boolean
  joined: boolean
  muted: boolean
  trusted: boolean
  statusNotes: StatusNote[]
  members: GroupMember[]
  /** This viewer's daily cap for this group; null when unset. */
  myLimit: { points: number; action: 'pause' | 'remind' } | null
  /** Average points one answer costs here (site-wide group average when empty). */
  avgPoints: number
  /** Suggested daily caps; the last slot is unlimited. */
  tiers: number[]
  typing: string[]
  messages: GroupMessageView[]
  /** Read boundary at open; fetches pass it back as `since`. */
  readSeq: number
  unread: number
  firstUnreadId: string | null
  firstUnreadSeq: number | null
  /** Highest seq any other member has read, for live ticks. */
  peersReadSeq?: number
}

export interface GroupSummary {
  id: string
  name: string
  memberCount: number
  images: string[]
  lastMessage: string | null
  unread: number
  /** Earliest unread message that mentions me, cleared on read. */
  mentionId: string | null
  trusted: boolean
  typing: string[]
  updatedAt: string
}

export interface GroupInvite {
  id: string
  name: string
  inviter: string
  memberCount: number
  images: string[]
  createdAt: string
}

export interface GroupLimitsPayload {
  points: number | null
  /** Daily cap used while `points` is null. */
  defaultPoints: number
  action: 'pause' | 'remind'
  text: string
}

/** The waiting room behind one four-digit code. */
export interface FaceCodeView {
  code: string
  /** Epoch millis; the code stops pointing anywhere after this. */
  expiresAt: number
  /** Set once the first person entered. */
  groupId: string | null
  owner: string | null
  full: boolean
  members: FaceWaiterView[]
}

export interface FaceWaiterView {
  userId: string
  name: string
  image: string | null
  me: boolean
}
