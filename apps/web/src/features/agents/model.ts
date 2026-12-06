/**
 * View model for the agent conversations. Wire events are folded into this by
 * the data layer; components here never talk to the API themselves.
 */
import type { Deliverable } from '@/lib/types'

export type AgentState = 'idle' | 'listening' | 'thinking' | 'working' | 'speaking' | 'waiting' | 'sleeping' | 'unavailable' | 'unknown'
export type ToolCategory = 'search' | 'browser' | 'code' | 'file' | 'context'

export type ActivityTarget =
  | { kind: 'domain'; value: string }
  | { kind: 'file'; name: string }
  | { kind: 'connector'; name: string }

export interface AgentClip {
  name: string
  url: string
  poster?: string | null
  kind?: 'image' | 'video'
}

/** A pet is just the shape the one Agent wears. */
export interface AgentPet {
  id: string
  name: string
  portrait: string | null
  portraitSmall: string | null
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
  text: string
  attachments: string[]
  at?: string | null
}

export interface PageRef {
  id: string
  title: string
  version: number
  kind: 'page' | 'deliverable'
  ext?: string
}

export type Bubble = (
  { kind: 'text'; text: string } | { kind: 'deliverable'; deliverable: Deliverable; page?: PageRef }
  | { kind: 'page'; page: PageRef }
  | { kind: 'file'; path: string; name: string; size: number; mime: string }
  | { kind: 'ask'; questionId: string; question: string; options?: string[]; answer?: string }
  /** A server line, not a reply: it links back to the side chat it came from. */
  | { kind: 'notice'; text: string; refTaskId: string | null }
) & { id?: string }

export interface TaskCard {
  id: string
  title: string
  status: string
  unread: boolean
}

export type RoundStatus = 'running' | 'done' | 'failed' | 'cancelled'

export interface Round {
  id: string
  user: RoundUser | null
  process: RoundProcess | null
  status: RoundStatus
  /** Why a round failed; values come from the backend. */
  category?: string | null
  bubbles: Bubble[]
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
  context_overflow: '对话太长，去模型设置把窗口调大或拆开聊',
  quota_exceeded: '到了用量上限，停下了',
}

export function failText(category: string | null | undefined): string {
  return (category && FAIL_TEXT[category]) || '出了点问题，没做成'
}

export interface Ask {
  questionId: string
  question: string
  options?: string[]
}

export interface SideChat {
  id: string
  title: string
  at: string | null
  status: string
  unread: boolean
}

export const STATE_TEXT: Record<AgentState, string> = {
  idle: '空闲',
  listening: '在听',
  thinking: '在干活',
  working: '在干活',
  speaking: '在干活',
  waiting: '在等你',
  sleeping: '空闲',
  unavailable: '空闲',
  unknown: '空闲',
}

export function stateWord(state: AgentState): string {
  if (state === 'waiting') return '在等你'
  if (state === 'working' || state === 'thinking' || state === 'speaking' || state === 'listening') return '在干活'
  return '空闲'
}

/** Side chat label: its title, else the same numbered name the sidebar shows. */
export function sideChatName(chat: SideChat | undefined, chats: SideChat[]): string {
  if (chat?.title) return chat.title
  const index = chat ? chats.findIndex((one) => one.id === chat.id) : -1
  return index >= 0 ? `旁聊 ${index + 1}` : '旁聊'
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
  return settled && settled !== 'unknown' ? settled : 'unknown'
}

const TOOL_STATUS: Record<ToolCategory, string> = {
  search: '在查资料',
  browser: '在开网页',
  code: '在写代码',
  file: '在整理文件',
  context: '在整理之前的对话',
}

const CONNECTOR_TEXT: Record<string, string> = {
  plan: '在列计划',
  ask: '在问你',
  remember: '在记下来',
  task: '在收尾',
  preview: '在做网页',
  deliver: '在交文件',
  file: '在找文件',
  'shell.run': '在跑代码',
  'python.run': '在跑代码',
  'web.search': '在查资料',
  'web.fetch': '在看网页',
  'browser.open': '在开网页',
  'preview.publish': '在发网页',
}

/** Narrow the wire activity target to the fields the status text uses. */
export function activityTarget(target: { kind: 'domain' | 'file' | 'connector'; value?: string; name?: string } | null): ActivityTarget | null {
  if (!target) return null
  if (target.kind === 'domain' && target.value) return { kind: 'domain', value: target.value }
  if (target.kind === 'file' && target.name) return { kind: 'file', name: target.name }
  if (target.kind === 'connector' && target.name) return { kind: 'connector', name: target.name }
  return null
}

export function activityText(kind: ToolCategory, target: ActivityTarget | null): string {
  if (target?.kind === 'domain') return `${kind === 'search' ? '在查' : '在开'} ${target.value}`
  if (target?.kind === 'file') return !target.name || target.name === '.' ? '在找文件' : `${kind === 'code' ? '在写' : '在看'} ${target.name}`
  if (target?.kind === 'connector') return CONNECTOR_TEXT[target.name] ?? CONNECTOR_TEXT[target.name.split('.')[0] ?? ''] ?? `在用 ${target.name}`
  return TOOL_STATUS[kind]
}

export function liveStatus(state: AgentState, tool?: ToolCategory | null, target?: ActivityTarget | null): string {
  if (state === 'working') {
    if (target?.kind === 'domain') return `${tool === 'search' ? '在查' : '在开'} ${target.value}`
    if (target?.kind === 'file') return `${tool === 'code' ? '在写' : '在看'} ${target.name}`
    if (target?.kind === 'connector') return CONNECTOR_TEXT[target.name] ?? CONNECTOR_TEXT[target.name.split('.')[0] ?? ''] ?? `在用 ${target.name}`
    return (tool && TOOL_STATUS[tool]) || '在干活'
  }
  if (state === 'thinking') return '在想'
  if (state === 'speaking') return '在说'
  if (state === 'waiting') return '在等你'
  if (state === 'listening') return '在听'
  if (state === 'sleeping') return '休息'
  return '空闲'
}

export function isBusy(state: AgentState): boolean {
  return state === 'working' || state === 'thinking' || state === 'speaking' || state === 'listening' || state === 'waiting'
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

export const DEFAULT_CHECK_LIST = '看看我的任务和定时任务有没有失败或在等我；我说过要做的事有没有到期'
export const MIN_CHECK_PER_DAY = 1
export const MAX_CHECK_PER_DAY = 48

export function presetOf(persona: string): string | null {
  return PERSONALITIES.find((preset) => preset.text === persona.trim())?.key ?? null
}

export function clampCheck(n: number): number {
  return Math.min(MAX_CHECK_PER_DAY, Math.max(MIN_CHECK_PER_DAY, Math.round(n)))
}
