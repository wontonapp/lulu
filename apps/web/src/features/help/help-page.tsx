import { ArrowLeft } from '@/components/icons'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router'

import { Mark } from '@/components/brand'
import { ErrorState } from '@/components/error-state'
import { Skeleton } from '@/components/ui/skeleton'
import { Markdown } from '@/features/markdown'

const SLUG = /^[a-z0-9-]+$/

/** Help pages are plain files under /help; they are public. */
export function HelpPage() {
  const { page = 'index' } = useParams()
  const slug = SLUG.test(page) ? page : 'index'
  const [text, setText] = useState<string>()
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let live = true
    setText(undefined)
    setFailed(false)
    fetch(`/help/${slug}.md`)
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status))
        return response.text()
      })
      .then((body) => live && setText(body))
      .catch(() => live && setFailed(true))
    return () => {
      live = false
    }
  }, [slug, reload])

  return (
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-10 border-b bg-background/90 backdrop-blur">
        <div className="mx-auto flex h-12 max-w-2xl items-center gap-2 px-4">
          <ButtonLink to="/">
            <ArrowLeft className="size-4" /> 噜噜
          </ButtonLink>
          <Link to="/help"><HelpMark /></Link>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 py-6">
        {failed ? (
          <ErrorState
            copy={{ code: 'not_found', title: '没有这一页', hint: '可能写错了地址。', detail: undefined }}
            onRetry={() => setReload((value) => value + 1)}
          />
        ) : text === undefined ? (
          <div className="space-y-3">
            <Skeleton className="h-7 w-1/2" />
            {[0, 1, 2, 3].map((line) => <Skeleton key={line} className="h-4 w-full" />)}
          </div>
        ) : (
          <article className="max-w-none text-sm">
            <Markdown>{text}</Markdown>
          </article>
        )}
      </main>
    </div>
  )
}

function ButtonLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      {children}
    </Link>
  )
}

export function HelpMark() {
  return (
    <span className="flex items-center gap-2">
      <Mark className="size-5" />
      帮助
    </span>
  )
}
