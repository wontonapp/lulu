import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Download, File, FileArchive, FilePlus, Folder, FolderOpen, History, Pencil, RotateCcw, Save, X } from '@/components/icons'
import { useEffect, useRef, useState } from 'react'
import { Textarea } from '@/components/ui/textarea'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { useShowToolDetails } from '@/lib/display-prefs'
import { filesListQuery } from '@/lib/files'
import { formatBytes } from '@/lib/format'
import type { TaskView } from '@/lib/task-view'
import type { DirEntry } from '@/lib/types'
import { cn } from '@/lib/utils'

import { contentUrl, FilePreview } from './file-preview'
interface Version { n: number; createdAt: string; reason: string }

async function putText(taskId: string, path: string, text: string): Promise<void> {
  const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/files/content?path=${encodeURIComponent(path)}`, {
    method: 'PUT',
    headers: { 'content-type': 'text/plain' },
    body: text,
    credentials: 'same-origin',
  })
  if (!response.ok) throw new Error((await response.text()) || '保存失败')
}

function useListing(taskId: string, path: string, enabled: boolean, showHidden: boolean) {
  return useQuery({
    queryKey: ['files', taskId, 'list', path, showHidden],
    queryFn: () => api<{ entries: DirEntry[] }>(`/api/tasks/${encodeURIComponent(taskId)}/files`, { query: filesListQuery(path, showHidden) }),
    enabled,
    retry: false,
  })
}

function Dir({
  taskId,
  path,
  depth,
  selected,
  changed,
  showHidden,
  onSelect,
}: {
  taskId: string
  path: string
  depth: number
  selected: string | null
  changed: Set<string>
  showHidden: boolean
  onSelect: (path: string) => void
}) {
  const listing = useListing(taskId, path, true, showHidden)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  if (listing.isPending) return <Skeleton className="mx-2 my-1 h-5" style={{ marginLeft: depth * 14 + 8 }} />
  if (listing.isError) {
    return depth === 0 ? <ErrorState error={listing.error} onRetry={() => void listing.refetch()} compact className="p-3" /> : null
  }
  const entries = listing.data.entries ?? []
  if (depth === 0 && entries.length === 0) {
    return (
      <Empty className="py-8">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FolderOpen />
          </EmptyMedia>
          <EmptyTitle>工作区还是空的</EmptyTitle>
          <EmptyDescription>还没有文件。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  return (
    <ul>
      {entries.map((entry) => {
        const isDir = entry.type === 'dir'
        const expanded = !!open[entry.path]
        return (
          <li key={entry.path}>
            <button
              type="button"
              onClick={() => (isDir ? setOpen((o) => ({ ...o, [entry.path]: !o[entry.path] })) : onSelect(entry.path))}
              className={cn(
                'flex w-full items-center gap-1.5 rounded py-[3px] pr-2 text-left text-[13px] hover:bg-muted',
                selected === entry.path && 'bg-accent font-medium',
              )}
              style={{ paddingLeft: depth * 14 + 6 }}
            >
              {isDir ? (
                <ChevronRight className={cn('size-3 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-90')} />
              ) : (
                <span className="w-3 shrink-0" />
              )}
              {isDir ? <Folder className="size-3.5 shrink-0 text-warn" /> : <File className="size-3.5 shrink-0 text-muted-foreground" />}
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              {changed.has(entry.path) && <span className="size-1.5 shrink-0 rounded-full bg-seal" aria-label="刚改过" />}
              {!isDir && <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{formatBytes(entry.size)}</span>}
            </button>
            {isDir && expanded && <Dir taskId={taskId} path={entry.path} depth={depth + 1} selected={selected} changed={changed} showHidden={showHidden} onSelect={onSelect} />}
          </li>
        )
      })}
    </ul>
  )
}

export function FilesView({
  taskId,
  view,
  replaying,
  focusPath,
}: {
  taskId: string | null
  view: TaskView
  replaying: boolean
  focusPath: string | null
}) {
  const client = useQueryClient()
  const showHidden = useShowToolDetails()
  const [selected, setSelected] = useState<string | null>(focusPath)
  const [editing, setEditing] = useState<{ path: string; text: string } | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [versionView, setVersionView] = useState<{ n: number; path: string; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const history = useQuery({
    queryKey: ['versions', taskId],
    queryFn: () => api<{ versions: Version[] }>(`/api/tasks/${encodeURIComponent(taskId!)}/versions`),
    enabled: historyOpen && !!taskId,
  })
  useEffect(() => {
    if (focusPath) setSelected(focusPath)
  }, [focusPath])
  // Mounting with a focus path must keep it; only a task switch clears the selection.
  const shownTask = useRef(taskId)
  useEffect(() => {
    if (shownTask.current === taskId) return
    shownTask.current = taskId
    setSelected(null)
  }, [taskId])

  useEffect(() => {
    setEditing(null)
    setVersionView(null)
    setHistoryOpen(false)
  }, [taskId])

  // Refresh listings when the agent touches files (debounced by React batching).
  const changes = view.fileLog.length
  useEffect(() => {
    if (!taskId || replaying || changes === 0) return
    const timer = setTimeout(() => void client.invalidateQueries({ queryKey: ['files', taskId] }), 400)
    return () => clearTimeout(timer)
  }, [changes, taskId, replaying, client])

  if (!taskId) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FolderOpen />
          </EmptyMedia>
          <EmptyTitle>还没有任务</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }

  const changed = new Set(view.fileLog.slice(-30).map((f) => f.path))

  const reload = (): void => void client.invalidateQueries({ queryKey: ['files', taskId] })
  const save = async (): Promise<void> => {
    if (!editing) return
    setSaving(true)
    setError(null)
    try {
      await putText(taskId, editing.path, editing.text)
      setEditing(null)
      reload()
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setSaving(false)
    }
  }
  const newFile = async (): Promise<void> => {
    const name = window.prompt('新建文件名（可以带目录，例如 notes/备忘.txt）')?.trim()
    if (!name) return
    setError(null)
    try {
      await putText(taskId, name, '')
      setSelected(name)
      setEditing({ path: name, text: '' })
      reload()
    } catch (failure) {
      setError((failure as Error).message)
    }
  }
  const edit = async (): Promise<void> => {
    if (!selected) return
    setError(null)
    try {
      const data = await api<{ kind: string; text?: string }>(contentUrl(taskId, selected))
      if (data.kind !== 'text' || typeof data.text !== 'string') throw new Error('这个文件不能直接编辑')
      setEditing({ path: selected, text: data.text })
    } catch (failure) {
      setError((failure as Error).message)
    }
  }
  const openVersion = async (n: number): Promise<void> => {
    if (!selected) return
    setError(null)
    try {
      const data = await api<{ kind: string; text?: string }>(`/api/tasks/${encodeURIComponent(taskId)}/versions/${n}/files/content?path=${encodeURIComponent(selected)}`)
      if (typeof data.text !== 'string') throw new Error('这个版本不能直接查看')
      setVersionView({ n, path: selected, text: data.text })
    } catch (failure) {
      setError((failure as Error).message)
    }
  }
  const restore = async (n: number): Promise<void> => {
    setError(null)
    try {
      await api(`/api/tasks/${encodeURIComponent(taskId)}/versions/${n}/restore`, { method: 'POST', body: {} })
      setVersionView(null)
      reload()
    } catch (failure) {
      setError((failure as Error).message)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b px-2">
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">{selected ?? '/task'}</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" className="size-7" onClick={() => void newFile()} aria-label="新建文件">
              <FilePlus />
            </Button>
          </TooltipTrigger>
          <TooltipContent>新建文本文件</TooltipContent>
        </Tooltip>
        {selected && !editing && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7" onClick={() => void edit()} aria-label="编辑文件">
                <Pencil />
              </Button>
            </TooltipTrigger>
            <TooltipContent>编辑这个文本文件</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" className={cn('size-7', historyOpen && 'bg-accent')} onClick={() => setHistoryOpen((open) => !open)} aria-label="历史版本">
              <History />
            </Button>
          </TooltipTrigger>
          <TooltipContent>历史版本</TooltipContent>
        </Tooltip>
        {selected && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7" asChild>
                <a href={contentUrl(taskId, selected, true)} aria-label="下载文件">
                  <Download />
                </a>
              </Button>
            </TooltipTrigger>
            <TooltipContent>下载这个文件</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" className="size-7" asChild>
              <a href={`/api/tasks/${encodeURIComponent(taskId)}/files/archive?path=`} aria-label="打包下载">
                <FileArchive />
              </a>
            </Button>
          </TooltipTrigger>
          <TooltipContent>打包下载整个工作区</TooltipContent>
        </Tooltip>
      </div>
      {error && (
        <div className="flex shrink-0 items-start gap-2 border-b bg-destructive/10 px-3 py-2 text-xs">
          <span className="min-w-0 flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="关闭错误"><X className="size-3.5" /></button>
        </div>
      )}
      {historyOpen && (
        <div className="scrollbar-thin max-h-48 shrink-0 overflow-y-auto border-b px-2 py-1 text-xs">
          <div className="flex items-center gap-2 py-1 text-muted-foreground">
            <span className="flex-1">历史版本{selected ? `：${selected}` : '（先在左边选一个文件）'}</span>
            <button type="button" onClick={() => setHistoryOpen(false)} aria-label="收起历史版本"><X className="size-3.5" /></button>
          </div>
          {history.isPending && <p className="py-1 text-muted-foreground">读取中…</p>}
          {history.isError && <p className="py-1 text-destructive">读取失败</p>}
          {history.data?.versions.length === 0 && <p className="py-1 text-muted-foreground">还没有历史版本；覆盖写入或交付时会自动留一份。</p>}
          {history.data?.versions.map((entry) => (
            <div key={entry.n} className="flex items-center gap-2 border-t py-1">
              <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">{new Date(entry.createdAt).toLocaleString('zh-CN')} · {entry.reason}</span>
              <Button variant="ghost" size="sm" className="h-6 px-2" disabled={!selected} onClick={() => void openVersion(entry.n)}>查看</Button>
              <Button variant="outline" size="sm" className="h-6 px-2" onClick={() => void restore(entry.n)}><RotateCcw /> 恢复</Button>
            </div>
          ))}
        </div>
      )}
      {replaying && (
        <div className="flex shrink-0 items-start gap-2 border-b bg-warn/10 px-3 py-2 text-xs">
          <History className="mt-0.5 size-3.5 shrink-0 text-warn" />
          {/* Only file.* tools are logged; files written from a shell or Python script are not, so no "none yet" claim. */}
          <div className="min-w-0">
            <p>文件树是现在的样子，不是这一步当时的。{view.fileLog.length > 0 && '到这一步为止用文件工具改过：'}</p>
            {view.fileLog.length > 0 && (
              <p className="mt-0.5 truncate font-mono text-muted-foreground">{view.fileLog.slice(-6).map((f) => f.path).join('、')}</p>
            )}
          </div>
        </div>
      )}
      <div className={cn('scrollbar-thin shrink-0 overflow-y-auto py-1', selected ? 'max-h-[38%] border-b' : 'min-h-0 flex-1')}>
        <Dir taskId={taskId} path="" depth={0} selected={selected} changed={changed} showHidden={showHidden} onSelect={setSelected} />
      </div>
      {editing ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b px-2 py-1 font-mono text-[11px] text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">{editing.path}</span>
            <Button size="sm" className="h-7" disabled={saving} onClick={() => void save()}><Save /> {saving ? '保存中…' : '保存'}</Button>
            <Button variant="ghost" size="sm" className="h-7" onClick={() => setEditing(null)}>取消</Button>
          </div>
          <Textarea
            value={editing.text}
            onChange={(event) => setEditing((current) => (current ? { ...current, text: event.target.value } : current))}
            className="min-h-0 flex-1 resize-none rounded-none border-0 font-mono text-xs focus-visible:ring-0"
            aria-label="文件内容"
          />
        </div>
      ) : versionView ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b px-2 py-1 text-xs">
            <span className="min-w-0 flex-1 truncate">版本 {versionView.n} · {versionView.path}</span>
            <Button size="sm" className="h-7" onClick={() => void restore(versionView.n)}><RotateCcw /> 恢复这个版本</Button>
            <Button variant="ghost" size="sm" className="h-7" onClick={() => setVersionView(null)}>关闭</Button>
          </div>
          <pre className="scrollbar-thin min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-xs">{versionView.text}</pre>
        </div>
      ) : selected && (
        <div className="scrollbar-thin min-h-0 flex-1 overflow-auto">
          <FilePreview key={selected} taskId={taskId} path={selected} />
        </div>
      )}
    </div>
  )
}
