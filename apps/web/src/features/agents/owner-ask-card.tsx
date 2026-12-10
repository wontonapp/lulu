import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'

import type { NotificationSource } from '@cellar/shared'

import { Button } from '@/components/ui/button'
import { SourceLink } from '@/features/notifications/source-link'
import { api } from '@/lib/api'

interface RequestView {
  kind: string
  status: string
  draft: string
  safetyReason?: string | null
  where: string
  asker: string
  source?: NotificationSource | null
}

const requestKey = (id: string) => ['owner-request', id] as const

/** Owner-facing card for an answer request or a safety stop. */
export function OwnerAskCard({ requestId, bubbleId }: { requestId: string; bubbleId?: string }) {
  const client = useQueryClient()
  // Cached: a card that fetched itself on every mount would open empty and
  // grow a moment later, each time the conversation is opened again.
  const found = useQuery({ queryKey: requestKey(requestId), queryFn: async () => (await api<{ request: RequestView }>(`/api/owner-requests/${requestId}`)).request, staleTime: 30_000 })
  const state = found.data ?? null
  const setState = (change: (old: RequestView | null) => RequestView | null): void => {
    client.setQueryData<RequestView | null>(requestKey(requestId), (old) => change(old ?? null))
  }
  const [edited, setText] = useState<string | null>(null)
  const text = edited ?? state?.draft ?? ''
  const [editing, setEditing] = useState(false)

  const send = async (): Promise<void> => {
    try {
      await api(`/api/owner-requests/${requestId}/send`, { method: 'POST', body: { text } })
      setState((old) => old ? { ...old, status: 'sent' } : old)
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : '没发出去')
    }
  }
  const safety = async (action: 'restore' | 'hold'): Promise<void> => {
    try {
      await api(`/api/owner-requests/${requestId}/${action}`, { method: 'POST' })
      setState((old) => old ? { ...old, status: action === 'restore' ? 'sent' : 'skipped' } : old)
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : '没处理')
    }
  }
  const labels: Record<string, string> = state?.kind === 'safety'
    ? { sent: '已恢复', skipped: '保持停止' }
    : { sent: '已发', skipped: '不用回', expired: '已过期', pending: '待处理' }
  const safetyCard = state?.kind === 'safety'

  return (
    <div className="my-2 w-full max-w-md scroll-mt-24 rounded-lg border bg-card p-3 text-sm transition-shadow duration-500 data-[located]:ring-2 data-[located]:ring-info/60" data-bubble={bubbleId}>
      {state && (
        <p className="mb-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>{state.asker} · {state.where}</span>
          <SourceLink source={state.source} />
        </p>
      )}
      {!safetyCard && state?.safetyReason && <p className="mb-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">拦住原因：{state.safetyReason}</p>}
      <p className="whitespace-pre-wrap break-words">{safetyCard ? (state?.draft ? `判定：${state.draft}` : '触发原因没返回') : state?.draft}</p>
      {safetyCard && state?.status === 'paused' && (
        <div className="mt-2 flex gap-2">
          <Button size="sm" onClick={() => void safety('restore')}>恢复回复</Button>
          <Button size="sm" variant="outline" onClick={() => void safety('hold')}>保持停止</Button>
        </div>
      )}
      {!safetyCard && state?.status === 'pending' && (
        <div className="mt-2 space-y-2">
          {editing && <textarea className="w-full rounded-md border bg-transparent p-2 text-xs" rows={3} value={text} onChange={(event) => setText(event.target.value)} />}
          <div className="flex gap-2">
            <Button size="sm" disabled={text.trim() === ''} onClick={() => void send()}>发回去</Button>
            <Button size="sm" variant="outline" onClick={() => setEditing((value) => !value)}>{editing ? '收起' : '改一下再发'}</Button>
            <Button size="sm" variant="ghost" onClick={() => void api(`/api/owner-requests/${requestId}/skip`, { method: 'POST' }).then(() => setState((old) => old ? { ...old, status: 'skipped' } : old)).catch(() => undefined)}>不用回</Button>
          </div>
        </div>
      )}
      {state && state.status !== 'pending' && state.status !== 'paused' && <p className="mt-1 text-xs text-muted-foreground">{labels[state.status] ?? state.status}</p>}
    </div>
  )
}
