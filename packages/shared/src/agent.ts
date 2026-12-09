/** Wire contract for the single user Agent, its chats and rounds. */

export const CHAT_KINDS = ['main', 'side', 'task'] as const
export type ChatKind = (typeof CHAT_KINDS)[number]

export const AGENT_STATES = ['idle', 'working', 'waiting'] as const
export type AgentState = (typeof AGENT_STATES)[number]

export const AGENT_TOOL_KINDS = ['search', 'browser', 'code', 'file', 'context'] as const
export type AgentToolKind = (typeof AGENT_TOOL_KINDS)[number]

export const ROUND_ERROR_CATEGORIES = [
  'transport_unavailable',
  'permission_denied',
  'connector_missing',
  'upstream_error',
  'invalid_input',
  'stopped_by_user',
  'context_overflow',
  'quota_exceeded',
  'step_limit',
] as const
export type RoundErrorCategory = (typeof ROUND_ERROR_CATEGORIES)[number]

export const AGENT_REACTIONS = ['happy', 'sorry', 'greet'] as const
export type AgentReaction = (typeof AGENT_REACTIONS)[number]

export const BUBBLE_TYPES = ['text', 'deliverable', 'page', 'file', 'ask', 'owner_ask'] as const
export type BubbleType = (typeof BUBBLE_TYPES)[number]

/** The avatar currently shown for the Agent. */
export interface AgentPet {
  id: string
  name: string
  portrait: string | null
  portraitSmall: string | null
}

export interface AgentView {
  mainChatId: string
  name: string
  persona: string
  activePetId: string | null
  pet: AgentPet | null
  state: AgentState
  tool: AgentToolKind | null
  reaction: AgentReaction | null
  unread: number
}

export interface AgentPatch {
  name?: string
  persona?: string
  activePetId?: string | null
}

/** One entry in the side-chat list; the main chat is `AgentView` itself. */
export interface ChatSummary {
  id: string
  kind: ChatKind
  title: string | null
  lastMessage: string | null
  status: string
  unread: boolean
  updatedAt: string
}

export interface AgentChats {
  chats: ChatSummary[]
}

/** Address-book payload: the one agent plus its side chats and task cards. */
export interface AgentOverview {
  agent: AgentView
  chats: ChatSummary[]
  tasks: ChatSummary[]
}

export interface RoundSummary {
  tools: number
  durationMs: number
  ok: boolean
  /** Human-readable detail; the category is shown first. */
  error?: string
  category?: RoundErrorCategory
}

export interface RoundView {
  id: string
  status: 'running' | 'done' | 'failed' | 'cancelled'
  startedAt: string
  finishedAt: string | null
  summary: RoundSummary | null
}

export interface BubbleView {
  id: string
  roundId: string
  type: BubbleType
  text: string | null
  deliverableId?: string
  pageId?: string
  filePath?: string
  questionId?: string
  createdAt: string
}

export interface RoundHistory {
  rounds: { round: RoundView; bubbles: BubbleView[] }[]
}

export interface AgentMemory {
  id: string
  text: string
  scope: 'about_me' | 'agent'
  createdAt: string
}

export interface AgentMemories {
  enabled: boolean
  memories: AgentMemory[]
}

/** The only things a working step may expose; never raw arguments or tokens. */
export const AGENT_STEP_KINDS = [
  'search',
  'browse',
  'file-read',
  'file-write',
  'code',
  'image',
  'video',
  'connector',
  'skill',
  'subtask',
  'ask',
  'plan',
  'other',
] as const
export type AgentStepKind = (typeof AGENT_STEP_KINDS)[number]

export const AGENT_STEP_STATUSES = ['running', 'done', 'failed', 'waiting', 'stopped', 'unknown'] as const
export type AgentStepStatus = (typeof AGENT_STEP_STATUSES)[number]

