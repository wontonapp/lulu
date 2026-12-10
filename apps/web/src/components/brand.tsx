import { cn } from '@/lib/utils'
import { useAgent } from '@/features/agents/data'
import { AgentAvatar } from '@/features/agents/avatar'

import { Mark } from './mark'

export { Mark }


/** Signed-in chrome shows the user's current lulu; public pages keep the app mark. */
export function Wordmark({ className, live }: { className?: string; live?: boolean }) {
  const agent = useAgent()
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      {live ? (
        <AgentAvatar src={agent.data?.pet?.portraitSmall ?? agent.data?.pet?.portrait} fallback={agent.data?.pet?.portraitFallback} transparent={agent.data?.pet?.transparentPortrait} name={agent.data?.name ?? '噜噜'} className="size-7" />
      ) : (
        <Mark />
      )}
      <span className="text-[0.95rem] font-semibold tracking-[-0.01em]">噜噜</span>
    </span>
  )
}
