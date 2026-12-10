import { toast } from 'sonner'
import { Link } from 'react-router'

import { ErrorState } from '@/components/error-state'
import { Check, ChevronRight, PuzzleRow, RotateCw, Search } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { useConnectors } from '@/features/connect/data'
import { LuluShell } from '@/features/lulu/lulu-shell'
import { describeError } from '@/lib/errors'
import { cn } from '@/lib/utils'

import { useClearSpeechStyle, useRefreshSpeechStyle, useSetSpeechStyle, useSpeechStyle, type StyleView } from './data'
import { StyleFailure } from './failure'

function fail(failure: unknown): void {
  const copy = describeError(failure)
  toast.error(copy.title, { description: copy.hint })
}

function StyleCard({ style, busy, onRefresh, onClear }: { style: StyleView; busy: boolean; onRefresh: () => void; onClear: () => void }) {
  const clear = <Button variant="outline" size="sm" disabled={busy} data-action="clear" onClick={onClear}>不用了</Button>
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex min-h-8 items-center gap-3">
        <Link to={`/settings/connect/installed/${encodeURIComponent(style.skillId)}`} className="flex min-w-0 flex-1 items-center gap-1 text-sm font-medium hover:underline">
          <span className="truncate">{style.name}</span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </Link>
        {style.status === 'extracting' ? (
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-seal" data-style-status="extracting"><Spinner /> 正在提炼</span>
        ) : style.status === 'ready' ? (
          <span className="shrink-0 text-xs text-muted-foreground" data-style-status="ready">已生效</span>
        ) : null}
      </div>
      {style.status === 'ready' && <p className="min-w-0 whitespace-pre-wrap break-words text-sm leading-relaxed">{style.rules}</p>}
      {style.status === 'failed' ? (
        <StyleFailure style={style} busy={busy} onRetry={onRefresh}>{clear}</StyleFailure>
      ) : (
        <div className="flex flex-wrap gap-2">
          {style.status === 'ready' && <Button variant="outline" size="sm" disabled={busy} data-action="redo" onClick={onRefresh}><RotateCw /> 重新提炼</Button>}
          {clear}
        </div>
      )}
    </section>
  )
}

function Skills({ current, busy, onPick }: { current: string | undefined; busy: boolean; onPick: (id: string) => void }) {
  const connectors = useConnectors()
  if (connectors.isError) return <ErrorState compact error={connectors.error} onRetry={() => void connectors.refetch()} />
  if (!connectors.data) return <Skeleton className="h-24 rounded-xl" />
  const installed = connectors.data.connectors.filter((one) => one.kind === 'skill')
  const skills = installed.filter((one) => one.enabled)
  if (skills.length === 0) {
    const [text, to, label] = installed.length === 0 ? ['还没装技能', '/settings/connect/more', '找更多'] : ['装的技能都关着', '/settings/connect', '去打开']
    return (
      <div className="flex items-center gap-3 rounded-xl border bg-card px-4 py-3">
        <p className="flex-1 text-sm">{text}</p>
        <Button asChild variant="outline" size="sm"><Link to={to}>{installed.length === 0 && <Search />} {label}</Link></Button>
      </div>
    )
  }
  return (
    <section className="space-y-1.5">
      <h2 className="px-1 text-xs text-muted-foreground">技能</h2>
      <div className="divide-y overflow-hidden rounded-xl border bg-card">
        {skills.map((skill) => (
          <button
            key={skill.id}
            type="button"
            disabled={busy}
            data-skill={skill.id}
            onClick={() => { if (skill.id !== current) onPick(skill.id) }}
            className={cn('flex min-h-12 w-full items-center gap-3 px-4 text-left text-sm transition-colors hover:bg-muted disabled:opacity-60', skill.id === current && 'font-medium')}
          >
            <PuzzleRow className="size-6 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{skill.name}</span>
            {skill.id === current && <Check className="size-5 shrink-0" />}
          </button>
        ))}
      </div>
    </section>
  )
}

/** Which installed skill the lulu speaks like, what was distilled from it, and the skills to switch to. */
export function StylePage() {
  const style = useSpeechStyle()
  const set = useSetSpeechStyle()
  const clear = useClearSpeechStyle()
  const refresh = useRefreshSpeechStyle()
  // One write at a time: a second request while the first is out could land in the other order.
  const busy = set.isPending || clear.isPending || refresh.isPending
  return (
    <LuluShell title="说话风格" active="/settings/style">
      {style.isError ? (
        <ErrorState compact error={style.error} onRetry={() => void style.refetch()} />
      ) : style.data === undefined ? (
        <Skeleton className="h-32 rounded-xl" />
      ) : (
        <div className="space-y-6">
          {style.data && <StyleCard style={style.data} busy={busy} onRefresh={() => refresh.mutate(undefined, { onError: fail })} onClear={() => clear.mutate(undefined, { onError: fail })} />}
          <Skills current={style.data?.skillId} busy={busy} onPick={(id) => set.mutate(id, { onError: fail })} />
        </div>
      )}
    </LuluShell>
  )
}
