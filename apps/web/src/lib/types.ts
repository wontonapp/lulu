import type { PlanStep, TaskStatus } from '@cellar/shared'

export type { PlanStep, TaskStatus }

export interface Quota {
  maxConcurrentTasks?: number
  maxStorageBytes?: number
  maxCpu?: number
  maxMemoryMb?: number
}

export interface User {
  id: string
  username: string
  displayName?: string | null
  role: 'admin' | 'member' | string
  systemKind?: string | null
  disabled?: boolean
  quota?: Quota
  notifyWebhook?: string | null
  createdAt?: string
}

export interface Profile {
  name: string
  occupation: string
  reply: string
  timezone: string
  defaultTimezone: string
  memoryEnabled: boolean
  cardIntro: string
  humanButton: 'all' | 'starred' | 'off'
}

export interface Memory {
  id: string
  text: string
  scope: 'about_me' | 'agent'
  origin?: string | null
  sourceTaskId?: string | null
  createdAt: string
}

export interface Deliverable {
  id?: string
  deliverableId?: string
  name: string
  path: string
  size: number
  mime: string
  createdAt?: string
}

export interface Task {
  id: string
  title?: string | null
  prompt: string
  kind?: 'main' | 'side' | 'task' | 'cobuild'
  parentId?: string | null
  status: TaskStatus | string
  pinned?: boolean
  archived?: boolean
  projectId?: string | null
  projectName?: string | null
  createdAt: string
  updatedAt?: string
  finishedAt?: string | null
  durationMs?: number | null
  queuePosition?: number | null
  plan?: { steps: PlanStep[] } | null
  deliverables?: Deliverable[]
  unread?: boolean
  error?: { code?: string; category?: string; message?: string } | string | null
  owner?: { id: string; username: string; displayName?: string } | string | null
}

export interface Project {
  id: string
  name: string
  description: string
  requirements?: string
  icon: string
  color: string
  role: 'owner' | 'edit' | 'read'
  owner?: { id: string; username: string; displayName?: string } | null
  taskCount?: number
  createdAt: string
  updatedAt: string
}

export interface ProjectMember {
  id: string
  username: string
  displayName?: string
  access: 'owner' | 'edit' | 'read'
}

export interface ProjectFile {
  name: string
  path: string
  type: 'file' | 'dir'
  size: number
  mtime: string
}

export interface ProjectDetail {
  project: Project
  members: ProjectMember[]
}

export interface Message {
  id: string
  role: 'user' | 'assistant'
  text: string
  createdAt: string
  streaming?: boolean
  attachments?: string[]
}

export interface TaskDetail {
  task: Task
  plan?: { steps: PlanStep[] } | null
  messages?: Message[]
  deliverables?: Deliverable[]
  share?: { token: string; url: string } | null
  /** The signed-in user owns this task (server-computed). */
  canEdit?: boolean
  /** Read boundary at open; refetches pass it back as `since`. */
  readAt?: number
  unread?: number
  firstUnreadRoundId?: string | null
  firstUnreadAt?: string | null
}

export interface ScheduleRun {
  id: string
  taskId: string | null
  status: 'created' | 'error' | 'skipped'
  error: string | null
  scheduledFor: string
  createdAt: string
}

export interface Schedule {
  id: string
  title: string
  prompt: string
  cron: string
  timezone: string
  status: 'active' | 'paused'
  nextRunAt: string | null
  lastRunAt: string | null
  sourceTaskId: string | null
  owner?: { username: string; displayName?: string } | null
  createdAt: string
  runs: ScheduleRun[]
}

export interface Notification {
  id: string
  kind: string
  title: string
  body: string
  agentName?: string | null
  avatar?: string | null
  taskId: string | null
  scheduleId: string | null
  read: boolean
  dmId: string | null
  groupId: string | null
  createdAt: string
}

export interface Template {
  id: string
  title: string
  description: string
  prompt: string
  slot: string | null
  icon: string | null
  builtin: boolean
  public: boolean
  uses: number
  owner: string | null
  createdAt: string
}

export interface DirEntry {
  name: string
  path: string
  type: 'file' | 'dir' | 'symlink'
  size: number
  mtime: string
}

export interface Health {
  status?: string
  version?: string
  model?: string
  exec?: { mode?: string }
  queue?: unknown
  tasks?: unknown
}

export const ACTIVE_STATUSES = new Set(['queued', 'running', 'waiting_user', 'interrupted'])

export function taskTitle(task: Pick<Task, 'title' | 'prompt'>): string {
  // The API's title is the prompt itself, and some lists (admin tasks) carry only the title.
  const source = task.title?.trim() || (task.prompt ?? '').trim()
  // Prompts often open with the goal and then list requirements: "做一个番茄钟网页并发布预览。要求：…".
  // Only full-width enders split, so URLs ("?q=", "0.69") stay whole.
  const firstLine = source.split('\n')[0] ?? ''
  const sentence = firstLine.split(/[。！？]/)[0]?.trim() ?? ''
  const head = sentence.length >= 4 ? sentence : firstLine
  return head.length > 48 ? `${head.slice(0, 48)}…` : head || '未命名任务'
}

export interface ConnectorTool {
  name: string
  title?: string
  description: string
}

export interface ConnectorView {
  id: string
  kind: 'mcp_remote' | 'mcp_stdio' | 'skill' | 'email'
  source: string
  catalogId: string | null
  name: string
  ref: string
  version: string | null
  domains: string[]
  tools: ConnectorTool[]
  enabled: boolean
  status: 'active' | 'update_available' | 'error' | 'disconnected'
  error: { category: string; message: string } | null
  hint: string
  lastTestAt: number | null
  createdAt: number
}

export interface WechatLinkView {
  linked: true
  hint: string
  status: 'active' | 'expired' | 'error' | 'disconnected'
  error: { category: string; message: string } | null
  notify: boolean
  notifyAgent: boolean
  createdAt: number
  lastMessageAt: number | null
}

export interface LoginView {
  id: string
  status: 'wait' | 'scaned' | 'need_verifycode' | 'verify_code_blocked' | 'expired' | 'confirmed' | 'blocked' | 'error'
  qr: string | null
  expiresAt: number
  error: string | null
}

export interface WechatView {
  link: WechatLinkView | null
  login: LoginView | null
}

export interface CatalogField {
  key: string
  label: string
  placeholder?: string
  secret?: boolean
  value?: string
  hint?: string
  optional?: boolean
}
