import { useState } from 'react'
import { useNavigate } from 'react-router'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { AdminShell, adminPath } from '@/features/admin/shell'
import { formatRelative } from '@/lib/format'

import { useFeedbackList, useUpdateFeedback, type Feedback, type FeedbackStatus } from './data'

const LABEL: Record<FeedbackStatus, string> = { new: '新', seen: '看过', fixed: '已修', wontfix: '不修' }
const FILTERS: { value: FeedbackStatus | ''; label: string }[] = [
  { value: '', label: '全部' },
  { value: 'new', label: '新' },
  { value: 'seen', label: '看过' },
  { value: 'fixed', label: '已修' },
  { value: 'wontfix', label: '不修' },
]

export function FeedbackAdminPage() {
  const navigate = useNavigate()
  const [status, setStatus] = useState<FeedbackStatus | ''>('')
  const list = useFeedbackList(status)
  const update = useUpdateFeedback()
  const [open, setOpen] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const rows = list.data?.pages.flatMap((page) => page.feedback) ?? []

  return (
    <AdminShell section="feedback" onSection={(value) => navigate(adminPath(value))}>
      <div className="space-y-3">
        <div className="flex gap-1.5 text-xs">
          {FILTERS.map((one) => (
            <button key={one.value} type="button" className={`rounded-full border px-3 py-1 ${status === one.value ? 'bg-foreground text-background' : 'bg-card'}`} onClick={() => setStatus(one.value)}>
              {one.label}
            </button>
          ))}
        </div>
        {list.isPending && <Skeleton className="h-40" />}
        {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
        {update.isError && update.variables && <ErrorState compact error={update.error} onRetry={() => update.mutate(update.variables)} />}
        {!list.isPending && !list.isError && rows.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">这一类还没有。</p>}
        {rows.length > 0 && (
          <ul className="divide-y rounded-lg border bg-card">
            {rows.map((row) => (
              <FeedbackRow key={row.id} row={row} expanded={open === row.id} note={note} busy={update.isPending}
                onOpen={() => { setOpen(open === row.id ? null : row.id); setNote(row.note) }} onNote={setNote}
                onSave={(next) => update.mutate({ id: row.id, status: next, note })}
                onStatus={(next) => update.mutate({ id: row.id, status: next })} />
            ))}
          </ul>
        )}
        {list.hasNextPage && (
          <Button variant="outline" className="w-full" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage ? '加载中…' : '加载更多'}
          </Button>
        )}
      </div>
    </AdminShell>
  )
}

function FeedbackRow({ row, expanded, note, busy, onOpen, onNote, onSave, onStatus }: {
  row: Feedback
  expanded: boolean
  note: string
  busy: boolean
  onOpen: () => void
  onNote: (value: string) => void
  onSave: (status: FeedbackStatus) => void
  onStatus: (status: FeedbackStatus) => void
}) {
  const info = row.device
  const device = [typeof info.userAgent === 'string' ? info.userAgent : '', typeof info.width === 'number' && typeof info.height === 'number' ? `${info.width}×${info.height}` : '', info.dark === true ? '深色' : info.dark === false ? '浅色' : ''].filter(Boolean).join(' · ')
  return (
    <li className="p-3 text-sm">
      <button type="button" className="w-full text-left" onClick={onOpen}>
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="shrink-0">{formatRelative(row.createdAt)}</span>
          <span className="max-w-24 shrink-0 truncate">{row.user.displayName || row.user.username || row.user.id}</span>
          <span className="min-w-0 flex-1 truncate" title={row.page ?? undefined}>{row.page || '—'}</span>
          <span className="shrink-0 rounded-full border px-2 py-0.5 text-[11px] text-foreground">{LABEL[row.status]}</span>
        </span>
        <span className="mt-1 block truncate text-sm">{row.text}</span>
      </button>
      {expanded && (
        <div className="mt-3 space-y-2 border-t pt-3">
          <p className="whitespace-pre-wrap">{row.text}</p>
          <div className="flex flex-wrap gap-2">
            {row.images.map((file, index) => (
              <a key={file} href={`/api/admin/feedback/${row.id}/image/${index}`} target="_blank" rel="noreferrer">
                <img src={`/api/admin/feedback/${row.id}/image/${index}`} alt="" className="h-24 rounded border object-cover" />
              </a>
            ))}
          </div>
          <dl className="grid grid-cols-[5rem_1fr] gap-1 text-xs text-muted-foreground">
            <dt>来源页</dt><dd className="break-all">{row.page || '—'}</dd>
            <dt>设备</dt><dd className="break-all">{device || '—'}</dd>
            <dt>版本</dt><dd>{row.appVersion || '—'}</dd>
            <dt>时间</dt><dd>{new Date(row.createdAt).toLocaleString()}</dd>
          </dl>
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(LABEL) as FeedbackStatus[]).map((one) => (
              <button key={one} type="button" disabled={busy} className={`rounded-full border px-2.5 py-1 text-xs disabled:opacity-50 ${row.status === one ? 'bg-foreground text-background' : 'bg-card'}`} onClick={() => onStatus(one)}>
                {LABEL[one]}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input value={note} onChange={(event) => onNote(event.target.value)} placeholder="台账备注，如 L0xx" className="h-9 min-w-0 flex-1 rounded-lg border bg-background px-2 text-sm" />
            <button type="button" disabled={busy} className="h-9 rounded-lg border px-3 text-sm disabled:opacity-50" onClick={() => onSave(row.status)}>保存备注</button>
          </div>
        </div>
      )}
    </li>
  )
}
