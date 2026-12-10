import { useParams } from 'react-router'

import { PageHeader } from '@/components/page-header'
import { ErrorState } from '@/components/error-state'
import { Skeleton } from '@/components/ui/skeleton'
import { RailShell } from '@/features/agents/rail-shell'
import { usePage } from './data'
import { PageDiff } from './page-diff'

export function PageComparePage() {
  const { id = '' } = useParams()
  const page = usePage(id)

  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-3xl flex-col">
        <PageHeader title={page.data ? `对比 ${page.data.title}` : '对比版本'} />
        <main className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-6 md:px-6">
          {page.isPending ? (
            <Skeleton className="h-40" />
          ) : page.isError ? (
            <ErrorState error={page.error} onRetry={() => void page.refetch()} />
          ) : (
            <PageDiff pageId={page.data.id} versions={page.data.versions.map((one) => one.version)} base={page.data.version} />
          )}
        </main>
      </div>
    </RailShell>
  )
}
