import { Camera, ChevronRight, X } from '@/components/icons'
import { useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { isReservedName, RESERVED_NAME_HINT } from '@cellar/shared'

import { ErrorState } from '@/components/error-state'
import { ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useMe } from '@/features/auth/session'
import { formatTime } from '@/lib/format'

import { IMAGE_CREDIT } from './credit'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { Cover } from './media'

import { uploadStaging } from '@/features/tasks/queries'
import { useCredits, useOpenOrder, useOrders, usePets } from './data'
import { ORDER_STATE, petError } from './labels'
import type { Kind } from './types'
import { Mono, SectionTitle, Tag } from './ui'

const DAILY_LIMIT = 10

export function MintPage() {
  const me = useMe()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const pets = usePets()
  const credits = useCredits()
  const orders = useOrders()
  const open = useOpenOrder()
  const [kind, setKind] = useState<Kind>('transform')
  const [basePetId, setBasePetId] = useState(params.get('basePetId') ?? '')
  const [request, setRequest] = useState('')
  const [photo, setPhoto] = useState<string | undefined>()
  const [preview, setPreview] = useState('')
  const [uploading, setUploading] = useState(false)
  const photoInput = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [errorDetail, setErrorDetail] = useState('')
  const [similar, setSimilar] = useState<{ id: string; name: string; portrait: string | null; portraitSmall?: string }[]>([])
  const [similarTips, setSimilarTips] = useState<string[]>([])
  const active = (pets.data ?? []).filter((pet) => pet.status === 'active')
  const petId = basePetId || active[0]?.id || ''
  const placedToday = (orders.data ?? []).filter((order) => new Date(order.createdAt).toDateString() === new Date().toDateString()).length

  const pickPhoto = async (file: File | undefined): Promise<void> => {
    if (!file) return
    setError('')
    setErrorDetail('')
    const next = URL.createObjectURL(file)
    if (preview !== '') URL.revokeObjectURL(preview)
    setPreview(next)
    setPhoto(undefined)
    setUploading(true)
    try {
      setPhoto((await uploadStaging([file]))[0])
    } catch (failure) {
      const copy = petError(failure)
      setError(`${copy.title}：${copy.hint}`)
      setErrorDetail(copy.detail ?? '')
      URL.revokeObjectURL(next)
      setPreview('')
    } finally {
      setUploading(false)
    }
  }

  const clearPhoto = (): void => {
    if (preview !== '') URL.revokeObjectURL(preview)
    setPreview('')
    setPhoto(undefined)
  }
  const hold = kind === 'character' ? 20 : 10


  const submit = (): void => {
    setError('')
    setErrorDetail('')
    setSimilar([])
    setSimilarTips([])
    const text = request.trim()
    const name = text.slice(0, 24)
    if (isReservedName(name)) {
      setError(RESERVED_NAME_HINT)
      return
    }
    open.mutate(
      {
        kind,
        request: { name, description: text },
        ...(kind === 'character' && photo !== undefined ? { photo } : {}),
        ...(kind === 'transform' ? { basePetId: petId } : {}),
      },
      {
        onSuccess: (body) => {
          toast.success('已交给设计师')
          setRequest('')
          void navigate(`/pets/mint/${body.order.id}`)
        },
        onError: (failure) => {
          const copy = petError(failure)
          const hit = failure instanceof ApiError && failure.code === 'similar_exists'
          setError(`${copy.title}：${copy.hint}`)
          setErrorDetail(copy.detail ?? '')
          setSimilar(hit ? ((failure.extra.similar ?? []) as { id: string; name: string; portrait: string | null }[]) : [])
          setSimilarTips(hit ? ((failure.extra.tips ?? []) as string[]) : [])
        },
      },
    )
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-3">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">设计什么？</h2>
        {me.data?.role === 'admin' && (
          <Link to="/pets/queue" className="inline-flex items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground">
            查看公开队列 <ChevronRight className="size-3" />
          </Link>
        )}
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3">
        {([
          ['character', '新角色', 'mint-entry-character'],
          ['transform', '变身药水', 'mint-entry-transform'],
        ] as const).map(([value, label, file]) => (
          <button
            key={value}
            type="button"
            onClick={() => { setKind(value); if (value === 'transform') clearPhoto() }}
            className={cn('pet-frame relative overflow-hidden rounded-xl border text-left', kind === value ? 'border-primary ring-2 ring-primary/15' : 'hover:border-foreground/30')}
          >
            <video
              key={file}
              className="aspect-square w-full object-cover"
              src={`/api/mint/ui/${file}.mp4`}
              poster={`/api/mint/ui/${file}-poster.png`}
              muted
              playsInline
              preload="none"
              onMouseEnter={(event) => void event.currentTarget.play().catch(() => undefined)}
              onClick={(event) => void event.currentTarget.play().catch(() => undefined)}
            />
            <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent px-3 pt-8 pb-2 text-sm font-medium text-white">{label}</span>
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-5 md:grid-cols-2 [&>*]:min-w-0">
        <section className="space-y-3">
          {kind === 'character' && (
            <div>
              <input ref={photoInput} type="file" accept="image/*" hidden onChange={(event) => { void pickPhoto(event.target.files?.[0]); event.target.value = '' }} />
              {preview !== '' ? (
                <div className="relative w-24">
                  <img src={preview} alt="照片" className="aspect-square w-24 rounded-lg border object-cover" />
                  {uploading && <span className="absolute inset-0 grid place-items-center rounded-lg bg-background/60"><Spinner /></span>}
                  <button type="button" onClick={clearPhoto} aria-label="去掉照片" className="absolute -top-1.5 -right-1.5 grid size-6 place-items-center rounded-full border bg-background shadow-sm">
                    <X className="size-3.5" />
                  </button>
                </div>
              ) : (
                <Button type="button" variant="outline" className="h-20 w-24 flex-col gap-1 border-dashed text-xs" onClick={() => photoInput.current?.click()} disabled={uploading}>
                  {uploading ? <Spinner /> : <Camera />}
                  加照片
                </Button>
              )}
            </div>
          )}
          {kind === 'transform' && (
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">给哪只噜噜</label>
              {pets.isPending && <Skeleton className="h-20" />}
              {active.length === 0 && pets.isSuccess ? (
                <p className="text-sm text-muted-foreground">
                  需要先有一只猫才能做动作。 <Link className="underline" to="/pets/starter">去挑一只</Link>
                </p>
              ) : (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {active.map((pet) => (
                    <button
                      key={pet.id}
                      type="button"
                      onClick={() => setBasePetId(pet.id)}
                      className={cn('w-20 shrink-0 overflow-hidden rounded-lg border text-left', petId === pet.id ? 'border-primary ring-2 ring-primary/15' : 'hover:border-foreground/30')}
                    >
                      <Cover clip={pet.clips[0]} portrait={pet.portraitSmall ?? pet.portrait} alt={pet.name} className="rounded-none border-0" noToggle />
                      <span className="block truncate px-1 py-0.5 text-[11px]">{pet.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs text-muted-foreground" htmlFor="mint-request">想要什么动作</label>
            <Textarea
              id="mint-request"
              value={request}
              onChange={(event) => setRequest(event.target.value)}
              placeholder="例如：打个哈欠，再眨一下眼"
              rows={3}
              maxLength={600}
              aria-describedby={similar.length > 0 ? 'mint-similar' : undefined}
            />
            {similar.length > 0 && (
              <div id="mint-similar" className="mt-1.5 rounded-md border bg-muted/40 px-2.5 py-2 text-xs">
                <p>和已有的{similar.map((one) => `「${one.name}」`).join('')}太像了，换个说法再试：{similarTips.join('，') || '换个颜色或加个配饰'}。</p>
                <div className="mt-1.5 flex gap-2">{similar.map((one) => (
                  <Link key={one.id} to={`/pets/shop/${one.id}`} className="block w-16 overflow-hidden rounded border bg-card">
                    {(one.portraitSmall ?? one.portrait) && <img src={one.portraitSmall ?? one.portrait ?? ''} alt={one.name} className="aspect-square w-full object-cover" loading="lazy" />}
                    <span className="block truncate px-1 py-0.5 text-[10px]">{one.name}</span>
                  </Link>
                ))}</div>
              </div>
            )}
          </div>


          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-2 text-xs text-destructive">
              <p>{error}</p>
              {errorDetail && (
                <details className="mt-1 text-muted-foreground">
                  <summary className="cursor-pointer">详情</summary>
                  <p className="mt-1 break-words">{errorDetail}</p>
                </details>
              )}
            </div>
          )}
          {similar.length > 0 && (
            <div>
              <div className="flex gap-2">
                {similar.map((one) => (
                  <Link key={one.id} to={`/pets/shop/${one.id}`} className="block w-20 overflow-hidden rounded border">
                    {one.portrait && <img src={one.portrait} alt={one.name} className="aspect-square w-full object-cover" loading="lazy" />}
                    <p className="truncate px-1 py-0.5 text-[11px]">{one.name}</p>
                  </Link>
                ))}
              </div>
            </div>
          )}
          <Button className="w-full" disabled={open.isPending || uploading || request.trim() === '' || (kind === 'transform' && !petId)} onClick={submit}>
            {open.isPending && <Spinner />} 提交给设计师
          </Button>
          <details className="text-center text-xs text-muted-foreground">
            <summary className="cursor-pointer">详情</summary>
            <p className="mt-1">
              今日还剩 <Mono>{Math.max(0, DAILY_LIMIT - placedToday)}</Mono> 单 · 前 3 版免费
            </p>
          </details>
          <p className="text-center text-[11px] text-muted-foreground">{IMAGE_CREDIT}</p>
        </section>

        <section>
          <SectionTitle action={<span className="text-xs text-muted-foreground">{(orders.data ?? []).length} 单</span>}>我的设计单</SectionTitle>
          {orders.isPending && <Skeleton className="h-24" />}
          {orders.isError && <ErrorState error={orders.error} onRetry={() => void orders.refetch()} compact />}
          {orders.isSuccess && orders.data.length === 0 && <p className="rounded-xl border border-dashed py-8 text-center text-sm text-muted-foreground">还没有设计记录</p>}
          <div className="space-y-2">
            {orders.data?.map((order) => {
              const state = ORDER_STATE[order.status] ?? { text: order.status, tone: 'muted' }
              return (
                <Link key={order.id} to={`/pets/mint/${order.id}`} className="block rounded-lg border bg-card p-3 text-sm hover:border-foreground/40">
                  <div className="flex items-center gap-1.5">
                    <Tag tone={state.tone}>{state.text}</Tag>
                    <Tag>{order.kind === 'transform' ? '变身' : '角色'}</Tag>
                    <Mono className="ml-auto text-[11px] text-muted-foreground">{formatTime(order.createdAt)}</Mono>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {order.heldCredits} 点已预扣 · {order.attempts} 次草稿
                    {order.definitionId ? ` · ${order.definitionId}` : ''}
                  </p>
                </Link>
              )
            })}
          </div>
        </section>
      </div>
    </div>
  )
}
