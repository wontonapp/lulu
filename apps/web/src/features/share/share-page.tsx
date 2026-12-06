import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Eye } from '@/components/icons'
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { Markdown } from '@/features/markdown'

import { Wordmark } from '@/components/brand'
import { ErrorState } from '@/components/error-state'
import { StatusLabel } from '@/components/status'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { DeliverableTile } from '@/features/chat/data-parts'
import { PlanCard } from '@/features/chat/plan-card'
import { api } from '@/lib/api'
import { formatTime } from '@/lib/format'
import { taskTitle, type Deliverable, type Message, type Task } from '@/lib/types'

import { canPreview, DeliverablePreview } from './deliverable-preview'

interface SharedTask {
  task: Task
  messages?: Message[]
  deliverables?: Deliverable[]
  plan?: Task['plan']
  owner?: { username?: string; displayName?: string } | string
}

function ownerName(owner: SharedTask['owner']): string {
  if (!owner) return ''
  if (typeof owner === 'string') return owner
  return owner.displayName || owner.username || ''
}

export function SharePage() {
  const { token = '' } = useParams()
  const [previewing, setPreviewing] = useState<Deliverable | null>(null)
  const shared = useQuery({
    queryKey: ['shared', token],
    queryFn: () => api<SharedTask>(`/api/shared/${encodeURIComponent(token)}`),
    retry: false,
  })

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-10 border-b bg-background/85 backdrop-blur">
        <div className="mx-auto flex h-12 max-w-3xl items-center gap-3 px-4">
          <Wordmark />
          <span className="flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] text-muted-foreground">
            <Eye className="size-3" /> 只读
          </span>
          <span className="flex-1" />
          <Button variant="ghost" size="sm" asChild>
            <Link to="/">
              <ArrowLeft /> 我的工作台
            </Link>
          </Button>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8">
        {shared.isPending && (
          <div className="space-y-4">
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        )}
        {shared.isError && (
          <ErrorState
            error={shared.error}
            {...(shared.error && 'code' in shared.error && shared.error.code === 'not_found'
              ? { copy: { code: 'not_found', title: '分享链接无效', hint: '链接可能已被取消，或者地址不完整。', detail: undefined } }
              : {})}
            onRetry={() => void shared.refetch()}
          />
        )}
        {shared.data && (
          <article className="space-y-6">
            <div className="space-y-2">
              <h1 className="text-2xl font-semibold tracking-tight">{taskTitle(shared.data.task)}</h1>
              <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                <StatusLabel status={shared.data.task.status} />
                {ownerName(shared.data.owner) && <span>{ownerName(shared.data.owner)} 的任务</span>}
                <span>{formatTime(shared.data.task.createdAt)}</span>
              </div>
            </div>
            {(shared.data.deliverables?.length ?? 0) > 0 && (
              <section className="space-y-2">
                <h2 className="text-sm font-medium">交付物</h2>
                <div className="grid gap-2 sm:grid-cols-2">
                  {shared.data.deliverables!.map((d) => (
                    <DeliverableTile key={d.id ?? d.path} deliverable={d} token={token} {...(canPreview(d) ? { onPreview: () => setPreviewing(d) } : {})} />
                  ))}
                </div>
              </section>
            )}
            {(() => {
              const steps = (shared.data.plan ?? shared.data.task.plan)?.steps
              return steps?.length ? <PlanCard steps={steps} defaultOpen={false} /> : null
            })()}
            <section className="space-y-6 border-t pt-6">
              {(shared.data.messages ?? []).map((message) =>
                message.role === 'user' ? (
                  <div key={message.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-xl rounded-br-[4px] bg-secondary px-3.5 py-2 text-[0.94rem] whitespace-pre-wrap">{message.text}</div>
                  </div>
                ) : (
                  <div key={message.id}>
                    <Markdown mode="static" className="md">
                      {message.text}
                    </Markdown>
                  </div>
                ),
              )}
              {(shared.data.messages ?? []).length === 0 && <p className="text-sm text-muted-foreground">这个任务还没有对话内容。</p>}
            </section>
          </article>
        )}
      </main>
      <DeliverablePreview deliverable={previewing} token={token} onClose={() => setPreviewing(null)} />
    </div>
  )
}
