import { cn } from '@/lib/utils'
import { useAgent } from '@/features/agents/data'
import { AgentAvatar } from '@/features/agents/avatar'

/** The mark: the shared Zing SVG, so the logo lives in one file. */
export function Mark({ className }: { className?: string }) {
  return (
    <img src="/icon.svg" alt="" aria-hidden draggable={false} width={28} height={28} loading="eager" decoding="sync" className={cn('inline-block size-7 shrink-0 select-none rounded-lg dark:brightness-[0.88]', className)} />
  )
}

/** Signed-in chrome shows the user's current lulu; public pages keep the app mark. */
export function Wordmark({ className, live }: { className?: string; live?: boolean }) {
  const agent = useAgent()
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      {live ? (
        <AgentAvatar src={agent.data?.pet?.portraitSmall ?? agent.data?.pet?.portrait} name={agent.data?.name ?? '噜噜'} className="size-7" />
      ) : (
        <Mark />
      )}
      <span className="text-[0.95rem] font-semibold tracking-[-0.01em]">噜噜</span>
    </span>
  )
}
