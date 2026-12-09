import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, FileSearch } from '@/components/icons'
import { Markdown, MarkdownCode } from '@/features/markdown'

import { ErrorState } from '@/components/error-state'
import { describeError, type ErrorCopy } from '@/lib/errors'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { api, apiFetch } from '@/lib/api'
import { formatBytes } from '@/lib/format'

import { HtmlFrame, selfContained } from './html-frame'

interface TextContent {
  kind: 'text' | 'binary'
  path: string
  name: string
  mime: string
  size: number
  truncated?: boolean
  text?: string
}

const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic|heif)$/i
const PDF = /\.pdf$/i
const OFFICE = /\.(docx?|xlsx?|pptx?|odt|ods|odp)$/i
const MARKDOWN = /\.(md|markdown)$/i
const CSV = /\.(csv|tsv)$/i
const HTML = /\.html?$/i
/** Prose the Agent wrote (notes, wishes, plain reports): wrapped like text, not scrolled like code. */
const PLAIN = /\.(txt|text|log)$/i
const ARCHIVE = /\.(zip|rar|7z|tar|gz|bz2|xz)$/i
const WORD = /\.(docx?|odt)$/i
const SHEET = /\.(xlsx?|csv|tsv|ods)$/i
const SLIDES = /\.(pptx?|odp)$/i

/** A name a person recognizes instead of application/octet-stream. */
function fileKind(mime: string, name: string): string {
  if (IMAGE.test(name)) return '图片'
  if (PDF.test(name)) return 'PDF 文件'
  if (WORD.test(name)) return 'Word 文档'
  if (SHEET.test(name)) return '表格'
  if (SLIDES.test(name)) return '幻灯片'
  if (ARCHIVE.test(name)) return '压缩包'
  const top = mime.split('/')[0]
  if (top === 'image') return '图片'
  if (top === 'audio') return '音频'
  if (top === 'video') return '视频'
  if (top === 'text') return '文本文件'
  if (mime === 'application/pdf') return 'PDF 文件'
  if (mime === 'application/zip') return '压缩包'
  return '文件'
}

const LANGS: Record<string, string> = {
  ts: 'typescript', tsx: 'tsx', js: 'javascript', jsx: 'jsx', mjs: 'javascript', py: 'python', sh: 'bash', bash: 'bash',
  json: 'json', html: 'html', htm: 'html', css: 'css', yml: 'yaml', yaml: 'yaml', toml: 'toml', sql: 'sql', go: 'go',
  rs: 'rust', java: 'java', c: 'c', h: 'c', cpp: 'cpp', rb: 'ruby', php: 'php', xml: 'xml',
}

export function contentUrl(taskId: string, path: string, download = false): string {
  const q = new URLSearchParams({ path })
  return download
    ? `/api/tasks/${encodeURIComponent(taskId)}/files/download?${q}`
    : `/api/tasks/${encodeURIComponent(taskId)}/files/content?${q}`
}

function parseCsv(text: string, sep: string): string[][] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .slice(0, 300)
    .map((line) => line.split(sep).map((cell) => cell.replace(/^"|"$/g, '')))
}

/** Agent-made pages and HTML reports: show them rendered, with the source one click away. */
function HtmlPreview({ text }: { text: string }) {
  const [view, setView] = useState<'page' | 'source'>('page')
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1">
        <Button size="sm" variant={view === 'page' ? 'secondary' : 'ghost'} className="h-6 px-2 text-xs" onClick={() => setView('page')}>
          网页
        </Button>
        <Button size="sm" variant={view === 'source' ? 'secondary' : 'ghost'} className="h-6 px-2 text-xs" onClick={() => setView('source')}>
          源码
        </Button>
      </div>
      {view === 'page' ? (
        <HtmlFrame html={text} title="网页" />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto p-3 text-xs [&_pre]:!m-0">
          <MarkdownCode code={text} language="html" />
        </div>
      )}
    </div>
  )
}

