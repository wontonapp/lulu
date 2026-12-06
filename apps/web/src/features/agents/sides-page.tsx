import { MessageSquarePlus } from '@/components/icons'
import { Link } from 'react-router'

import { Button } from '@/components/ui/button'
import { useAgentChats, useCreateSideChat } from '@/features/agents/data'
import { RailShell } from '@/features/agents/rail-shell'
import { sideChatName } from '@/features/agents/model'
import { formatRelative } from '@/lib/format'

import { useNavigate } from 'react-router'

/** Every side chat with the current lulu. */
export function SidesPage() {
  const chats = useAgentChats()
  const create = useCreateSideChat()
  const navigate = useNavigate()
  const rows = chats.data ?? []
  return (
    <RailShell active="chat">
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <header className="flex items-center justify-between px-4 pt-6 pb-4">
          <h1 className="text-lg font-medium">旁聊</h1>
          <Button
            variant="ghost"
            size="sm"
            className="gap-1.5"
            disabled={create.isPending}
            onClick={() => void create.mutateAsync().then((result) => navigate(`/side/${result.chat.id}`))}
          >
            <MessageSquarePlus className="size-5" /> 新开
          </Button>
        </header>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          <div className="divide-y overflow-hidden rounded-xl border bg-card">
            {rows.map((chat) => (
              <Link key={chat.id} to={`/side/${chat.id}`} className="flex min-h-12 items-center gap-3 px-3 text-sm hover:bg-muted">
                <span className="min-w-0 flex-1 truncate">{chat.title || sideChatName(chat, rows)}</span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{formatRelative(chat.at)}</span>
              </Link>
            ))}
            {rows.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">还没有旁聊。</p>}
          </div>
        </div>
      </div>
    </RailShell>
  )
}
