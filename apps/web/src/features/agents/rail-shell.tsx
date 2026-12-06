import type { ReactNode } from 'react'
import { useIsMobile } from '@/hooks/use-media'

import { AgentRail } from './agent-rail'
import { MobileTabs } from './shell'

/** Pages outside a conversation keep the agent rail on desktop and the tabs on phones. */
export function RailShell({ children, active }: { children: ReactNode; active: 'chat' | 'me' | 'messages' }) {
  const mobile = useIsMobile()
  if (mobile) {
    return (
      <div className="flex h-dvh flex-col">
        <div className="min-h-0 flex-1">{children}</div>
        <MobileTabs active={active} />
      </div>
    )
  }
  return (
    <div className="flex h-dvh">
      <aside className="w-64 shrink-0 border-r">
        <AgentRail />
      </aside>
      <main className="min-w-0 flex-1">{children}</main>
    </div>
  )
}