export type AgentStepTarget =
  | { kind: 'count'; value: number; unit: 'hits' | 'percent' }
  | { kind: 'domain'; value: string }
  | { kind: 'file'; name: string; path: string; size?: number; mime?: string }
  | { kind: 'connector'; id: string; name: string; readOnly: boolean }
  | { kind: 'task'; id: string }
  | { kind: 'page'; id: string; title: string }
  | { kind: 'image'; deliverableId?: string; prompt: string }
  | { kind: 'url'; value: string }

export type AgentToolTarget =
  | { kind: 'domain'; value: string }
  | { kind: 'file'; name: string }
  | { kind: 'connector'; name: string }

export interface AgentStepDetailSearch {
  query: string
  total: number
  hits: { title: string; url: string; site: string }[]
}
export interface AgentStepDetailBrowse {
  pageTitle: string
  site: string
  url: string
}
export interface AgentStepDetailFile {
  name: string
  path: string
  size: number | null
  bytesWritten?: number
  action: 'read' | 'list' | 'write' | 'edit' | 'deliver'
}
export interface AgentStepDetailCode {
  language: 'shell' | 'python'
  summary: string
  tail: string
  exitCode: number | null
  truncated: boolean
}
export interface AgentStepDetailImage {
  prompt: string
  count: number
  deliverableIds: string[]
  failed: number
}
export interface AgentStepDetailConnector {
  connector: string
  readOnly: boolean
  result: string
}
export interface AgentStepDetailSubtask {
  taskId: string
  title: string
  progress: number
  status: string
}
export interface AgentStepDetailAsk {
  question: string
  options: string[]
}
export interface AgentStepDetailText {
  result: string
}

export interface ActivityStep {
  id: string
  roundId: string
  ownerUserId: string
  seq: number
  kind: AgentStepKind
  status: AgentStepStatus
  title: string
  target: AgentStepTarget | null
  startedAt: string
  endedAt: string | null
  durationMs: number | null
  error: string | null
  errorCode: string | null
  detail:
    | AgentStepDetailSearch
    | AgentStepDetailBrowse
    | AgentStepDetailFile
    | AgentStepDetailCode
    | AgentStepDetailImage
    | AgentStepDetailConnector
    | AgentStepDetailSubtask
    | AgentStepDetailAsk
    | AgentStepDetailText
    | null
  /** A human-only line; never sent to the model. */
  note: string | null
}

export interface ActivityTask {
  id: string
  title: string
  status: string
  progress: number
}

/** One dispatched batch. A task waiting for an answer is neither done nor being worked on. */
export interface ActivityBatch {
  total: number
  done: number
  working: number
  waiting: number
}

export interface ActivityQuota {
  rule: string
  period: 'hour' | 'day' | 'week'
  limit: number
  used: number
  resetsAt: string
  paused: boolean
}

export interface AgentActivity {
  roundId: string | null
  steps: ActivityStep[]
  stepCount?: number
  tasks: ActivityTask[]
  /** The latest dispatch batch that still has active cards. */
  batch: ActivityBatch | null
  quota: ActivityQuota | null
  /** Input tokens of the session's latest first step against the model's window; null when no turn has run yet. */
  context: { used: number; window: number } | null
  updatedAt: string
}

export interface HeartbeatSettings {
  enabled: boolean
  quietHours: string
  list: string
  intervalMinutes: number
}

/** A BYOK model with the user-visible context budget. */
export interface ModelInfo {
  id: string
  contextWindow: number
  maxOutput: number
}

export interface ModelLimitsBody {
  model: string
  contextWindow?: number
  maxOutput?: number
}

export const USAGE_PURPOSES = ['chat', 'compact', 'history', 'check', 'task', 'cobuild', 'voice', 'image', 'predict_followup', 'predict_autocomplete'] as const
export type UsagePurpose = (typeof USAGE_PURPOSES)[number]

/** Who caused a model call; friend/group ids come with A41. */
export type UsageScope = 'self' | `friend:${string}` | `group:${string}`
