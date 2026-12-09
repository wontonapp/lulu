import { AgentAvatar } from '@/features/agents/avatar'
import { useAgent, useAgentChats, useAgentTasks } from '@/features/agents/data'
import { agentStateOf, isBusy, stateWord, type AgentState } from '@/features/agents/model'

/**
 * Who the lulu is and what it is doing, from the same source as the status
 * under the avatar in the left column: any live task or side chat beats the
 * overview's own state.
 */
export function useLuluStatus() {
  const agent = useAgent()
  const chats = useAgentChats()
  const tasks = useAgentTasks()
  const pet = agent.data?.pet
  const state: AgentState = agentStateOf({
    taskStatuses: (tasks.data ?? []).map((task) => task.status),
    sideStatuses: (chats.data ?? []).map((chat) => chat.status),
    fallback: (agent.data?.state as AgentState | undefined) ?? 'idle',
  })
  return {
    name: agent.data?.name?.trim() || pet?.name || '噜噜',
    pet,
    state,
    word: stateWord(state),
    busy: state !== 'waiting' && isBusy(state),
    pending: agent.isPending,
  }
}

/** The big picture, the name and the line of what it is doing; the only thing at the top of the lulu page, and no control. */
export function LuluStatus() {
  const lulu = useLuluStatus()
  return (
    <div className="flex items-center gap-3 px-1">
      <AgentAvatar src={lulu.pet?.portraitSmall ?? lulu.pet?.portrait} fallback={lulu.pet?.portraitFallback} transparent={lulu.pet?.transparentPortrait} name={lulu.name} className="size-16" busy={lulu.busy} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-base font-medium">{lulu.name}</p>
        {lulu.word !== '' && <p className={lulu.busy ? 'truncate text-xs text-seal' : 'truncate text-xs text-muted-foreground'}>{lulu.word}</p>}
      </div>
    </div>
  )
}
