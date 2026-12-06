import { MessageSquarePlus, Plus } from '@/components/icons'
import { useState } from 'react'
import { Link } from 'react-router'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'

import { sideChatName, type SideChat } from './model'

/** Side conversations with one pet; a new one is named by the backend. */
export function SideChatMenu({
  chats,
  activeId,
  onNew,
}: {
  chats: SideChat[]
  activeId: string | null
  onNew?: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const create = async (): Promise<void> => {
    if (busy || !onNew) return
    setBusy(true)
    try {
      await onNew()
      setOpen(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative size-7 text-muted-foreground" aria-label="旁聊">
          <MessageSquarePlus className="size-4" />
          {chats.length > 0 && <span className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-muted-foreground/60" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-0">
        <p className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">旁聊</p>
        <div className="max-h-72 overflow-y-auto p-1">
          {chats.length === 0 && <p className="px-2 py-4 text-center text-xs text-muted-foreground">还没有旁聊</p>}
          {chats.map((chat) => (
            <Link
              key={chat.id}
              to={`/side/${chat.id}`}
              onClick={() => setOpen(false)}
              className={cn(
                'flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted',
                chat.id === activeId && 'bg-muted font-medium',
              )}
            >
              <span className="min-w-0 flex-1 truncate">{sideChatName(chat, chats)}</span>
              <span className="shrink-0 text-[10px] text-muted-foreground">{formatRelative(chat.at)}</span>
            </Link>
          ))}
        </div>
        <div className="border-t p-1">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start gap-1.5"
            disabled={busy || !onNew}
            onClick={() => void create()}
          >
            <Plus /> 新建旁聊
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
