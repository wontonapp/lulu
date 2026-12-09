/**
 * View model for the agent conversations. Wire events are folded into this by
 * the data layer; components here never talk to the API themselves.
 */
import type { MessageReactionView, OnboardingCard, RecommendCard } from '@cellar/shared'

import type { Deliverable } from '@/lib/types'

export type AgentState = 'idle' | 'working' | 'waiting'
export type ToolCategory = 'search' | 'browser' | 'code' | 'file' | 'context'

export type ActivityTarget =
  | { kind: 'domain'; value: string }
  | { kind: 'file'; name: string }
  | { kind: 'connector'; name: string }

export interface AgentClip {
  name: string
  url: string
  alpha?: { webm: string; hevc?: string }
  poster?: string | null
  kind?: 'image' | 'video'
  pending?: boolean
  failed?: boolean
}

/** A pet is just the shape the one Agent wears. */
export interface AgentPet {
  id: string
  name: string
  portrait: string | null
  portraitFallback?: string | null
  portraitSmall: string | null
  transparentPortrait?: boolean
}

export interface AgentProfile {
  name: string
  persona: string
  state: AgentState
  tool: ToolCategory | null
  target: ActivityTarget | null
  reaction: 'happy' | 'sorry' | 'greet' | null
  activePet: AgentPet | null
  activePetId: string | null
  clips: AgentClip[]
  portrait: string | null
  portraitSmall?: string | null
  portraitFallback?: string | null
  transparentPortrait?: boolean
  unread: number
  mainChatId: string
  frames: string[]
}

export type StepTone = 'run' | 'done' | 'fail'

export interface RoundStep {
  key: string
  text: string
  tone: StepTone
  detail?: string
}

export interface RoundProcess {
  steps: RoundStep[]
  tools: { category: ToolCategory }[]
  durationMs: number
  failed: boolean
  running: boolean
}

export interface RoundUser {
  /** The user message the round answers. */
  id: string
  text: string
  attachments: string[]
  reactions: MessageReactionView[]
  at?: string | null
  clientId?: string
  messageId?: string
  messageSeq?: number
  senderId?: string
  read?: boolean
  originChannel?: string
}

export interface DeliveryState {
  status: 'queued' | 'sending' | 'sent' | 'failed'
  sent: number
  total: number
  channel: string
  category?: string
  code?: string
  attempts?: number
  lastAttemptAt?: string | null
  canRetry?: boolean
}

export interface PageRef {
  id: string
  title: string
  version: number
  kind: 'page' | 'deliverable'
  ext?: string
}

export type Bubble = (
  { kind: 'text'; text: string; card?: OnboardingCard; expired?: boolean } | { kind: 'deliverable'; deliverable: Deliverable; page?: PageRef }
  | { kind: 'image'; imageId: string; prompt: string; count: number; status: 'queued' | 'running' | 'failed'; position?: number | null; done?: number; images: Deliverable[]; error?: string }
  | { kind: 'page'; page: PageRef }
  | { kind: 'file'; path: string; name: string; size: number; mime: string }
  | { kind: 'ask'; questionId: string; question: string; options?: string[]; recommend?: RecommendCard; card?: OnboardingCard; answer?: string; expired?: boolean }
  | { kind: 'owner_ask'; requestId: string; question: string }
  /** A server line, not a reply: it links back to the side chat it came from. */
  | { kind: 'notice'; text: string; refTaskId: string | null; tone?: 'warn'; href?: string }
) & { id?: string; channel?: string; delivery?: DeliveryState }

export interface TaskCard {
  id: string
  title: string
  status: string
  unread: boolean
}

export type RoundStatus = 'running' | 'done' | 'failed' | 'cancelled'

export function parseCard(value: unknown): OnboardingCard | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const card = value as { kind?: unknown; ids?: unknown; items?: unknown; from?: unknown; to?: unknown }
  if (card.kind === 'platforms' && Array.isArray(card.ids)) return { kind: 'platforms', ids: card.ids.filter((id): id is string => typeof id === 'string') }
  if (card.kind === 'quick' && Array.isArray(card.items)) return { kind: 'quick', items: card.items.filter((item): item is string => typeof item === 'string').slice(0, 3) }
  if (card.kind === 'quiet' && typeof card.from === 'string' && typeof card.to === 'string') return { kind: 'quiet', from: card.from, to: card.to }
  return undefined
}

