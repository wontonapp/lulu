import { Check, ChevronRight, MessageSquarePlus, Search } from '@/components/icons'
import { Link } from 'react-router'

import { Button } from '@/components/ui/button'
import { useAgentChats, useCreateSideChat } from '@/features/agents/data'
import { RailShell } from '@/features/agents/rail-shell'
import { sideChatName } from '@/features/agents/model'
import { SideLine } from '@/features/agents/side-menu'

import { useNavigate } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { PageHeader } from '@/components/page-header'
import { toast } from 'sonner'
import { api } from '@/lib/api'

/** Every side chat with the current lulu. */
export function SidesPage() {
  const chats = useAgentChats()
  const create = useCreateSideChat()
  const navigate = useNavigate()
  const client = useQueryClient()
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const rows = chats.data ?? []
  const [query, setQuery] = useState('')
  const shown = rows.filter((chat) => (chat.title ?? sideChatName(chat, rows)).toLowerCase().includes(query.trim().toLowerCase()))
  const rename = useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) => api(`/api/tasks/${id}`, { method: 'PATCH', body: { title } }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['agent-overview'] }),
    onError: (failure) => toast.error(failure instanceof Error ? failure.message : '改不了名字'),
  })
  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <PageHeader title="临时会话">
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            disabled={create.isPending}
            onClick={() => void create.mutateAsync().then((result) => navigate(`/side/${result.chat.id}`)).catch((failure) => toast.error(failure instanceof Error ? failure.message : '开不了临时会话'))}
          >
            <MessageSquarePlus /> 新建临时会话
          </Button>
        </PageHeader>
        <div className="px-4 py-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜临时会话" className="pl-8" />
          </div>
        </div>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          <div className="divide-y overflow-hidden rounded-xl border bg-card">
            {shown.map((chat) =>
              editing === chat.id ? (
                <div key={chat.id} className="flex min-h-12 items-center gap-2 px-3 text-sm">
                  <Input autoFocus value={draft} maxLength={80} className="h-8" onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
                    if (event.key !== 'Enter' || !draft.trim()) return
                    rename.mutate({ id: chat.id, title: draft.trim() })
                    setEditing(null)
                  }} />
                  <Button size="icon" variant="ghost" className="size-8" aria-label="保存名字" onClick={() => { if (draft.trim()) rename.mutate({ id: chat.id, title: draft.trim() }); setEditing(null) }}><Check className="size-4" /></Button>
                </div>
              ) : (
                <SideLine key={chat.id} chat={chat} name={chat.title || sideChatName(chat, rows)} onRename={() => { setEditing(chat.id); setDraft(chat.title || '') }} />
              ),
            )}
            {rows.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">还没有临时会话。</p>}
            {rows.length > 0 && shown.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">没有匹配的临时会话。</p>}
          </div>
          <Link to="/sides/archived" className="mt-3 flex min-h-12 items-center gap-2 rounded-xl border bg-card px-3 text-sm hover:bg-accent">
            <span className="min-w-0 flex-1">已归档</span>
            <ChevronRight className="size-4 text-muted-foreground" />
          </Link>
        </div>
      </div>
    </RailShell>
  )
}
