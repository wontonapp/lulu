import { MessagesSquare } from '@/components/icons'
import type { ReactNode } from 'react'

import { MobileTabs } from '@/features/agents/shell'
import { cn } from '@/lib/utils'

/**
 * Phone shell around the workspace: the bottom bar is the app's top level and
 * stays put; the computer is a view inside the page, opened from its header.
 */
export function WorkspaceMobile({
  chat,
  computer,
  tab,
  onTab,
  active,
}: {
  chat: ReactNode
  computer: ReactNode
  tab: 'tasks' | 'chat' | 'computer' | 'pets'
  onTab: (tab: 'tasks' | 'chat' | 'computer' | 'pets') => void
  active: 'chat' | 'me'
}) {
  return (
    <div className="flex h-dvh flex-col">
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className={cn('h-full overflow-hidden', tab !== 'chat' && 'hidden')}>{chat}</div>
        <div className={cn('h-full overflow-hidden', tab !== 'computer' && 'hidden')}>{computer}</div>
      </div>
      <MobileTabs active={active} />
      {tab === 'computer' && (
        <button
          type="button"
          className="fixed right-3 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-20 flex h-9 items-center gap-1.5 rounded-full border bg-card px-3 text-xs shadow-sm"
          onClick={() => onTab('chat')}
        >
          <MessagesSquare className="size-3.5" /> 回对话
        </button>
      )}
    </div>
  )
}
