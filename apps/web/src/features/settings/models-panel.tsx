import { useState } from 'react'
import { Check, KeyRound, Plus, RotateCw, Trash } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { ApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { useMe } from '@/features/auth/session'

import {
  type ProviderView,
  useAddProvider,
  useAllowNets,
  useChooseModel,
  useModels,
  useRemoveProvider,
  useTestProvider,
  useSetModelLimits,
} from './models-data'

function errorToast(failure: unknown): void {
  const copy = describeError(failure)
  toast.error(copy.title, { description: copy.hint })
}

export function Models() {
  const models = useModels()
  const me = useMe()
  const add = useAddProvider()
  const test = useTestProvider()
  const limits = useSetModelLimits()
  const remove = useRemoveProvider()
  const choose = useChooseModel()
  const allow = useAllowNets()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [key, setKey] = useState('')
  const [picking, setPicking] = useState<{ provider: ProviderView; models: { id: string; contextWindow?: number }[] } | null>(null)
  const [pickedModel, setPickedModel] = useState('')
  const [pickedWindow, setPickedWindow] = useState('32768')
  const [pickedOutput, setPickedOutput] = useState('4096')
  const [customModel, setCustomModel] = useState('')
  const [nets, setNets] = useState('')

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

  const submitAdd = async () => {
    try {
      const result = await add.mutateAsync({ name: name.trim(), baseUrl: baseUrl.trim(), key: key.trim() })
      setAdding(false)
      setName('')
      setBaseUrl('')
      setKey('')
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
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setAdding(true)}>
            <Plus /> 添加
          </Button>
        </div>
        {(models.data?.providers ?? []).length === 0 && !models.isPending && (
          <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">还没有。</p>
        )}
        {(models.data?.providers ?? []).map((provider) => (
          <div key={provider.id} className="flex min-w-0 items-start gap-2 rounded-lg border p-3">
            <KeyRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{provider.name}</p>
              <p className="break-all text-xs text-muted-foreground">{provider.baseUrl} · {provider.hint || '没有 key'}</p>
              {choice?.providerId === provider.id && <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground"><Check className="size-3" /> {choice.model}</p>}
            </div>
            <div className="flex shrink-0 gap-1">
              <Button size="sm" variant="outline" className="h-7 text-xs" disabled={test.isPending} onClick={() => void openPicker(provider)}>
                {test.isPending ? <Spinner /> : <RotateCw />} 选模型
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
        ))}
      </div>

      {me.data?.role === 'admin' && (
        <div className="space-y-1.5 rounded-lg border p-3">
          <p className="text-sm font-medium">允许内网地址（管理员）</p>
          <Textarea
            rows={2}
            value={nets || (models.data?.allowNets ?? []).join('\n')}
            onChange={(event) => setNets(event.target.value)}
            placeholder="192.168.0.0/16、127.0.0.1/32"
          />
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground">默认只收公网 https；本地 Ollama 这类要放行。</p>
            <Button
              size="sm"
              variant="outline"
              disabled={allow.isPending}
              onClick={() => allow.mutate(nets, {
                onError: errorToast,
                onSuccess: (result) => {
                  setNets('')
                  toast.success(result.bad.length > 0 ? `已保存，没认出的：${result.bad.join('、')}` : '已保存')
                },
              })}
            >
              保存
            </Button>
          </div>
        </div>
      )}

      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>添加服务商</DialogTitle>
            <DialogDescription>加的时候会调一次 `/models`。</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="provider-name">名字</Label>
              <Input id="provider-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="可留空，用域名" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="provider-url">地址</Label>
              <Input id="provider-url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.example.com/v1" inputMode="url" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="provider-key">API key</Label>
              <Input id="provider-key" value={key} onChange={(event) => setKey(event.target.value)} type="password" autoComplete="off" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdding(false)}>取消</Button>
            <Button onClick={() => void submitAdd()} disabled={add.isPending || baseUrl.trim() === '' || key.trim() === ''}>
              {add.isPending && <Spinner />} 连接
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={picking !== null} onOpenChange={(open) => !open && setPicking(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>选模型</DialogTitle>
            <DialogDescription>{picking?.provider.name}</DialogDescription>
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
                <Label htmlFor="model-window">上下文窗口（token）</Label>
                <Input id="model-window" type="number" min={2000} value={pickedWindow} onChange={(event) => setPickedWindow(event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="model-output">最大输出（token）</Label>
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