function TextPreview({ taskId, path }: { taskId: string; path: string }) {
  const query = useQuery({
    queryKey: ['files', taskId, 'content', path],
    queryFn: () => api<TextContent>(contentUrl(taskId, path)),
    retry: false,
  })
  if (query.isPending) return <Skeleton className="m-3 h-40" />
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  const data = query.data
  if (data.kind !== 'text' || typeof data.text !== 'string') {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileSearch />
          </EmptyMedia>
          <EmptyTitle>这个文件不能直接预览</EmptyTitle>
          <EmptyDescription>
            {fileKind(data.mime, data.name)} · {formatBytes(data.size)}
          </EmptyDescription>
        </EmptyHeader>
        <Button size="sm" variant="outline" asChild>
          <a href={contentUrl(taskId, path, true)}>
            <Download /> 下载
          </a>
        </Button>
      </Empty>
    )
  }
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  const notice = data.truncated ? <p className="px-3 py-1.5 text-xs text-muted-foreground">文件太大，只显示了开头部分。</p> : null
  if (HTML.test(path) && !data.truncated && selfContained(data.text)) return <HtmlPreview text={data.text} />
  if (MARKDOWN.test(path)) {
    return (
      <div className="px-5 py-4">
        {notice}
        <Markdown mode="static" className="md">
          {data.text}
        </Markdown>
      </div>
    )
  }
  if (CSV.test(path)) {
    const rows = parseCsv(data.text, ext === 'tsv' ? '\t' : ',')
    const [head, ...body] = rows
    return (
      <div className="overflow-auto p-3">
        {notice}
        <table className="w-full border-collapse font-mono text-xs">
          {head && (
            <thead>
              <tr>
                {head.map((cell, i) => (
                  <th key={i} className="sticky top-0 border-b bg-muted px-2 py-1.5 text-left font-medium">
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {body.map((row, r) => (
              <tr key={r} className="border-b border-border/60 hover:bg-muted/40">
                {row.map((cell, i) => (
                  <td key={i} className="px-2 py-1 whitespace-nowrap">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }
  if (PLAIN.test(path)) {
    return (
      <div className="px-5 py-4">
        {notice}
        <pre className={ext === 'log' ? 'font-mono text-xs leading-relaxed whitespace-pre-wrap break-all' : 'font-sans text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]'}>
          {data.text}
        </pre>
      </div>
    )
  }
  return (
    <div className="p-3 text-xs [&_pre]:!m-0">
      {notice}
      <MarkdownCode code={data.text} language={LANGS[ext] ?? 'text'} />
    </div>
  )
}

function DocumentPreview({ taskId, path }: { taskId: string; path: string }) {
  const [page, setPage] = useState(1)
  const [pages, setPages] = useState(0)
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [reload, setReload] = useState(0)
  const [imgFailed, setImgFailed] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setError(null)
    setImgFailed(null)
    apiFetch(`/api/tasks/${encodeURIComponent(taskId)}/files/preview-image`, { query: { path, page }, signal: controller.signal, timeoutMs: 90_000 })
      .then(async (response) => {
        const total = Number(response.headers.get('x-page-count') ?? 0)
        const shown = Number(response.headers.get('x-page') ?? page)
        const blob = await response.blob()
        setPages(total)
        setUrl((previous) => {
          if (previous) URL.revokeObjectURL(previous)
          return URL.createObjectURL(blob)
        })
        if (shown !== page) setPage(shown)
      })
      .catch((failure: Error) => {
        if (failure.name !== 'AbortError') setError(failure)
      })
    return () => controller.abort()
  }, [taskId, path, page, reload])

  const failure = error ? describeError(error) : undefined
  const unopenable = failure?.code === 'invalid_input'
  const copy: ErrorCopy | undefined =
    failure?.code === 'invalid_input' ? { ...failure, title: '这个文件打不开', hint: (error as Error).message } : undefined
  return (
    <div className="flex h-full min-h-0 flex-col bg-muted/30">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b bg-card px-2">
        <Button variant="ghost" size="icon" className="size-7" disabled={page <= 1} onClick={() => setPage((n) => n - 1)} aria-label="上一页">
          <ChevronLeft />
        </Button>
        <span className="min-w-14 text-center font-mono text-[11px] text-muted-foreground">{pages > 0 ? `${page} / ${pages}` : '…'}</span>
        <Button variant="ghost" size="icon" className="size-7" disabled={pages === 0 || page >= pages} onClick={() => setPage((n) => n + 1)} aria-label="下一页">
          <ChevronRight />
        </Button>
        <span className="min-w-0 flex-1 truncate px-1 text-[11px] text-muted-foreground">{path.split('/').pop()}</span>
        <Button variant="outline" size="sm" className="h-7" asChild>
          <a href={contentUrl(taskId, path, true)} download={path.split('/').pop()}>
            <Download /> 下载
          </a>
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        {error ? (
          <ErrorState error={error} copy={copy} onRetry={unopenable ? undefined : () => setReload((n) => n + 1)} />
        ) : imgFailed && url ? (
          <ErrorState
            copy={{ code: 'image_failed', title: '这一页没显示出来', hint: '这一页没加载出来，重试一下试试。', detail: `第 ${page} 页 · ${path} · ${imgFailed}` }}
            onRetry={() => setReload((n) => n + 1)}
          />
        ) : url ? (
          <img
            src={url}
            alt={`${path} 第 ${page} 页`}
            className="mx-auto max-w-full rounded border bg-white shadow-sm"
            onError={() => setImgFailed(url)}
          />
        ) : (
          <Skeleton className="mx-auto h-96 w-full max-w-2xl" />
        )}
      </div>
    </div>
  )
}

export function FilePreview({ taskId, path }: { taskId: string; path: string }) {
  if (IMAGE.test(path)) {
    return (
      <div className="grid h-full place-items-center overflow-auto bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:16px_16px] p-4">
        <img src={contentUrl(taskId, path)} alt={path} className="max-h-full max-w-full rounded border bg-card object-contain" />
      </div>
    )
  }
  if (PDF.test(path) || OFFICE.test(path)) {
    return <DocumentPreview taskId={taskId} path={path} />
  }
  return <TextPreview taskId={taskId} path={path} />
}
