import { Globe, Trash } from '@/components/icons'
import { Link } from 'react-router'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { BackLink } from '@/components/back-link'
import { usePageActions, usePages, formatDate } from '@/features/pages/data'
import { RailShell } from '@/features/agents/rail-shell'

export function PagesPage() {
  const pages = usePages()

  return (
    <RailShell active="me">
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-10 border-b bg-background/90 backdrop-blur">
        <div className="mx-auto flex h-12 max-w-3xl items-center gap-2 px-3">
          <BackLink />
          <h1 className="text-sm font-medium">我的网页</h1>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-3 px-4 py-6 md:px-6">
        {pages.isPending ? (
          navigator.onLine ? <Skeleton className="h-40" /> : null
        ) : pages.isError ? (
          <ErrorState error={pages.error} onRetry={() => void pages.refetch()} />
        ) : pages.data.length === 0 ? (
          <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
            <Globe className="mx-auto mb-2 size-6" />
            还没有网页。
          </div>
        ) : (
          pages.data.map((page) => <Row key={page.id} id={page.id} title={page.title} updatedAt={page.updatedAt} versions={page.versionCount} shared={!!page.shareToken} />)
        )}
      </main>
    </div>
    </RailShell>
  )
}

function Row({ id, title, updatedAt, versions, shared }: { id: string; title: string; updatedAt: number; versions: number; shared: boolean }) {
  const actions = usePageActions(id)

  return (
    <div className="flex items-center gap-3 rounded-xl border bg-card p-3">
      <Link to={`/pages/${id}`} className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{title}</div>
        <div className="mt-0.5 text-xs text-muted-foreground">
          {formatDate(updatedAt)} · {versions} 个版本{shared ? ' · 分享中' : ''}
        </div>
      </Link>
      <Button
        variant="ghost"
        size="icon"
        className="size-8 text-muted-foreground"
        aria-label={`删除 ${title}`}
        onClick={() => {
          if (window.confirm(`删除“${title}”？30 天后清掉。`)) actions.remove.mutate()
        }}
      >
        <Trash />
      </Button>
    </div>
  )
}
