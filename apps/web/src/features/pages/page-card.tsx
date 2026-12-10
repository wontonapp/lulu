import { ExternalLink, FileChart, FileCode, FileText, Globe } from '@/components/icons'

import type { PageRef } from '@/features/agents/model'

import { usePage } from './data'
import { cn } from '@/lib/utils'

const EXT_ICON: Record<string, typeof Globe> = {
  html: Globe,
  md: FileText,
  csv: FileChart,
  xlsx: FileChart,
  pdf: FileText,
  json: FileCode,
  txt: FileText,
}

export function pageExt(page: PageRef): string {
  if (page.kind === 'page') return 'html'
  const match = /\.([A-Za-z0-9]{1,6})$/.exec(page.title)
  return match?.[1]?.toLowerCase() ?? ''
}

const TYPE_LABEL: Record<string, string> = {
  html: '网页',
  md: '文稿',
  csv: '表格',
  xlsx: '表格',
  pdf: 'PDF',
  json: '数据',
  txt: '文本',
}

export function pageTypeLabel(page: PageRef): string {
  return TYPE_LABEL[pageExt(page)] ?? '文件'
}

/** The card in the stream; the title says what it is, not how big it is. */
export function PageCard({ page, onOpen, className }: { page: PageRef; onOpen?: () => void; className?: string }) {
  const detail = usePage(page.id)
  const title = detail.data?.title ?? page.title
  const version = detail.data?.version ?? page.version
  const Icon = EXT_ICON[pageExt(page)] ?? FileText
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'group flex w-full max-w-md items-center gap-3 rounded-lg border bg-card p-2.5 pr-1.5 text-left transition-colors hover:border-ring/50',
        className,
      )}
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
        <Icon className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{title}</span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {pageTypeLabel(page)} · 第 {version} 版
        </span>
      </span>
      <span className="grid size-8 shrink-0 place-items-center rounded text-muted-foreground group-hover:text-foreground">
        <ExternalLink className="size-4" />
      </span>
    </button>
  )
}
