import type { AgentStepKind } from '@cellar/shared'

import { Brain, FileTextRow, GlobeRow, ImageRow, ListChecksRow, ListTodoRow, MessageCircleQuestion, Pause, PencilRow, PlugRow, PuzzleRow, Search, SquareTerminal, VideoRow, WrenchRow, type IconComponent } from '@/components/icons'

/** All line icons: these sit at 14 px beside small text, and down a list. */
const ICONS: Record<AgentStepKind, IconComponent> = {
  search: Search,
  browse: GlobeRow,
  'file-read': FileTextRow,
  'file-write': PencilRow,
  code: SquareTerminal,
  image: ImageRow,
  video: VideoRow,
  connector: PlugRow,
  skill: PuzzleRow,
  subtask: ListTodoRow,
  ask: MessageCircleQuestion,
  plan: ListChecksRow,
  other: WrenchRow,
}

export function stepIcon(kind: AgentStepKind): IconComponent {
  return ICONS[kind]
}

/**
 * The capsule's icon follows the same order as its words: a pause, then tasks
 * in the background, then this conversation's own state. At rest the capsule
 * is just the name and has none.
 */
export function statusIcon(now: { paused: boolean; background: boolean; state: 'idle' | 'working' | 'waiting'; stepKind?: AgentStepKind | null }): IconComponent | null {
  if (now.paused) return Pause
  if (now.background) return ListTodoRow
  if (now.state === 'waiting') return MessageCircleQuestion
  // Working with no step yet is the model thinking.
  if (now.state === 'working') return now.stepKind ? ICONS[now.stepKind] : Brain
  return null
}
