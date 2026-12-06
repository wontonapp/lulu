import { useNavigate } from 'react-router'
import { toast } from 'sonner'

import { describeError } from '@/lib/errors'

import { AgentSidebar } from './agent-sidebar'
import { startSideChat } from './open-side'
import { toProfile, useAgent, useAgentChats, useAgentTasks, useCreateSideChat } from './data'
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
  const create = useCreateSideChat()
  const navigate = useNavigate()
  const newChat = async (): Promise<void> => {
    try {
      await startSideChat(navigate, async () => (await create.mutateAsync()).chat.id)
    } catch (failure) {
      const copy = describeError(failure)
      toast.error(copy.title, { description: copy.hint })
    }
  }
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
      onNewSideChat={() => void newChat()}
      {...(onPick ? { onPick } : {})}
      {...(onCollapse ? { onCollapse } : {})}
    />
  )
}
