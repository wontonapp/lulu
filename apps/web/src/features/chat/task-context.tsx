import { createContext, useContext } from 'react'

import type { TaskView } from '@/lib/task-view'

export type Surface = 'terminal' | 'browser' | 'files' | 'preview'

export interface TaskContextValue {
  taskId: string | null
  view: TaskView
  /** True while the timeline shows a past step; inputs are read-only then. */
  replaying: boolean
  running: boolean
  projectId: string | null
  canSaveToProject: boolean
  openSurface: (surface: Surface, path?: string) => void
  answer: (text: string) => Promise<void>
  install: (item: { source: string; ref: string }, proposalId: string) => Promise<string>
  /** True when a fresh link was minted and opened. */
  mintPreview: () => Promise<boolean>
  saveToProject: (deliverableId: string) => Promise<void>
  /** A side-chat reply goes to the main chat; only the owner of a side chat may. */
  toMain: (roundId: string) => Promise<void>
  canToMain: boolean
  retryDelivery: (roundId: string) => Promise<void>
  /** The equipped pet, for the agent's side of the thread. */
  pet: { name: string; portrait: string | null; portraitFallback?: string | null; transparentPortrait?: boolean } | null
}

export const TaskContext = createContext<TaskContextValue | null>(null)

export function useTaskContext(): TaskContextValue {
  const value = useContext(TaskContext)
  if (!value) throw new Error('useTaskContext outside TaskContext')
  return value
}