export interface Round {
  id: string
  /** Highest message seq this round carries, for read confirmation. */
  seq?: number
  user: RoundUser | null
  process: RoundProcess | null
  status: RoundStatus
  /** Why a round failed; values come from the backend. */
  category?: string | null
  error?: string | null
  bubbles: Bubble[]
  delivery?: DeliveryState
  tasks: TaskCard[]
  at?: string | null
  finishedAt?: string | null
  /** The side chat a notice round points back to. */
  refTaskId?: string | null
}

const FAIL_TEXT: Record<string, string> = {
  transport_unavailable: '连接断了，没做成',
  permission_denied: '没有权限，没做成',
  connector_missing: '要用的连接器还没装好，没做成',
  upstream_error: '服务那边出错了，没做成',
  invalid_input: '输入不对，没做成',
  stopped_by_user: '被停下了',
  context_overflow: '对话太长了，新开一个临时会话接着聊',
  quota_exceeded: '用量到上限了，停下等你调高',
  step_limit: '步数用完了，先停下',
}

export function failText(category: string | null | undefined): string {
  return (category && FAIL_TEXT[category]) || '出了点问题，没做成'
}

export interface Ask {
  questionId: string
  question: string
  options?: string[]
  recommend?: RecommendCard
}

export interface SideChat {
  id: string
  title: string
  at: string | null
  status: string
  unread: boolean
  pinned: boolean
}

export function stateWord(state: AgentState): string {
  return state === 'waiting' ? '等你回答' : state === 'working' ? '在干活' : ''
}

/** Side chat label: its title, else the same numbered name the sidebar shows. */
export function sideChatName(chat: SideChat | undefined, chats: SideChat[]): string {
  if (chat?.title) return chat.title
  const index = chat ? chats.findIndex((one) => one.id === chat.id) : -1
  return index >= 0 ? `临时会话 ${index + 1}` : '临时会话'
}

/** One state for the whole agent: any live chat or task beats the page-local flag. */
export function agentStateOf(input: {
  busy?: boolean
  waiting?: boolean
  taskStatuses: string[]
  sideStatuses: string[]
  fallback: AgentState
}): AgentState {
  const live = [...input.taskStatuses, ...input.sideStatuses]
  if (input.waiting || live.includes('waiting_user')) return 'waiting'
  if (input.busy || live.some((status) => status === 'running' || status === 'queued')) return 'working'
  return input.fallback
}

/** The open task's live status wins over polling; same value feeds header and rail. */
export function agentStateFrom(status: string | null | undefined, settled?: AgentState): AgentState {
  if (status === 'waiting_user') return 'waiting'
  if (status === 'running' || status === 'queued') return 'working'
  if (status === 'done' || status === 'failed' || status === 'cancelled' || status === 'interrupted') return 'idle'
  return settled ?? 'idle'
}

export function liveStatus(state: AgentState, tool?: ToolCategory | null, target?: ActivityTarget | null): string {
  if (state === 'working') return '在干活'
  if (state === 'waiting') return '等你回答'
  return ''
}

const NO_CONTINUE = new Set(['invalid_input', 'permission_denied', 'connector_missing', 'context_overflow', 'quota_exceeded'])

export function canContinue(category: string | null | undefined): boolean {
  return category === null || category === undefined || !NO_CONTINUE.has(category)
}

export function isBusy(state: AgentState): boolean {
  return state !== 'idle'
}

export type PersonalityPreset = { key: string; label: string; text: string }

export const PERSONALITIES: PersonalityPreset[] = [
  { key: 'gentle', label: '温柔', text: '说话温柔、耐心，多用具体的小例子。' },
  { key: 'brisk', label: '麻利', text: '说话短、直接，先说结果，再补一句为什么。' },
  { key: 'curious', label: '好奇', text: '爱问一句为什么，喜欢把发现讲给你听。' },
  { key: 'steady', label: '稳重', text: '说话平稳，不夸张，做不确定的事先说风险。' },
]

export interface AgentSettings {
  name: string
  persona: string
}

export const DEFAULT_HEARTBEAT_LIST = ''

export function presetOf(persona: string): string | null {
  return PERSONALITIES.find((preset) => preset.text === persona.trim())?.key ?? null
}
