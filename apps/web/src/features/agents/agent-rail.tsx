import { AgentSidebar } from './agent-sidebar'
import { useNewTask } from './open-side'
import { toProfile, useAgent, useAgentChats, useAgentTasks } from './data'
import type { AgentState } from './model'

/** The same single-agent rail on the task, project, page and pet pages. */
export function AgentRail({
  active = 'other',
  activeTaskId,
  activeSideId,
  busy,
  waiting,
  state,
  onPick,
  onCollapse,
}: {
  active?: 'main' | 'task' | 'other'
  activeTaskId?: string | null
  activeSideId?: string | null
  /** The open task is working; the rail must not read idle meanwhile. */
  busy?: boolean
  /** Live state from the page's stream; beats the 15 s overview poll. */
  state?: AgentState
  waiting?: boolean
  onPick?: () => void
  onCollapse?: () => void
}) {
  const agent = useAgent()
  const chats = useAgentChats()
  const tasks = useAgentTasks()
  const newTask = useNewTask()
  return (
    <AgentSidebar
      agent={toProfile(agent.data) ?? undefined}
      pending={agent.isPending}
      active={active}
      sideChats={chats.data ?? []}
      activeSideId={activeSideId ?? null}
      activeTaskId={activeTaskId ?? null}
      tasks={tasks.data ?? []}
      state={state}
      busy={busy}
      waiting={waiting}
      tasksPending={tasks.isPending}
      onNewSideChat={newTask.start}
      {...(onPick ? { onPick } : {})}
      {...(onCollapse ? { onCollapse } : {})}
    />
  )
}
