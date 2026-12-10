import { MessagesSquare } from '@/components/icons'
import type { ReactNode } from 'react'

import { useOverlayHistory } from '@/lib/overlay-history'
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
}: {
  chat: ReactNode
  computer: ReactNode
  tab: 'tasks' | 'chat' | 'computer' | 'pets'
  onTab: (tab: 'tasks' | 'chat' | 'computer' | 'pets') => void
}) {
  // The computer view covers the chat like a page, so it takes a history entry.
  const overlay = useOverlayHistory(tab === 'computer', () => onTab('chat'))
  return (
    <div className="flex h-dvh flex-col">
      <div className="min-h-0 flex-1">
        <div className={cn('h-full', tab !== 'chat' && 'hidden')}>{chat}</div>
        {/* The computer is a tool of the screen's size that scrolls inside itself, not with the page. */}
        <div className={cn('h-[100dvh] overflow-hidden', tab !== 'computer' && 'hidden')}>{computer}</div>
      </div>
      {tab === 'computer' && (
        <button
          type="button"
          className="fixed right-3 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-20 flex h-9 items-center gap-1.5 rounded-full border bg-card px-3 text-xs shadow-sm"
          onClick={overlay.close}
          data-back
        >
          <MessagesSquare className="size-3.5" /> 回对话
        </button>
      )}
    </div>
  )
}
