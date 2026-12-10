import { isReservedName, RESERVED_NAME_HINT } from '@cellar/shared'
import { Check, RotateCcw } from '@/components/icons'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { toast } from 'sonner'
import { CatHead, LuluImage } from '@/components/cat-head'
import { ErrorState } from '@/components/error-state'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { formatDuration } from '@/lib/format'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

import { useAbandonOrder, useConfirmOrder, useContinueDraft, useOrder, useOrderEvents, useRecheckDraft, useStartDraft, useUpdateSignature } from './data'
import { describeCategory } from '@/lib/errors'
import { petError } from './labels'
import { Cover } from './media'
import type { Draft, JobView, Order } from './types'
import { Dot, Mono, Tag } from './ui'

const CHECKS: Record<string, { text: string; tone: string }> = {
  ok: { text: '审核通过', tone: 'ok' },
  failed: { text: '审核未过', tone: 'danger' },
  upstream: { text: '审核没跑完', tone: 'warn' },
  none: { text: '未审核', tone: 'warn' },
}


/** Seconds become the shortest honest wording; null means still estimating. */
function etaText(seconds: number | null): string {
  if (seconds === null) return '预计时间计算中'
  if (seconds < 10) return '不到 10 秒'
  if (seconds < 60) return `约 ${seconds} 秒`
  if (seconds < 3600) return `约 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
  return `约 ${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`
}

function deadlineText(iso: string): string {
  const left = Date.parse(iso) - Date.now()
  if (left <= 0) return '已到期'
  const hours = Math.floor(left / 3_600_000)
  if (hours >= 24) return `剩 ${Math.floor(hours / 24)} 天 ${hours % 24} 小时自动放弃`
  return `剩 ${hours} 小时自动放弃`
}

function draftCheck(draft: Draft): { text: string; tone: string } {
  if (draft.check === null) return CHECKS.none!
  if (draft.check.upstream !== undefined) return CHECKS.upstream!
  if (draft.check.vision === false) return CHECKS.none!
  return draft.check.ok ? CHECKS.ok! : CHECKS.failed!
}

function DraftCard({ orderId, draft, index, picked, onPick, disabled, onRestart, restartPending, cost }: { orderId: string; draft: Draft; index: number; picked: boolean; onPick: () => void; disabled: boolean; onRestart: () => void; restartPending: boolean; cost: string }) {
  const check = draftCheck(draft)
  const recheck = useRecheckDraft()
  const resume = useContinueDraft()
  const [error, setError] = useState('')
  const rejected = check.tone === 'danger'
  const blocked = disabled || draft.similarTo.length > 0 || draft.check?.release === 'portrait'
  const reports = draft.check?.reports ?? []
  const blocking = reports.filter((one) => one.level === 'block')
  const warnings = reports.filter((one) => one.level === 'warn')
  const imageFiles = draft.files.filter((file) => file.kind === 'image')
  const marks = [...blocking, ...warnings].filter((one) => one.cell !== undefined || one.angle !== undefined)
  return (
    <article className={cn('overflow-hidden rounded-lg border bg-card', picked && 'border-primary ring-2 ring-primary/15', rejected && 'border-destructive/40')}>
      <div className="relative">
        {draft.files.length > 0 ? (
          <Cover clip={draft.files[0]} alt={`草稿 ${index + 1}`} className="rounded-none border-0" />
        ) : (
          <div className="relative aspect-square bg-muted/50">
            <CatHead className="absolute inset-0 size-full" />
            <p className="absolute inset-x-0 bottom-0 bg-muted/80 px-2 py-1.5 text-xs text-muted-foreground backdrop-blur-[1px]">这版没画出来</p>
          </div>
        )}
        {rejected && draft.files.length > 0 && (
          <div className="pointer-events-none absolute inset-0 bg-background/55" />
        )}
        <Tag tone={check.tone} className="absolute top-1.5 right-1.5 bg-background/90">{check.text}</Tag>
      </div>
      <label className={cn('flex items-center gap-2 p-2 text-sm', blocked ? 'text-muted-foreground' : 'cursor-pointer')}>
        <input type="radio" checked={picked} disabled={blocked} onChange={onPick} aria-label={`选草稿 ${index + 1}`} />
        第 {index + 1} 版
        {rejected && <span className="shrink-0 text-xs whitespace-nowrap text-destructive">审核没过</span>}
        <Mono className="ml-auto shrink-0 text-[11px] whitespace-nowrap text-muted-foreground">{new Date(draft.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</Mono>
      </label>
      {marks.length > 0 && imageFiles.length > 0 && (
        <div className="flex gap-1.5 overflow-x-auto border-t px-2 py-1.5">
          {marks.slice(0, 3).map((mark, at) => {
            const file = imageFiles[Math.min(at, imageFiles.length - 1)]!
            return (
              <a key={`${mark.code}-${at}`} href={file.poster} target="_blank" rel="noreferrer" className="relative w-[120px] shrink-0" title="看大图">
                <img src={file.poster} alt={mark.text} className="aspect-square w-full rounded border object-cover" loading="lazy" />
                <figcaption className="absolute inset-x-0 bottom-0 truncate rounded-b bg-background/90 px-1 text-[10px]">{mark.cell !== undefined ? `第 ${mark.cell} 格` : mark.angle}</figcaption>
              </a>
            )
          })}
        </div>
      )}
      {rejected && (
        <div className="border-t px-2 py-1.5 text-[11px]">
          {blocking.slice(0, 2).map((one) => <p key={one.code + one.raw} className="text-destructive">{one.text}</p>)}
          {reports.length > 2 && (
            <details className="mt-1 text-muted-foreground">
              <summary className="cursor-pointer">全部 {reports.length} 条原因</summary>
              <ul className="mt-1 space-y-0.5">{reports.slice(2).map((one) => <li key={one.code + one.raw}>{one.text}</li>)}</ul>
            </details>
          )}
          {reports.length === 0 && <p className="text-destructive">{draft.check?.issues.join('；') || '画面没过关'}</p>}
          {draft.check?.release === 'portrait' && disabled === false && (
            <>
              <p className="mt-1 text-muted-foreground">定妆图重画用完还是被拦。看着还行就照这版继续出片，不行就重来一版。</p>
              <div className="mt-1 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={resume.isPending}
                  onClick={() => {
                    setError('')
                    resume.mutate({ id: orderId, draftId: draft.id }, { onError: (failure) => setError(petError(failure).hint) })
                  }}
                >{resume.isPending && <Spinner />} 照这版继续</Button>
                <Button size="sm" variant="outline" disabled={restartPending} onClick={onRestart}>
                  {restartPending ? <Spinner /> : <RotateCcw />} 重来{cost}
                </Button>
              </div>
            </>
          )}
          {(() => {
            const paired = reports.filter((one) => one.code !== 'other')
            const loose = reports.filter((one) => one.code === 'other')
            return (
              <details className="mt-1 text-muted-foreground">
                <summary className="cursor-pointer">原文</summary>
                <ul className="mt-1 space-y-1">
                  {paired.map((one) => (
                    <li key={one.raw}>
                      <span>{one.text}</span>
                      <span className="block font-mono text-[10px]">{one.raw}</span>
                    </li>
                  ))}
                  {loose.length > 0 && (
                    <li>
                      <span>对不上的：</span>
                      <span className="block font-mono text-[10px]">{loose.map((one) => one.raw).join('；')}</span>
                    </li>
                  )}
                </ul>
              </details>
            )
          })()}
        </div>
      )}
      {!rejected && warnings.length > 0 && (
        <div className="border-t px-2 py-1.5 text-[11px]">
          <p className="text-muted-foreground">{warnings.length} 处小问题，不影响使用：</p>
          <ul className="mt-0.5 space-y-0.5 text-muted-foreground">{warnings.map((one) => <li key={one.code + one.raw}>{one.text}</li>)}</ul>
        </div>
      )}
      {(draft.check?.votes?.length ?? 0) > 0 && (
        <details className="border-t px-2 py-1.5 text-[11px] text-muted-foreground">
          <summary className="cursor-pointer">投票</summary>
          <ul className="mt-1 space-y-0.5">
            {(draft.check?.votes ?? []).flatMap((entry) => entry.votes.map((vote, at) => (
              <li key={`${entry.segment}-${at}`}>第 {entry.segment} 段 · 第 {at + 1} 票：{vote.ok ? '过' : vote.issues.join('；')}</li>
            )))}
          </ul>
        </details>
      )}
      {draft.similarTo.length > 0 && (
        <div className="border-t px-2 py-1.5 text-[11px]">
          <p className="text-muted-foreground">
            和已有的{draft.similar.map((one) => `「${one.name}」`).join('') || '（已下架）'}太像了，这一版不能确认；改一改描述里的颜色或配饰，再生成一版。
          </p>
          <div className="mt-1 flex gap-1">
            {draft.similar.map((one) => (
              <Link key={one.id} to={`/pets/shop/${one.id}`} className="block w-12 overflow-hidden rounded border">
                <LuluImage src={one.portrait} fallback={one.portraitFallback} transparent={one.transparentPortrait} alt={one.name} className="aspect-square w-full" />
                <span className="block truncate px-0.5 text-[10px]">{one.name}</span>
              </Link>
            ))}
          </div>
        </div>
      )}
      {check.tone === 'warn' && draft.check?.upstream !== undefined && (
        <div className="border-t px-2 py-1.5 text-[11px]">
          <p className="text-warn">审核服务出了点问题，草稿本身可用：可以重试审核，或直接选这版确认。</p>
          <div className="mt-1 flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={recheck.isPending}
              onClick={() => {
                setError('')
                recheck.mutate({ id: orderId, draftId: draft.id }, { onError: (failure) => setError(petError(failure).hint) })
              }}
            >
              {recheck.isPending && <Spinner />} 重试审核
            </Button>
            {recheck.isSuccess && <span className="text-muted-foreground">审核跑完了</span>}
          </div>
          <details className="mt-1 text-muted-foreground">
            <summary className="cursor-pointer">原因</summary>
            <p className="mt-0.5 break-words">{draft.check.upstream}</p>
          </details>
          {error && <p className="mt-1 text-destructive">{error}</p>}
        </div>
      )}
    </article>
  )
}

function JobRow({ job }: { job: JobView }) {
  const stateText: Record<string, string> = { queued: '排队中', dispatched: '已派发', running: '生成中', done: '已完成', failed: '已失败', cancelled: '已取消' }
  return (
    <div className="rounded-md border bg-card px-3 py-2 text-sm">
      <div className="flex items-center gap-2">
        {job.state === 'running' && <Dot tone="seal" />}
        {job.state === 'done' && <Check className="size-3.5 text-ok" />}
        <span className="min-w-0 flex-1 truncate">{job.action}</span>

        <Tag tone={job.state === 'failed' ? 'danger' : job.state === 'running' ? 'seal' : 'muted'}>{stateText[job.state] ?? job.state}</Tag>
      </div>
      {job.state !== 'cancelled' && (
        <>
          <div className="mt-1.5 h-1 rounded bg-muted">
            <div className={cn('h-1 rounded', job.state === 'failed' ? 'bg-destructive' : 'bg-seal')} style={{ width: `${job.state === 'queued' ? 0 : job.progress}%` }} />
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {job.state === 'failed'
              ? (job.error ?? '生成失败')
              : job.state === 'done'
                ? '这段好了'
                : job.state === 'queued'
                  ? job.redrawTries > 0
                    ? `重画第 ${job.redrawTries} 次${job.ahead > 0 ? `，前面还有 ${job.ahead} 个` : ''}`
                    : `排队中${job.ahead > 0 ? `，前面还有 ${job.ahead} 个` : ''}${job.etaSeconds !== null ? ` · ${etaText(job.etaSeconds)}` : ''}`
                  : `${job.progress}% · ${etaText(job.etaSeconds)}`}
          </p>
          {job.redrawTries > 0 && job.state !== 'failed' && job.error && (
            <p className="mt-0.5 text-[11px] text-muted-foreground">上次：{job.error}</p>
          )}
        </>
      )}
    </div>
  )
}

function SignatureEditor({ order, open, onOpenChange }: { order: Order; open: boolean; onOpenChange: (open: boolean) => void }) {
  const signature = order.request.signature!
  const update = useUpdateSignature()
  const [name, setName] = useState(signature.name)
  const [seconds, setSeconds] = useState(signature.durationSec)
  const [motion, setMotion] = useState(signature.motion)
  const [error, setError] = useState('')
  useEffect(() => {
    setName(signature.name)
    setSeconds(signature.durationSec)
    setMotion(signature.motion)
    setError('')
  }, [open, signature.name, signature.durationSec, signature.motion])
  const save = (): void => {
    setError('')
    update.mutate(
      { id: order.id, signature: { name, durationSec: seconds, motion } },
      { onSuccess: () => onOpenChange(false), onError: (failure) => setError(petError(failure).hint) },
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>改专属动作</DialogTitle>
          <DialogDescription>这是这个角色独有的动作，身体按定妆图来。英文描述会直接用于生成动作。</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">名字</span>
            <Input value={name} maxLength={20} onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">秒数</span>
            <select className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-muted" value={seconds} onChange={(event) => setSeconds(Number(event.target.value))}>
              {[3, 4, 5, 6, 7, 8].map((value) => <option key={value} value={value}>{value} 秒</option>)}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">英文动作</span>
            <Textarea rows={4} maxLength={300} value={motion} onChange={(event) => setMotion(event.target.value)} />
          </label>
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button disabled={update.isPending || name.trim() === '' || motion.trim() === ''} onClick={save}>保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// The order stream is the truth while connected; polling only covers a down stream.
export function useOrderPoll(order: { refetch: () => unknown }, live: 'live' | 'down', terminal: boolean): void {
  useEffect(() => {
    if (terminal || live === 'live') return
    const timer = window.setInterval(() => void order.refetch(), 3_000)
    return () => window.clearInterval(timer)
  }, [terminal, live, order.refetch])
}

export function OrderPage() {
  const { orderId } = useParams()
  const order = useOrder(orderId)
  const terminal = order.data?.status === 'minted' || order.data?.status === 'abandoned'
  const live = useOrderEvents(orderId, !terminal)
  const start = useStartDraft()
  const confirm = useConfirmOrder()
  const abandon = useAbandonOrder()
  const [signatureOpen, setSignatureOpen] = useState(false)
  const [picked, setPicked] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [restoreConfirm, setRestoreConfirm] = useState(false)
  const [confirmName, setConfirmName] = useState('')
  const [abandonOpen, setAbandonOpen] = useState(false)
  const [extraOpen, setExtraOpen] = useState(false)
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now())
  const readOnly = order.data?.viewer === 'admin'
  useOrderPoll(order, live, terminal)
  useEffect(() => {
    if (order.data?.status !== 'drafting') return
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [order.data?.status])

  if (order.isPending) {
    return (
      <div className="mx-auto max-w-3xl space-y-3 px-4 py-4">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-24" />
        <Skeleton className="aspect-square max-w-sm" />
      </div>
    )
  }
  if (order.isError || !order.data) {
    return (
      <div className="px-4 py-10">
        <ErrorState error={order.error} copy={order.isError ? undefined : { code: 'not_found', title: '找不到这笔设计单', hint: '它可能被删掉了，或者不是你的。', detail: undefined }} onRetry={() => void order.refetch()} />
        <div className="mt-4 text-center"><Button variant="outline" asChild><Link to="/pets/mint">返回设计</Link></Button></div>
      </div>
    )
  }

  const row = order.data
  const drafts = row.drafts
  const pickedDraft = drafts.find((draft) => draft.id === picked) ?? null
  const current = drafts[drafts.length - 1]
  const drafting = row.status === 'drafting'
  const checking = drafting && row.generation?.state === 'assembling'
  const failed = row.status === 'review' && row.generation?.state === 'failed'
  const freeLeft = Math.max(0, 3 - row.attempts)
  const nextCostsPoint = row.attempts >= 3
  const closed = row.status === 'minted' || row.status === 'abandoned'
  // Any finished version can be confirmed; only a waiting portrait still needs a video.
  const waitingRelease = drafts.some((draft) => draft.check?.release === 'portrait')
  const available = drafts.filter((draft) => draft.check?.release !== 'portrait' && draft.similarTo.length === 0)
  const latestFailed = [...drafts].reverse().find((draft) => draft.check !== null && !draft.check.ok)
  const elapsed = row.generation ? Math.max(0, Math.round((now - Date.parse(row.generation.startedAt)) / 1000)) : 0
  const redrawTries = Math.max(0, ...row.jobs.map((job) => job.redrawTries ?? 0))
  const cancelled = row.generation?.error?.includes('过期') === true || (row.status === 'abandoned' && Date.parse(row.deadlineAt) < Date.now())

  const startDraft = (): void => {
    setError('')
    start.mutate(row.id, {
      onError: (failure) => setError(petError(failure).hint),
    })
  }

  const runConfirm = (): void => {
    const name = confirmName.trim()
    if (!pickedDraft || name === '') return
    setError('')
    confirm.mutate(
      { id: row.id, draftId: pickedDraft.id, name },
      {
        onSuccess: (body) => {
          setConfirmOpen(false)
          toast.success(`已设计 ${body.item.id}`)
        },
        onError: (failure) => {
          setConfirmOpen(false)
          setError(petError(failure).hint)
        },
      },
    )
  }

  const runAbandon = (): void => {
    setError('')
    abandon.mutate(row.id, {
      onSuccess: () => {
        setAbandonOpen(false)
        toast.success('已放弃，先扣的点数已原路退回')
      },
      onError: (failure) => setError(petError(failure).hint),
    })
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-3">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          {readOnly && <Tag>只读</Tag>}
          {drafting && !readOnly && (live === 'live' ? <><Dot tone="ok" /> 实时更新中</> : <><Dot tone="warn" /> 实时连接已断开，正改用定时刷新</>)}
        </span>
        {!closed && !readOnly && (
          <Button size="sm" variant="outline" className="text-destructive" onClick={() => setAbandonOpen(true)} disabled={abandon.isPending}>放弃</Button>
        )}
      </div>

      <p className="mb-3 text-base">
        {row.status === 'minted'
          ? '做好了。'
          : row.status === 'abandoned'
            ? '这笔不做了。'
            : drafting
              ? redrawTries > 0 && !checking
                ? `这一版画得不好，正在重画（第 ${redrawTries} 次）…`
                : checking
                  ? '在检查画面…'
                  : `在画第 ${row.attempts} 版，等一等。`
              : waitingRelease
                ? '定妆图没过审，看一眼：照这版继续，或者重来一版。'
                : available.length > 0
                ? '选一版喜欢的，确认设计。'
                : drafts.length > 0
                  ? '这几版都不能用，再生成一版。'
                  : failed
                    ? '这一版没过，再试一次。'
                    : '确认一下就开工。'}
      </p>
      {!closed && (
        <p className="mb-3 text-xs text-muted-foreground">
          这一单先扣 {row.heldCredits} 点数。
        </p>
      )}
      {row.status === 'minted' && row.definitionId && (
        <section className="mb-4 rounded-lg border border-ok/40 bg-ok/5 p-4 text-sm">
          <p className="font-medium">已设计 <Mono>{row.definitionId}</Mono></p>
          <div className="mt-3 flex gap-2">
            <Button size="sm" asChild><Link to={`/pets/shop/${row.definitionId}`}>去作品页上架</Link></Button>
            <Button size="sm" variant="outline" asChild><Link to="/pets">返回我的噜噜</Link></Button>
          </div>
        </section>
      )}

      {row.status === 'abandoned' && (
        <section className="mb-4 rounded-lg border bg-card p-4 text-sm">
          <p className="font-medium">{cancelled && row.attempts === 0 ? '超过 7 天没确认，订单已自动放弃' : '这笔单已放弃'}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {row.heldCredits} 点数已退回
            {row.attempts > 3 ? '；第 4 次起加购草稿的点数不退' : ''}
          </p>
        </section>
      )}

      {!row.summary && row.photoUrl && (
        <a href={row.photoUrl} target="_blank" rel="noreferrer" title="看大图" className="mb-3 inline-block">
          <img src={row.photoUrl} alt="照片" className="size-16 rounded-md border object-cover" />
        </a>
      )}
      {row.summary && (
        <section className="mb-3 flex gap-3 rounded-lg border bg-card p-3 text-sm">
          {row.photoUrl && (
            <a href={row.photoUrl} target="_blank" rel="noreferrer" title="看大图" className="shrink-0">
              <img src={row.photoUrl} alt="照片" className="size-16 rounded-md border object-cover" />
            </a>
          )}
          <div className="min-w-0 flex-1">
            <p>「{row.summary}」</p>
            <details className="mt-1 text-xs text-muted-foreground">
              <summary className="cursor-pointer">详情</summary>
              <p className="mt-1">编号 {row.id.slice(0, 8)} · {deadlineText(row.deadlineAt)}</p>
              {(row.request.actions ?? []).length > 0 && (
                <p className="mt-1">
                  动作：{(row.request.actions ?? []).map((action) => `${action.name} ${action.durationSec} 秒`).join(' · ')} ·{' '}
                  先扣 {row.heldCredits} 点数
                </p>
              )}
            </details>
            {row.kind === 'character' && row.request.signature && (
              <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                专属动作：{row.request.signature.name}（{row.request.signature.durationSec} 秒）
                {!readOnly && row.status === 'review' && (
                  <Button size="sm" variant="ghost" className="h-6 px-1 text-xs" onClick={() => setSignatureOpen(true)}>改</Button>
                )}
              </p>
            )}
          </div>
        </section>
      )}

      {error && <p className="mb-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">{error}</p>}

      {failed && (() => {
        const copy = describeCategory(row.generation?.category ?? undefined, row.generation?.error ?? undefined)
        const reports = latestFailed?.check?.reports ?? []
        return (
          <section className="mb-3 rounded-lg border border-destructive/25 bg-destructive/5 p-3">
            <p className="text-sm font-medium text-destructive">{copy.title}</p>
            <div className="mt-1 space-y-0.5 text-sm">
              {(reports.length > 0 ? reports : [{ code: 'other', level: 'block', text: row.generation?.error ?? copy.hint, raw: row.generation?.error ?? '' }])
                .filter((one) => one.level === 'block')
                .slice(0, 2)
                .map((one) => <p key={one.code + one.raw} className="text-foreground">{one.text}</p>)}
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              这一版算在已用草稿次数里（已用 {Math.min(row.attempts, 999)}/3）。
            </p>
            {(reports.length > 2 || (reports[0]?.raw ?? '') !== (reports[0]?.text ?? '')) && (
              <details className="mt-1 text-xs text-muted-foreground">
                <summary className="cursor-pointer">详情</summary>
                <ul className="mt-1 space-y-0.5 font-mono text-[10px]">{reports.slice(2).map((one) => <li key={one.raw}>{one.raw}</li>)}</ul>
                {reports.length <= 2 && <p className="font-mono text-[10px]">{reports.map((one) => one.raw).join('；')}</p>}
              </details>
            )}
            {!readOnly && (
              <Button size="sm" className="mt-2" disabled={start.isPending} onClick={() => (nextCostsPoint ? setExtraOpen(true) : startDraft())}>
                {start.isPending ? <Spinner /> : <RotateCcw />} 再生成一版{nextCostsPoint ? '（下一次扣 1 点数）' : `（还能免费重出 ${freeLeft} 次）`}
              </Button>
            )}
          </section>
        )
      })()}

      {drafting && (
        <section className="mb-3 space-y-2 rounded-lg border border-seal/40 bg-seal/5 p-3">
          <div className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
            <span className="flex items-center gap-2"><Dot tone="seal" /> 第 {row.attempts} 版 · 已等 {formatDuration(elapsed * 1000)}</span>
            {row.estimateSeconds !== null && <span className="text-xs font-normal text-muted-foreground">通常约 {formatDuration(row.estimateSeconds * 1000)}</span>}
          </div>
          {row.jobs.length === 0 && <p className="text-xs text-muted-foreground">正在排队生成。</p>}
          {row.jobs.map((job, index) => <JobRow key={`${job.action}-${index}`} job={job} />)}
        </section>
      )}

      {drafts.length > 0 && (
        <section className="mb-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-medium">草稿（{drafts.length}）</h2>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {drafts.map((draft, index) => (
              <DraftCard
                key={draft.id}
                orderId={row.id}
                draft={draft}
                index={index}
                picked={picked === draft.id}
                onPick={() => setPicked(draft.id)}
                disabled={row.status !== 'review'}
                restartPending={start.isPending}
                cost={nextCostsPoint ? '（扣 1 点数）' : ''}
                onRestart={() => (nextCostsPoint ? setExtraOpen(true) : startDraft())}
              />
            ))}
          </div>
          {(row.releases?.length ?? 0) > 0 && (
        <p className="mt-2 text-[11px] text-muted-foreground">
          放行记录：{row.releases!.map((release) => `${release.stage === 'portrait' ? '定妆图' : '视频'}${release.ordinal === null ? '' : `第 ${release.ordinal} 版`}`).join('、')}
        </p>
      )}
      {current?.check?.vision === false && (
            <p className="mt-2 text-xs text-warn">这次没有自动审核画面，草稿标了「未审核」，请自己看清楚再决定。</p>
          )}
        </section>
      )}

      {row.status === 'review' && !drafting && drafts.length === 0 && !failed && (
        <Button className="w-full sm:w-auto" disabled={start.isPending} onClick={startDraft}>
          {start.isPending && <Spinner />} 确认，开始排队
        </Button>
      )}

      {row.status === 'review' && !drafting && drafts.length > 0 && !readOnly && (
        <div className="flex flex-wrap items-center gap-2">
          {available.length > 0 && (
            <Button className="w-full sm:w-auto" disabled={!pickedDraft || confirm.isPending} onClick={() => { setConfirmName(row.request.name ?? ''); setConfirmOpen(true) }}>
              {confirm.isPending && <Spinner />} 用选中的草稿确认设计
            </Button>
          )}
          {!waitingRelease && (
            <Button className="w-full sm:w-auto" variant={available.length > 0 ? 'outline' : 'default'} disabled={start.isPending} onClick={() => (nextCostsPoint ? setExtraOpen(true) : startDraft())}>
              {start.isPending ? <Spinner /> : <RotateCcw />} 再生成一版{nextCostsPoint ? '（下一次扣 1 点数）' : `（还能免费重出 ${freeLeft} 次）`}
            </Button>
          )}
          {pickedDraft?.check?.warnings?.length ? (
            <span className="text-xs text-muted-foreground">{pickedDraft.check.warnings.length} 处小问题，确认后照这版做</span>
          ) : null}
        </div>
      )}


      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认用这版草稿正式设计？</AlertDialogTitle>
            <AlertDialogDescription>
              确认后会分配永久编号并结掉先扣的点数，你会得到 1 份自用，最多还能卖 9 份；其余草稿会被删掉，正式成品不含水印。此操作不能撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input value={confirmName} maxLength={20} placeholder="名字" aria-label="名字" aria-invalid={isReservedName(confirmName.trim())} onChange={(event) => setConfirmName(event.target.value)} />
          {isReservedName(confirmName.trim()) && <p className="text-xs text-destructive">{RESERVED_NAME_HINT}</p>}
          {row.kind === 'character' && row.request.signature && row.status === 'review' && !readOnly && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              专属动作：{row.request.signature.name}（{row.request.signature.durationSec} 秒）
              <Button size="sm" variant="ghost" className="h-6 px-1 text-xs" onClick={() => { setConfirmOpen(false); setRestoreConfirm(true); setSignatureOpen(true) }}>改</Button>
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={runConfirm} disabled={confirm.isPending || confirmName.trim() === '' || isReservedName(confirmName.trim())}>确认设计</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {row.kind === 'character' && row.request.signature && row.status === 'review' && !readOnly && (
        <SignatureEditor order={row} open={signatureOpen} onOpenChange={(open) => {
          setSignatureOpen(open)
          if (!open && restoreConfirm) {
            setRestoreConfirm(false)
            setConfirmOpen(true)
          }
        }} />
      )}

      <AlertDialog open={abandonOpen} onOpenChange={setAbandonOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>放弃这笔设计单？</AlertDialogTitle>
            <AlertDialogDescription>先扣的点数会原路退回；第 4 次起加购草稿的点数不退。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>再想想</AlertDialogCancel>
            <AlertDialogAction onClick={runAbandon} disabled={abandon.isPending}>放弃此单</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={extraOpen} onOpenChange={setExtraOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>另扣 1 点数再生成一版？</AlertDialogTitle>
            <AlertDialogDescription>前 3 次免费草稿已经用完。这一版会扣 1 点数（先扣不可交易点数），放弃订单也不退。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setExtraOpen(false); startDraft() }}>扣 1 点数生成</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
