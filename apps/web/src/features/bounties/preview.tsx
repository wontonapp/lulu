import { useEffect, useRef, useState } from 'react'

import { ErrorState } from '@/components/error-state'
import { ChevronLeft, ChevronRight, FileTextRow } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { HtmlFrame, selfContained } from '@/features/computer/html-frame'
import { Markdown } from '@/features/markdown'
import { SandboxFrame } from '@/features/pages/page-frame'
import { apiFetch } from '@/lib/api'
import { formatBytes } from '@/lib/format'
import { previewSrc, usePreviewOrigin } from '@/lib/preview'

import { bountyError } from './errors'

/** Word, spreadsheet, slides and PDF: the gate answers a page picture or, for a bare PDF, the file itself. */
const DOCUMENT = /(msword|officedocument|opendocument|pdf)/
const TEXT_MIME = /^(text\/|application\/(json|xml|x-yaml|yaml|toml|x-sh))/
const TEXT_NAME = /\.(md|markdown|txt|text|log|csv|tsv|json|ya?ml|toml|py|js|ts|sh|sql|html?)$/i
const MARKDOWN = /\.(md|markdown)$/i
const HTML = /\.html?$/i
/** The same transparent-picture backdrop the task file preview uses. */
const CHECKER = 'bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:16px_16px]'

/** Only the preview gateway serves a page a frame can open; an HTML file the API hands out is read like any text. */
function onGateway(url: string): boolean {
  try {
    const { pathname } = new URL(url, window.location.origin)
    return pathname.startsWith('/p/') || pathname.startsWith('/s/')
  } catch {
    return false
  }
}

export const isDocument = (mime: string): boolean => DOCUMENT.test(mime)
const isText = (mime: string, name: string): boolean => TEXT_MIME.test(mime) || TEXT_NAME.test(name)

const withPage = (url: string, page: number): string => (page <= 1 ? url : `${url}${url.includes('?') ? '&' : '?'}page=${page}`)

/** What the preview gate says when a type cannot be shown. */
export function NoPreview({ name, bytes }: { name?: string; bytes?: number }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-dashed px-3 py-6 text-sm text-muted-foreground">
      <FileTextRow className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">这个类型没法预览{name ? `：${name}` : ''}{bytes !== undefined ? ` · ${formatBytes(bytes)}` : ''}</span>
    </div>
  )
}

/**
 * A picture or video whose address may have expired (it lasts 15 minutes): the first failure asks
 * for a fresh address once, a second one leaves a manual refresh. Nothing is polled.
 */
function Media({ src, alt, video, onRefresh }: { src: string; alt: string; video: boolean; onRefresh: (() => void) | undefined }) {
  // `attempt` remounts the element for a real second request; `failures` only counts bad loads in a row.
  const [attempt, setAttempt] = useState(0)
  const [failures, setFailures] = useState(0)
  const failed = (): void => {
    setFailures((count) => count + 1)
    if (failures === 0) {
      setAttempt((count) => count + 1)
      onRefresh?.()
    }
  }
  if (failures >= 2) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-3 py-6 text-sm text-muted-foreground">
        <span>这一项没显示出来，预览地址可能过期了。</span>
        {onRefresh && <Button size="sm" variant="outline" onClick={() => { setFailures(1); setAttempt((count) => count + 1); onRefresh() }}>刷新预览</Button>}
      </div>
    )
  }
  return video ? (
    <video key={attempt} src={src} controls playsInline onLoadedData={() => setFailures(0)} onError={failed} className="mx-auto max-h-[70dvh] w-full rounded-lg border bg-black" />
  ) : (
    <img key={attempt} src={src} alt={alt} onLoad={() => setFailures(0)} onError={failed} className={`mx-auto max-h-[70dvh] w-auto max-w-full rounded-lg border ${CHECKER}`} />
  )
}

type Loaded = { kind: 'pages'; url: string; pages: number; page: number } | { kind: 'pdf'; url: string }

