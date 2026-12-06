import { Globe, LinkOff, ShieldQuestionMark } from '@/components/icons'
import { useState } from 'react'
import { Link, useParams } from 'react-router'

import { Mark } from '@/components/brand'
import { Button } from '@/components/ui/button'

import { PageShell } from '@/features/pages/page-shell'
import { useSharedPage } from '@/features/pages/data'
import { PageLoading } from '@/components/step-eyes'

/** Public shell for a share link: the page runs on the preview origin below. */
export function SharePage() {
  const { token } = useParams()
  const shared = useSharedPage(token)
  const [permissions, setPermissions] = useState(false)

  if (shared.isPending) {
    return (
      <div className="flex min-h-dvh flex-col">
        <Header />
        <PageLoading className="flex-1" />
      </div>
    )
  }

  if (shared.isError || shared.data?.closed) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 px-6 text-center">
        <LinkOff className="size-8 text-muted-foreground" />
        <p className="text-sm font-medium">这个分享已关闭</p>
        <Link to="/" className="text-xs text-muted-foreground underline-offset-4 hover:underline">
          去噜噜
        </Link>
      </div>
    )
  }

  const { page, url } = shared.data.data
  return (
    <div className="flex min-h-dvh flex-col">
      <Header title={page.title} author={page.author} onPermissions={() => setPermissions(true)} />
      <PageShell
        bare
        permissionsOpen={permissions}
        onPermissionsOpenChange={setPermissions}
        pageId={page.id}
        url={url}
        title={page.title}
        capabilities={page.capabilities}
        onUrlStale={() => void shared.refetch()}
      />
    </div>
  )
}

function Header({ title, author, onPermissions }: { title?: string; author?: string; onPermissions?: () => void }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-card px-3">
      <Globe className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{title ?? '网页'}</div>
        {author && <div className="truncate text-[11px] text-muted-foreground">{author} 分享</div>}
      </div>
      {onPermissions && (
        <Button variant="ghost" size="sm" className="h-8 shrink-0 gap-1 px-2 text-xs text-muted-foreground" onClick={onPermissions} aria-label="网页权限">
          <ShieldQuestionMark className="size-3.5" /> 权限
        </Button>
      )}
      <Link to="/" className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
        <Mark className="size-5 rounded-md" /> 噜噜
      </Link>
    </header>
  )
}
