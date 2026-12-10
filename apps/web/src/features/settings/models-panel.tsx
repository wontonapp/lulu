import { useEffect, useState } from 'react'
import { ArrowLeft, Check, KeyRound, Plus, RotateCw, Search, Trash } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'

import {
  type PresetView,
  type ProviderView,
  useAddProvider,
  useChooseModel,
  useModels,
  usePresets,
  useRemoveProvider,
  useSetModelLimits,
  useTestProvider,
} from './models-data'

function errorToast(failure: unknown): void {
  const copy = describeError(failure)
  toast.error(copy.title, { description: copy.hint })
}

export function Models() {
  const models = useModels()
  const add = useAddProvider()
  const test = useTestProvider()
  const limits = useSetModelLimits()
  const remove = useRemoveProvider()
  const choose = useChooseModel()
  const [adding, setAdding] = useState(false)
  const serviceOff = models.data?.enabled === false
  const presets = usePresets(adding && !serviceOff)
  const [stage, setStage] = useState<'list' | 'key' | 'custom'>('list')
  const [preset, setPreset] = useState<PresetView | null>(null)
  const [zone, setZone] = useState('')
  const [filter, setFilter] = useState('')
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [key, setKey] = useState('')
  const [picking, setPicking] = useState<{ provider: ProviderView; models: { id: string; contextWindow?: number }[] } | null>(null)
  const [pickedModel, setPickedModel] = useState('')
  const [pickedWindow, setPickedWindow] = useState('32768')
  const [pickedOutput, setPickedOutput] = useState('4096')
  const [customModel, setCustomModel] = useState('')
  const [checks, setChecks] = useState<Record<string, { state: 'testing' | 'ok' | 'bad'; text?: string }>>({})

  const choice = models.data?.choice ?? null

  const openPicker = async (provider: ProviderView) => {
    try {
      const result = await test.mutateAsync(provider.id)
      setPicking({ provider, models: result.models })
      const initial = choice?.providerId === provider.id ? choice.model : (result.models[0]?.id ?? '')
      setPickedModel(initial)
      const info = result.models.find((row) => row.id === initial)
      setPickedWindow(String(info?.contextWindow ?? 32768))
      setPickedOutput('4096')
      setCustomModel('')
    } catch (failure) {
      errorToast(failure)
    }
  }

  const check = async (provider: ProviderView) => {
    setChecks((rows) => ({ ...rows, [provider.id]: { state: 'testing' } }))
    try {
      const result = await test.mutateAsync(provider.id)
      setChecks((rows) => ({ ...rows, [provider.id]: { state: 'ok', text: `${result.models.length} 个模型` } }))
    } catch (failure) {
      const copy = describeError(failure)
      setChecks((rows) => ({ ...rows, [provider.id]: { state: 'bad', text: copy.title } }))
    }
  }

  useEffect(() => {
    for (const provider of models.data?.providers ?? []) {
      if (!checks[provider.id]) void check(provider)
    }
  }, [models.data?.providers])

  const resetAdd = () => {
    setStage('list')
    setPreset(null)
    setZone('')
    setFilter('')
    setName('')
    setBaseUrl('')
    setKey('')
  }

  const choosePreset = (row: PresetView) => {
    setPreset(row)
    setZone(row.defaultZone)
    setKey('')
    setStage('key')
  }

  const submitAdd = async () => {
    try {
      const result = preset
        ? await add.mutateAsync({ preset: preset.id, zone, key: key.trim() })
        : await add.mutateAsync({ name: name.trim(), baseUrl: baseUrl.trim(), key: key.trim() })
      setAdding(false)
      resetAdd()
      setPicking({ provider: result.provider, models: result.models })
      setPickedModel(result.models[0]?.id ?? '')
      setPickedWindow(String(result.models[0]?.contextWindow ?? 32768))
      setPickedOutput('4096')
      toast.success('已连接，选一个模型')
    } catch (failure) {
      errorToast(failure)
    }
  }

  const selectedName = (() => {
    if (!choice) return '平台模型'
    const provider = models.data?.providers.find((row) => row.id === choice.providerId)
    return `${provider?.name ?? '已删的服务商'} · ${choice.model}`
  })()

  const shown = (presets.data?.presets ?? []).filter((row) => {
    const needle = filter.trim().toLowerCase()
    return needle === '' || row.name.toLowerCase().includes(needle) || row.id.includes(needle)
  })

  return (
    <div className="space-y-5">
      <div className="rounded-lg border p-3">
        <p className="text-sm font-medium">噜噜现在用</p>
        <p className="mt-0.5 text-sm text-muted-foreground">{selectedName}</p>
        {choice && (
          <Button size="sm" variant="outline" className="mt-2" onClick={() => choose.mutate(null, { onError: errorToast, onSuccess: () => toast.success('已回平台模型') })}>
            换回平台模型
          </Button>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-medium text-muted-foreground">我的服务商</p>
          {models.data?.enabled === true && (
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { resetAdd(); setAdding(true) }}>
              <Plus /> 添加
            </Button>
          )}
        </div>
        {serviceOff && <p className="text-xs text-muted-foreground">这个站点没开自备服务商，噜噜用平台模型。</p>}
        {!serviceOff && (models.data?.providers ?? []).length === 0 && !models.isPending && (
          <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">还没有。</p>
        )}
        {(models.data?.providers ?? []).map((provider) => {
          const result = checks[provider.id]
          return (
            <div key={provider.id} className="flex min-w-0 items-start gap-2 rounded-lg border p-3">
              <KeyRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <p className="truncate text-sm font-medium">{provider.name}</p>
                  <button
                    type="button"
                    className={`flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${result?.state === 'ok' ? 'text-ok' : result?.state === 'bad' ? 'text-destructive' : 'text-muted-foreground'}`}
                    title={result?.text}
                    onClick={() => void check(provider)}
                  >
                    {result?.state === 'testing' ? <Spinner /> : result?.state === 'ok' ? <Check className="size-3" /> : <RotateCw className="size-3" />}
                    {result?.state === 'testing' ? '测着' : result?.state === 'ok' ? '可以' : result?.state === 'bad' ? '连不上' : '测一下'}
                  </button>
                </div>
                <p className="break-all text-xs text-muted-foreground">
                  {provider.name !== provider.baseUrl ? `${provider.baseUrl} · ` : ''}{provider.hint || '未填写密钥'}
                  {provider.zone && provider.zone !== 'public' ? ` · ${provider.zone}` : ''}
                </p>
                {choice?.providerId === provider.id && <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground"><Check className="size-3" /> {choice.model}</p>}
              </div>
              <div className="flex shrink-0 gap-1">
                <Button size="sm" variant="outline" className="h-7 text-xs" disabled={test.isPending} onClick={() => void openPicker(provider)}>
                  选模型
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7"
                  aria-label="删除服务商"
                  onClick={() => remove.mutate(provider.id, { onError: errorToast, onSuccess: () => toast.success('已删除') })}
                >
                  <Trash />
                </Button>
              </div>
            </div>
          )
        })}
      </div>

      <Dialog open={adding} onOpenChange={(open) => { setAdding(open); if (!open) resetAdd() }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{stage === 'list' ? '添加服务商' : stage === 'custom' ? '自定义服务商' : preset?.name}</DialogTitle>
            <DialogDescription>添加时会自动检查是否能连通。</DialogDescription>
          </DialogHeader>

          {stage === 'list' && (
            <div className="space-y-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="搜服务商" className="pl-8" />
              </div>
              <div className="-mx-1 max-h-[46vh] space-y-1 overflow-y-auto px-1">
                {presets.isPending && <p className="p-4 text-center text-xs text-muted-foreground"><Spinner /></p>}
                {presets.isError && <p className="p-4 text-center text-xs text-destructive">{describeError(presets.error).title}，只能用下面的自定义地址</p>}
                {shown.map((row) => (
                  <button key={row.id} type="button" className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted" onClick={() => choosePreset(row)}>
                    <span className="truncate">{row.name}</span>
                    {row.added && <span className="shrink-0 text-xs text-muted-foreground">已添加</span>}
                  </button>
                ))}
                {!presets.isPending && !presets.isError && shown.length === 0 && (
                  <p className="p-4 text-center text-xs text-muted-foreground">{filter.trim() === '' ? '还没有能加的服务商' : '没有这个服务商'}</p>
                )}
              </div>
              <Button variant="outline" className="w-full" onClick={() => { setStage('custom'); setKey('') }}>
                <Plus /> 自定义地址
              </Button>
            </div>
          )}

          {stage === 'key' && preset && (
            <div className="space-y-3">
              {preset.zones.length > 1 && (
                <div className="space-y-1.5">
                  <Label>地区</Label>
                  <Select value={zone} onValueChange={setZone}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {preset.zones.map((row) => <SelectItem key={row.id} value={row.id}>{row.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="provider-key">密钥</Label>
                <Input id="provider-key" value={key} onChange={(event) => setKey(event.target.value)} type="password" autoComplete="off" autoFocus />
              </div>
            </div>
          )}

          {stage === 'custom' && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="provider-url">地址</Label>
                <Input id="provider-url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.example.com/v1" inputMode="url" autoFocus />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="provider-name">名字</Label>
                <Input id="provider-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="可留空，用域名" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="provider-key">密钥</Label>
                <Input id="provider-key" value={key} onChange={(event) => setKey(event.target.value)} type="password" autoComplete="off" />
              </div>
            </div>
          )}

          <DialogFooter>
            {stage !== 'list' && !serviceOff && (
              <Button variant="ghost" className="mr-auto" onClick={() => { resetAdd() }}>
                <ArrowLeft /> 返回
              </Button>
            )}
            {stage === 'key' && (
              <Button onClick={() => void submitAdd()} disabled={add.isPending || key.trim() === ''}>
                {add.isPending && <Spinner />} 连接
              </Button>
            )}
            {stage === 'custom' && (
              <Button onClick={() => void submitAdd()} disabled={add.isPending || baseUrl.trim() === '' || key.trim() === ''}>
                {add.isPending && <Spinner />} 连接
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={picking !== null} onOpenChange={(open) => !open && setPicking(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>选模型</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Select value={pickedModel} onValueChange={(value) => {
              setPickedModel(value)
              const info = picking?.models.find((row) => row.id === value)
              if (info?.contextWindow) setPickedWindow(String(info.contextWindow))
            }}>
              <SelectTrigger><SelectValue placeholder="服务商返回的模型" /></SelectTrigger>
              <SelectContent>
                {(picking?.models ?? []).map((model) => <SelectItem key={model.id} value={model.id}>{model.id}</SelectItem>)}
              </SelectContent>
            </Select>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="model-window">单次对话记忆长度</Label>
                <Input id="model-window" type="number" min={2000} value={pickedWindow} onChange={(event) => setPickedWindow(event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="model-output">单次最多回复长度</Label>
                <Input id="model-output" type="number" min={256} value={pickedOutput} onChange={(event) => setPickedOutput(event.target.value)} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="custom-model">或者手填模型名</Label>
              <Input id="custom-model" value={customModel} onChange={(event) => setCustomModel(event.target.value)} placeholder="列表里没有的模型" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPicking(null)}>取消</Button>
            <Button
              disabled={choose.isPending}
              onClick={async () => {
                if (!picking) return
                const model = customModel.trim() || pickedModel
                if (model === '') return
                try {
                  const window = Number(pickedWindow)
                  const output = Number(pickedOutput)
                  await choose.mutateAsync({ providerId: picking.provider.id, model, ...(window >= 2000 ? { contextWindow: window } : {}), ...(output >= 256 ? { maxOutput: output } : {}) })
                  await limits.mutateAsync({ providerId: picking.provider.id, model, contextWindow: window, maxOutput: output })
                  toast.success('已换到这个模型')
                  setPicking(null)
                } catch (failure) {
                  if (failure instanceof ApiError) errorToast(failure)
                  else errorToast(failure)
                }
              }}
            >
              用这个
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
