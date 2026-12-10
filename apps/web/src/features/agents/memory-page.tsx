import { Brain, Trash } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
import { Link } from 'react-router'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Spinner } from '@/components/ui/spinner'
import { describeError } from '@/lib/errors'
import { formatRelative } from '@/lib/format'
import type { Memory, MemorySource } from '@/lib/types'

import { AgentAvatar } from './avatar'
import { useClearMemories, useDeleteMemory, useMemoryFeed, useProfile, useSaveMemory, useSaveProfile, type MemoryScope } from '@/features/settings/data'

function sourceRoute(source: MemorySource): string | null {
  if (!source.openable || source.taskId === null) return null
  if (source.taskKind === 'main') return '/'
  if (source.taskKind === 'side' || source.taskKind === 'task') return `/${source.taskKind === 'side' ? 'side' : 't'}/${source.taskId}`
  if (source.taskKind === 'group' && source.groupId !== null) return `/group/${source.groupId}`
  if (source.taskKind === 'friend') return `/dm/${source.taskId}`
  return null
}

function Source({ source }: { source?: MemorySource | null }) {
  if (!source) return null
  const line = `来自「${source.taskTitle}」${source.snippet === '' ? '' : ` ·「${source.snippet}」`}`
  const to = sourceRoute(source)
  return (
    <span className="truncate text-[10px] text-muted-foreground">
      {to === null ? line : <Link to={to} className="hover:underline">{line}</Link>}
    </span>
  )
}

function failureToast(failure: unknown): void {
  const copy = describeError(failure)
  toast.error(copy.title, { description: copy.hint })
}

function Group({ scope, title, portrait, aboutMe, query }: { scope: MemoryScope; title: string; portrait?: string | null; aboutMe?: boolean; query: string }) {
  const feed = useMemoryFeed(scope, query)
  const remove = useDeleteMemory()
  const clear = useClearMemories()
  const save = useSaveMemory()
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState<Memory | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')

  const pages = feed.data?.pages ?? []
  const items = pages.flatMap((page) => page.memories)
  const total = pages[0]?.total ?? 0

  const commit = (row: Memory): void => {
    const text = draft.replace(/\s+/g, ' ').trim()
    setEditing(null)
    if (text !== '' && text !== row.text) save.mutate({ id: row.id, text }, { onError: failureToast })
  }

  return (
    <section className="mb-6">
      <div className="mb-1.5 flex items-center gap-2 px-1">
        {aboutMe ? (
          <span className="grid size-6 place-items-center rounded-full bg-muted text-muted-foreground">
            <Brain className="size-3.5" />
          </span>
        ) : (
          <AgentAvatar src={portrait} name={title} className="size-6" />
        )}
        <h2 className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">{title}</h2>
        {total > 0 && (
          <Button variant="ghost" size="sm" className="h-7 text-[11px] text-muted-foreground" onClick={() => setConfirm(true)}>
            清空
          </Button>
        )}
      </div>
      {feed.isError ? (
        <div className="px-2 py-2">
          <ErrorState compact error={feed.error} onRetry={() => void feed.refetch()} />
        </div>
      ) : items.length === 0 ? (
        <p className="px-2 py-2 text-xs text-muted-foreground">{feed.isPending ? '读取中' : '还没有'}</p>
      ) : (
        <ul className="space-y-1">
          {items.map((item) => (
            <li key={item.id} className="group flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-muted/60">
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                {editing === item.id ? (
                  <Input
                    autoFocus
                    value={draft}
                    maxLength={300}
                    className="h-7 text-sm"
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={() => commit(item)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') commit(item)
                      if (event.key === 'Escape') setEditing(null)
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="w-fit max-w-full text-left text-sm leading-relaxed break-words"
                    onClick={() => {
                      setEditing(item.id)
                      setDraft(item.text)
                    }}
                  >
                    {item.text}
                  </button>
                )}
                <Source source={item.source} />
              </span>
              <span className="shrink-0 pt-0.5 text-[10px] text-muted-foreground">{item.origin === 'onboarding' ? '引导时 · ' : ''}{item.expiresAt ? '临时 · ' : ''}{formatRelative(item.createdAt)}</span>
              <button
                type="button"
                className="shrink-0 rounded p-0.5 text-muted-foreground opacity-60 hover:bg-background hover:text-destructive group-hover:opacity-100"
                aria-label="删掉这条"
                onClick={() => setPending(item)}
              >
                <Trash className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {feed.hasNextPage && (
        <div className="px-2 pt-2">
          <Button variant="ghost" size="sm" className="h-7 text-[11px] text-muted-foreground" disabled={feed.isFetchingNextPage} onClick={() => void feed.fetchNextPage()}>
            {feed.isFetchingNextPage ? <Spinner /> : null} 更多
          </Button>
        </div>
      )}

      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删掉这条？</AlertDialogTitle>
            <AlertDialogDescription>「{pending?.text}」删掉后不再带进对话。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pending === null) return
                remove.mutate(pending.id, { onError: failureToast })
                setPending(null)
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>清空「{title}」的记忆？</AlertDialogTitle>
            <AlertDialogDescription>一起清掉 {total} 条，清完不能恢复。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => clear.mutate(scope, { onError: failureToast })}>清空</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

export function MemoryPage({ agentName, portrait }: { agentName: string; portrait?: string | null }) {
  const profile = useProfile()
  const saveProfile = useSaveProfile()
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 250)
    return () => clearTimeout(timer)
  }, [query])

  const enabled = profile.data?.profile.memoryEnabled ?? true

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
      <PageHeader title="记忆">
        <label className="flex h-9 items-center gap-2 px-3 text-xs text-muted-foreground">
          记录
          <Switch checked={enabled} onCheckedChange={(checked) => saveProfile.mutate({ memoryEnabled: checked }, { onError: failureToast })} />
        </label>
      </PageHeader>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3 py-4">
        <div className="mb-4">
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜一句" className="h-8" />
        </div>
        <Group scope="about_me" title="关于我" aboutMe query={debounced} />
        <Group scope="agent" title={agentName} portrait={portrait} query={debounced} />
        <Group scope="heard" title="从群里和私聊听来的" aboutMe query={debounced} />
      </div>
    </div>
  )
}
