import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { ErrorState } from '@/components/error-state'
import { BAR_PILL } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { formatBytes } from '@/lib/format'

import { ConfirmDialog } from './confirm'
import { useBounty, useDeliver, useSourcePreview, useSources } from './data'
import { FILE_RULE } from './detail-page'
import { bountyError } from './errors'
import { BountyFrame, Failed, Waiting } from './frame'
import { ItemView } from './preview'
import type { Source } from './types'

const MAX_ITEMS = 10
const GROUPS: { group: Source['group']; label: string }[] = [
  { group: 'task', label: '这次交给噜噜的任务' },
  { group: 'other_tasks', label: '我其他任务的交付物' },
  { group: 'pets', label: '噜噜作品' },
  { group: 'pages', label: '网页版本' },
]

const kindOf = (source: Source): string =>
  source.kind === 'page_version' ? 'page' : source.mime.startsWith('image/') ? 'image' : source.mime.startsWith('video/') ? 'video' : 'file'

/** Before choosing, look: the preview address is asked for only while the box is open. */
function SourcePreview({ bountyId, source }: { bountyId: string; source: Source }) {
  const preview = useSourcePreview(bountyId, source)
  if (preview.isPending) return <Skeleton className="h-40" />
  if (preview.isError) return <ErrorState compact copy={bountyError(preview.error)} error={preview.error} onRetry={() => void preview.refetch()} />
  const mime = preview.data.mime || source.mime
  return (
    <ItemView
      url={preview.data.previewUrl}
      kind={kindOf(source)}
      mime={mime}
      name={source.name}
      bytes={source.bytes}
      onRefresh={() => void preview.refetch()}
    />
  )
}

function Choice({ bountyId, source, checked, locked, onToggle }: { bountyId: string; source: Source; checked: boolean; locked: boolean; onToggle: () => void }) {
  const [looking, setLooking] = useState(false)
  return (
    <li className="space-y-2 rounded-xl border bg-card p-3">
      <div className="flex items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 shrink-0" checked={checked} disabled={locked && !checked} onChange={onToggle} />
          <span className="min-w-0 truncate">{source.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(source.bytes)}</span>
        </label>
        <Button size="sm" variant="outline" aria-expanded={looking} aria-label={`预览 ${source.name}`} onClick={() => setLooking((one) => !one)}>
          {looking ? '收起' : '预览'}
        </Button>
      </div>
      {source.taskTitle && source.group !== 'task' && <p className="text-xs text-muted-foreground">来自：{source.taskTitle}</p>}
      {looking && <SourcePreview bountyId={bountyId} source={source} />}
    </li>
  )
}

export function BountyDeliverPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const bounty = useBounty(id)
  const sources = useSources(id)
  const deliver = useDeliver(id)
  const [picked, setPicked] = useState<Source[]>([])
  const [note, setNote] = useState('')
  const [confirm, setConfirm] = useState(false)
  const all = sources.data?.pages.flatMap((page) => page.sources) ?? []
  const has = (source: Source): boolean => picked.some((one) => one.ref === source.ref && one.kind === source.kind)
  const toggle = (source: Source): void => setPicked((now) => (has(source) ? now.filter((one) => !(one.ref === source.ref && one.kind === source.kind)) : [...now, source]))

  const send = (): void => {
    deliver.mutate(
      { items: picked.map((one) => ({ kind: one.kind, ref: one.ref })), ...(note.trim() ? { note: note.trim() } : {}) },
      { onSuccess: () => void navigate(`/bounties/${id}`, { replace: true }) },
    )
  }

  return (
    <BountyFrame
      title="交付"
      end={
        <Button
          size="sm"
          className={BAR_PILL}
          disabled={picked.length === 0}
          onClick={() => {
            deliver.reset()
            setConfirm(true)
          }}
        >
          交付{picked.length > 0 ? `（${picked.length}/${MAX_ITEMS}）` : ''}
        </Button>
      }
    >
      {bounty.isPending ? (
        <Waiting />
      ) : bounty.isError ? (
        <Failed error={bounty.error} onRetry={() => void bounty.refetch()} />
      ) : bounty.data.my?.taken !== true ? (
        <p className="text-sm text-muted-foreground">
          你还没接这一单，接了才能交付。<Link className="underline" to={`/bounties/${id}`}>回悬赏</Link>
        </p>
      ) : bounty.data.status !== 'open' || bounty.data.my.delivered || Date.parse(bounty.data.deadlineAt) <= Date.now() ? (
        <p className="text-sm text-muted-foreground">
          这一单现在不能再交付了：已经结束、已经交过或者过了截止时间。<Link className="underline" to={`/bounties/${id}`}>回悬赏</Link>
        </p>
      ) : (
        <>
          <p className="text-sm">{bounty.data.title}</p>
          <p className="text-xs text-muted-foreground">{FILE_RULE}。</p>
          {sources.isPending ? (
            <Waiting />
          ) : sources.isError ? (
            <Failed error={sources.error} onRetry={() => void sources.refetch()} />
          ) : all.length === 0 ? (
            <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">还没有可以交付的文件或网页版本</p>
          ) : (
            GROUPS.map(({ group, label }) => {
              const list = all.filter((one) => one.group === group)
              if (list.length === 0) return null
              return (
                <section key={group} aria-label={label} className="space-y-2">
                  <h3 className="text-sm font-medium">{label}</h3>
                  <ul className="space-y-2">
                    {list.map((source) => (
                      <Choice key={`${source.kind}:${source.ref}`} bountyId={id} source={source} checked={has(source)} locked={picked.length >= MAX_ITEMS} onToggle={() => toggle(source)} />
                    ))}
                  </ul>
                </section>
              )
            })
          )}
          {sources.hasNextPage && (
            <Button variant="outline" className="w-full" disabled={sources.isFetchingNextPage} onClick={() => void sources.fetchNextPage()}>更多</Button>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="delivery-note">交付说明（可空）</Label>
            <Textarea id="delivery-note" maxLength={500} rows={3} value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
          <ConfirmDialog open={confirm} onOpenChange={setConfirm} title="确认交付" confirm="交付" busy={deliver.isPending} error={deliver.error} onConfirm={send}>
            <p>交出 {picked.length} 件，复制成不能再改的快照，发布者和你能看到内容。</p>
          </ConfirmDialog>
        </>
      )}
    </BountyFrame>
  )
}
