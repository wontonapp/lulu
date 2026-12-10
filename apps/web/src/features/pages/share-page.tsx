import { Globe, LinkOff, ShieldQuestionMark } from '@/components/icons'
import { useState } from 'react'
import { Link, useParams } from 'react-router'

import { Mark } from '@/components/brand'
import { BackButton } from '@/components/page-header'
import { Button } from '@/components/ui/button'

import { useMe } from '@/features/auth/session'
import { PageShell } from '@/features/pages/page-shell'
import { useSharedPage } from '@/features/pages/data'
import { PageLoading } from '@/components/step-eyes'

/** Public shell for a share link: the page runs on the preview origin below. */
export function SharePage() {
  const { token } = useParams()
  const shared = useSharedPage(token)
  const me = useMe()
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
      <div className="flex min-h-dvh flex-col">
        <Header />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <LinkOff className="size-8 text-muted-foreground" />
          <p className="text-sm font-medium">已停止分享</p>
          <Link to="/" className="text-xs text-muted-foreground underline-offset-4 hover:underline">
            去噜噜
          </Link>
        </div>
      </div>
    )
  }

  const { page, url } = shared.data.data
  return (
    <div className="flex min-h-dvh flex-col">
      <Header title={page.title} author={page.author} onPermissions={() => setPermissions(true)} />
      <PageShell
        permissionsOpen={permissions}
        onPermissionsOpenChange={setPermissions}
        pageId={page.id}
        version={page.version}
        url={url}
        title={page.title}
        capabilities={page.capabilities}
        viewer={page.viewer}
        me={{ id: me.data?.id ?? '', name: me.data?.displayName || me.data?.username || '' }}
        onArtifact={() => void shared.refetch()}
        onUrlStale={() => void shared.refetch()}
      />
    </div>
  )
}

function Header({ title, author, onPermissions }: { title?: string; author?: string; onPermissions?: () => void }) {
  return (
    <header className="flex h-(--bar) shrink-0 items-center gap-2 pt-[env(safe-area-inset-top)] pr-3 pl-1.5">
      <BackButton />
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
      <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Mark className="size-5 rounded-md" /> 噜噜
      </span>
    </header>
  )
}
