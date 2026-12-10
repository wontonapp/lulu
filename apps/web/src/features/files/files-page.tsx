import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { PageHeader } from '@/components/page-header'
import { FileText } from '@/components/icons'
import { ErrorState } from '@/components/error-state'
import { Spinner } from '@/components/ui/spinner'
import { RailShell } from '@/features/agents/rail-shell'
import { api } from '@/lib/api'
import { formatBytes } from '@/lib/format'
import { downloadFile } from '@/lib/download'

interface FeedItem {
  kind: 'upload' | 'deliverable'
  id: string
  taskId: string
  taskTitle: string
  name: string
  size: number
  at: number
  path?: string
}

const url = (item: FeedItem): string =>
  item.kind === 'upload'
    ? `/api/tasks/${encodeURIComponent(item.taskId)}/files/download?path=${encodeURIComponent(item.path ?? '')}`
    : `/api/deliverables/id/${encodeURIComponent(item.id)}/download`

/** Everything this account has uploaded or the Agent has delivered, newest first. */
export function FilesPage() {
  const [items, setItems] = useState<FeedItem[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [loading, setLoading] = useState(false)
  const [failedBefore, setFailedBefore] = useState<string | undefined>()
  const [progress, setProgress] = useState<Record<string, { offset: number; size: number; error?: string }>>({})
  const running = useRef(new Map<string, AbortController>())

  const load = useCallback(async (before?: string) => {
    setLoading(true)
    setError(null)
    setFailedBefore(before)
    try {
      const body = await api<{ items: FeedItem[]; next: string | null }>(`/api/files${before === undefined ? '' : `?before=${encodeURIComponent(before)}`}`)
      setItems((rows) => (before === undefined ? body.items : [...rows, ...body.items]))
      setNext(body.next)
    } catch (failure) {
      setError(failure)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const controllers = running.current
    return () => {
      for (const controller of controllers.values()) controller.abort()
      controllers.clear()
    }
  }, [])

  const start = (item: FeedItem, event: React.MouseEvent): void => {
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) event.preventDefault()
    else return
    if (running.current.has(item.id)) return
    const controller = new AbortController()
    running.current.set(item.id, controller)
    setProgress((rows) => ({ ...rows, [item.id]: { offset: 0, size: item.size } }))
    void downloadFile({
      url: url(item),
      name: item.name,
      size: item.size,
      signal: controller.signal,
      onProgress: ({ offset, size }) => setProgress((rows) => ({ ...rows, [item.id]: { offset, size } })),
    }).then(() => setProgress((rows) => {
      const next = { ...rows }
      delete next[item.id]
      return next
    })).catch((failure: unknown) => setProgress((rows) => ({ ...rows, [item.id]: { offset: 0, size: item.size, error: failure instanceof Error ? failure.message : '下载失败' } })))
      .finally(() => running.current.delete(item.id))
  }

  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <PageHeader title="文件" />
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-2 pt-3 pb-6">
          {items.map((item) => (
            <div key={item.id} className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-muted">
              <FileText className="size-4 shrink-0 text-muted-foreground" />
              <a href={url(item)} target="_blank" rel="noreferrer" className="min-w-0 flex-1" onClick={(event) => start(item, event)}>
                <span className="block truncate text-sm">{item.name}</span>
                {progress[item.id] ? (
                  progress[item.id]!.error ? (
                    <span className="block text-[11px] text-destructive">{progress[item.id]!.error}，再点一次重试</span>
                  ) : (
                    <span className="mt-0.5 block">
                      <span className="text-[11px] text-muted-foreground">
                        {progress[item.id]!.size > 0
                          ? `${formatBytes(progress[item.id]!.offset)} / ${formatBytes(progress[item.id]!.size)} · ${Math.min(100, Math.round((progress[item.id]!.offset / progress[item.id]!.size) * 100))}%`
                          : formatBytes(progress[item.id]!.offset)}
                      </span>
                      {progress[item.id]!.size > 0 && (
                        <span className="mt-0.5 block h-0.5 overflow-hidden rounded bg-muted">
                          <span className="block h-full bg-primary" style={{ width: `${Math.min(100, (progress[item.id]!.offset / progress[item.id]!.size) * 100)}%` }} />
                        </span>
                      )}
                    </span>
                  )
                ) : (
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {formatBytes(item.size)} · {item.taskTitle || '对话'}
                  </span>
                )}
              </a>
              <Link to={`/t/${item.taskId}`} className="shrink-0 text-[11px] text-muted-foreground hover:underline">
                对话
              </Link>
            </div>
          ))}
          {!loading && items.length === 0 && !error && <p className="px-3 py-6 text-sm text-muted-foreground">还没有传过文件。</p>}
          {error !== null && <ErrorState error={error} onRetry={() => void load(failedBefore)} compact className="p-3" />}
          {next !== null && !error && (
            <button type="button" className="mx-auto mt-3 block text-xs text-muted-foreground hover:underline" onClick={() => void load(next)} disabled={loading}>
              {loading ? <Spinner /> : '更多'}
            </button>
          )}
        </div>
      </div>
    </RailShell>
  )
}
