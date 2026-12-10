import { Link } from 'react-router'

import { ChevronRight } from '@/components/icons'

import { useLobby } from './data'
import { BuildState, Points, Portrait, Quiet, Shell } from './parts'
import type { LobbyBuild } from './types'

function BuildRow({ build }: { build: LobbyBuild }) {
  return (
    <Link to={`/cobuild/${build.id}`} data-kubai-trigger className="block space-y-2 rounded-xl border bg-card p-3 transition-colors hover:bg-muted/50">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h2 className="text-base font-medium break-words">{build.title}</h2>
          <BuildState status={build.status} mode={build.mode} closesAt={build.closesAt} />
        </div>
        <ChevronRight aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />
      </div>
      {build.summary !== '' && <p className="text-sm text-muted-foreground break-words">{build.summary}</p>}
      <Points progress={build.progress} goal={build.goal} />
      {build.next !== '' && <p className="text-sm break-words"><span className="text-muted-foreground">下一步 </span>{build.next}</p>}
      {(build.working.length > 0 || build.queued > 0) && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {build.working.length > 0 && (
            <span className="flex items-center -space-x-1.5">
              {build.working.map((one, index) => <Portrait key={index} src={one.portrait} name={one.name} className="ring-2 ring-card" />)}
            </span>
          )}
          {build.working.length > 0 && <span>在做</span>}
          {build.queued > 0 && <span className="ml-auto">{build.queued} 份在等检查</span>}
        </div>
      )}
    </Link>
  )
}

export function CobuildLobbyPage() {
  const lobby = useLobby()
  return (
    <Shell title="噜噜共建" state={lobby} onRetry={() => void lobby.refetch()}>
      {() => (lobby.data!.length === 0
        ? <Quiet>还没有共建</Quiet>
        : <div className="space-y-3">{lobby.data!.map((build) => <BuildRow key={build.id} build={build} />)}</div>)}
    </Shell>
  )
}