/** Page pictures come with `x-page-count`, so the last page is known and the next button stops there. */
function Document({ url, name, onRefresh }: { url: string; name: string; onRefresh: (() => void) | undefined }) {
  const [page, setPage] = useState(1)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [reload, setReload] = useState(0)
  const held = useRef<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setError(null)
    apiFetch(withPage(url, page), { signal: controller.signal, timeoutMs: 90_000 })
      .then(async (response) => {
        const type = response.headers.get('content-type') ?? ''
        const blob = await response.blob()
        if (controller.signal.aborted) return
        const next: Loaded = type.startsWith('application/pdf')
          ? { kind: 'pdf', url: URL.createObjectURL(blob) }
          : { kind: 'pages', url: URL.createObjectURL(blob), pages: Number(response.headers.get('x-page-count') ?? 0), page: Number(response.headers.get('x-page') ?? page) }
        if (held.current) URL.revokeObjectURL(held.current)
        held.current = next.url
        setLoaded(next)
        if (next.kind === 'pages' && next.page !== page) setPage(next.page)
      })
      .catch((failure: Error) => {
        if (failure.name !== 'AbortError') setError(failure)
      })
    return () => controller.abort()
  }, [url, page, reload])
  useEffect(() => () => {
    if (held.current) URL.revokeObjectURL(held.current)
  }, [])

  if (error) return <ErrorState compact copy={bountyError(error)} error={error} onRetry={() => { onRefresh?.(); setReload((count) => count + 1) }} />
  if (!loaded) return <Skeleton className="h-64 w-full" />
  if (loaded.kind === 'pdf') return <iframe src={loaded.url} title={name} className="h-[70dvh] w-full rounded-lg border bg-card" />
  return (
    <div className="space-y-2">
      <img src={loaded.url} alt={`${name} 第 ${loaded.page} 页`} className="mx-auto max-h-[70dvh] w-auto max-w-full rounded-lg border bg-card" />
      <div className="flex items-center justify-center gap-2 text-sm">
        <Button size="sm" variant="outline" aria-label="上一页" disabled={page <= 1} onClick={() => setPage((one) => Math.max(1, one - 1))}><ChevronLeft /></Button>
        <span className="tabular-nums text-muted-foreground">{loaded.pages > 0 ? `第 ${loaded.page} / ${loaded.pages} 页` : `第 ${loaded.page} 页`}</span>
        <Button size="sm" variant="outline" aria-label="下一页" disabled={loaded.pages === 0 || page >= loaded.pages} onClick={() => setPage((one) => Math.min(loaded.pages, one + 1))}><ChevronRight /></Button>
      </div>
    </div>
  )
}

/** Text is read through the API and shown in place; the gate hands most of it out as an attachment, which a frame would download. */
function Text({ url, name, onRefresh }: { url: string; name: string; onRefresh: (() => void) | undefined }) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setError(null)
    apiFetch(url, { signal: controller.signal })
      .then((response) => response.text())
      .then(setText)
      .catch((failure: Error) => {
        if (failure.name !== 'AbortError') setError(failure)
      })
    return () => controller.abort()
  }, [url, reload])
  if (error) return <ErrorState compact copy={bountyError(error)} error={error} onRetry={() => { onRefresh?.(); setReload((count) => count + 1) }} />
  if (text === null) return <Skeleton className="h-40 w-full" />
  if (HTML.test(name) && selfContained(text)) {
    return (
      <div className="flex h-[60dvh] min-h-0 flex-col overflow-hidden rounded-lg border">
        <HtmlFrame html={text} title={name} />
      </div>
    )
  }
  return (
    <div className="max-h-[70dvh] min-h-0 overflow-auto rounded-lg border bg-card p-3">
      {MARKDOWN.test(name) ? (
        <Markdown mode="static" className="md">{text}</Markdown>
      ) : (
        <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap">{text}</pre>
      )}
    </div>
  )
}

/**
 * One thing to look at. Only page versions open in the sandboxed frame of the page library;
 * pictures and video show as they are, documents go page by page, text reads in place.
 * No address means no preview.
 */
export function ItemView({
  url,
  kind,
  mime,
  name,
  bytes,
  onRefresh,
}: {
  url: string | null
  kind: string
  mime: string
  name: string
  bytes?: number
  /** Asks for a fresh preview address. */
  onRefresh?: () => void
}) {
  const origin = usePreviewOrigin()
  if (!url) return <NoPreview name={name} {...(bytes !== undefined ? { bytes } : {})} />
  const src = previewSrc(url, origin)
  if (kind === 'page' && onGateway(url)) {
    return (
      <div className="flex h-[60dvh] flex-col overflow-hidden rounded-lg border">
        <SandboxFrame url={src} title={name} />
      </div>
    )
  }
  if (kind === 'image' || mime.startsWith('image/')) return <Media src={src} alt={name} video={false} onRefresh={onRefresh} />
  if (kind === 'video' || mime.startsWith('video/')) return <Media src={src} alt={name} video onRefresh={onRefresh} />
  if (isDocument(mime)) return <Document url={src} name={name} onRefresh={onRefresh} />
  if (isText(mime, name)) return <Text url={src} name={name} onRefresh={onRefresh} />
  return <NoPreview name={name} {...(bytes !== undefined ? { bytes } : {})} />
}
