import { useEffect, useState } from 'react'
import { useParams } from 'react-router'

import { ErrorState } from '@/components/error-state'
import { PageHeader } from '@/components/page-header'
import { Skeleton } from '@/components/ui/skeleton'

import { HelpArticle } from './help-article'
import { HelpIndex } from './help-index'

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
        // The file server answers a missing page with the app's index.html and a 200.
        if (response.headers.get('content-type')?.includes('text/html')) throw new Error('not a help page')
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
      <PageHeader title="帮助" className="mx-auto max-w-2xl" />
      <main className="mx-auto max-w-2xl px-4 py-6 sm:py-8">
        {failed ? (
          <ErrorState
            copy={{ code: 'not_found', title: '没有这一页', hint: '可能写错了地址。', detail: undefined }}
            onRetry={() => setReload((value) => value + 1)}
          />
        ) : text === undefined ? (
          <div className="space-y-3">
            <Skeleton className="h-7 w-1/3" />
            <Skeleton className="h-4 w-2/3" />
            <div className="grid grid-cols-1 gap-2.5 pt-4 sm:grid-cols-2">
              {[0, 1, 2, 3].map((card) => (
                <Skeleton key={card} className="h-14 w-full rounded-xl" />
              ))}
            </div>
          </div>
        ) : slug === 'index' ? (
          <HelpIndex markdown={text} />
        ) : (
          <HelpArticle markdown={text} />
        )}
      </main>
    </div>
  )
}
