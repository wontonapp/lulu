import { useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'

import { ExternalLink, Languages, RotateCw, Trash, TriangleAlert } from '@/components/icons'
import { PlatformIcon, platformIdOf, platformIdOfName } from '@/components/platform-icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ApiError } from '@/lib/api'
import { describeCategory, describeError } from '@/lib/errors'
import { LuluShell } from '@/features/lulu/lulu-shell'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import {
  useChangeSecret,
  useConnectorTest,
  useConnectDetail,
  useDiff,
  useProbe,
  useRemoveConnector,
  useSaveDomains,
  useSaveWebhook,
  useToggleConnector,
  useUpdateConnector,
  type ConnectDetailView,
  type ConnectTool,
} from './data'
import { SpeechStyleRow } from '@/features/style/skill-row'
import { FieldInput, Tools, Writes } from './fields'
import type { CatalogField } from '@/lib/types'

function fail(failure: unknown): void {
  if (failure instanceof ApiError && ApiError && typeof failure.extra.category === 'string') {
    const copy = describeCategory(failure.extra.category, failure.message)
    toast.error(copy.title, { description: copy.hint })
    return
  }
  const copy = describeError(failure)
  toast.error(copy.title, { description: copy.hint })
}

const STATUS: Record<ConnectDetailView['status'], string> = {
  linked: '已连接',
  installed: '已连接',
  off: '已关闭，噜噜暂时用不了',
  error: '连不上了',
  available: '还没装',
}

export function InstalledConnectPage() {
  const { id = '' } = useParams()
  return <PlatformView path={`installed/${encodeURIComponent(id)}`} manage />
}

export function CatalogConnectPage() {
  const { id = '' } = useParams()
  return <PlatformView path={`catalog/${encodeURIComponent(id)}`} manage />
}

export function MarketConnectPage() {
  const { source = '', '*': ref = '' } = useParams()
  return <PlatformView path={`market/${source}/${ref}`} market={{ source, ref }} />
}

function PlatformView({ path, manage = false, market }: { path: string; manage?: boolean; market?: { source: string; ref: string } }) {
  const view = useConnectDetail(path)
  const navigate = useNavigate()
  const toggle = useToggleConnector()
  const remove = useRemoveConnector()
  const [original, setOriginal] = useState(false)
  const [secretOpen, setSecretOpen] = useState(false)
  const [domainsOpen, setDomainsOpen] = useState(false)
  if (view.isError) {
    return (
      <LuluShell title="连接" active="/settings/connect">
        <div className="space-y-3">
          <p className="text-sm">{describeError(view.error).title}</p>
          <Button variant="outline" onClick={() => void view.refetch()}>重试</Button>
        </div>
      </LuluShell>
    )
  }
  if (!view.data) {
    return <LuluShell title="连接" active="/settings/connect"><p className="text-sm text-muted-foreground">正在读…</p></LuluShell>
  }

  const data = view.data
  const back = `/settings/connect/${path}`
  return (
    <LuluShell title={data.name} active="/settings/connect">
      <div className="space-y-6">
        <div className="flex items-start gap-3">
          <PlatformIcon id={platformIdOf(data.key) ?? (data.connector?.catalogId ? platformIdOf(data.connector.catalogId) : market ? platformIdOfName(data.name) : null)} className="mt-1 size-7 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className={`text-sm ${data.status === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}>{STATUS[data.status]}</p>
            {data.connector?.hint && <p className="text-xs text-muted-foreground">{data.connector.hint}</p>}
            {data.connector?.error?.message && <p className="mt-1 text-sm text-muted-foreground">{data.connector.error.message}</p>}
          </div>
          {manage && data.connector && (
            <Switch
              checked={data.connector.enabled}
              aria-label={data.connector.enabled ? '关闭' : '打开'}
              onCheckedChange={(enabled) => toggle.mutate({ id: data.connector!.id, enabled }, { onError: fail })}
            />
          )}
        </div>

        {manage && data.kind === 'skill' && data.connector && <SpeechStyleRow skillId={data.connector.id} enabled={data.connector.enabled} />}

        <section className="space-y-2">
          {data.description.translated && data.description.zh !== data.description.original && (
            <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => setOriginal((value) => !value)}>
              <Languages className="size-4" /> {original ? '看中文' : '看原文'}
            </Button>
          )}
          <p className="whitespace-pre-line text-sm leading-relaxed">{original ? data.description.original : data.description.zh || data.description.original}</p>
          {data.body && <p className="whitespace-pre-line pt-1 text-sm leading-relaxed">{data.body}</p>}
        </section>

        {data.tools.length > 0 && (
          <section className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">能用的工具</p>
            <Tools tools={data.tools} original={original} />
            <Writes count={data.writes} />
          </section>
        )}

        {data.notify && <NotifyBlock key={data.notify.url} platform={data.notify.platform} url={data.notify.url} />}

        {market && data.status === 'available' && !data.unsupported && <MarketProbe source={market.source} ref={market.ref} fields={data.fields ?? []} onInstall={(previewId) => navigate(`${back}/install?preview=${previewId}`)} />}

        {data.status === 'available' && !market && !data.unsupported && (
          <Button onClick={() => navigate(`${back}/install`)}>安装</Button>
        )}
        {data.unsupported && <p className="text-sm text-muted-foreground">{data.unsupported}</p>}

        {manage && data.connector && (
          <Manage
            view={data}
            onSecret={() => setSecretOpen(true)}
            onDomains={() => setDomainsOpen(true)}
            onRemove={() => remove.mutate(data.connector!.id, { onError: fail, onSuccess: () => { toast.success('已断开'); navigate('/settings/connect') } })}
          />
        )}

        <section className="space-y-1 border-t pt-4 text-xs text-muted-foreground">
          {data.runtime && <p>在哪跑：{data.runtime}</p>}
          {data.permission && <p>能做什么：{data.permission}</p>}
          {data.version && <p>版本 {data.version}</p>}
          {data.license && <p>许可 {data.license}</p>}
          {data.sourceUrl && (
            <a href={data.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
              来源 <ExternalLink className="size-3.5" />
            </a>
          )}
        </section>
      </div>

      {data.connector && <SecretDialog open={secretOpen} onOpenChange={setSecretOpen} view={data} />}
      {data.connector && <DomainsDialog open={domainsOpen} onOpenChange={setDomainsOpen} view={data} />}
    </LuluShell>
  )
}

function Manage({ view, onSecret, onDomains, onRemove }: { view: ConnectDetailView; onSecret: () => void; onDomains: () => void; onRemove: () => void }) {
  const id = view.connector!.id
  const test = useConnectorTest()
  const diff = useDiff()
  const update = useUpdateConnector()
  const [diffOf, setDiffOf] = useState<{ added: string[]; removed: string[] } | null>(null)
  const writable = view.connector!.catalogId !== 'zings-help'

  const check = async (): Promise<void> => {
    try {
      const result = await test.mutateAsync(id)
      if (result.ok) toast.success(`连通了，${result.tools} 个工具`)
      else fail(new ApiError('connector_error', 422, result.error?.message ?? '连不上', undefined, { category: result.error?.category }))
    } catch (failure) {
      fail(failure)
    }
  }

  const look = async (): Promise<void> => {
    try {
      const result = await diff.mutateAsync(id)
      setDiffOf({ added: result.toolsAdded, removed: result.toolsRemoved })
    } catch (failure) {
      fail(failure)
    }
  }

  return (
    <section className="space-y-2">
      {writable && (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={test.isPending} onClick={() => void check()}>
            <RotateCw className={test.isPending ? 'animate-spin' : ''} /> 测试
          </Button>
          <Button variant="outline" size="sm" onClick={onSecret}>改令牌</Button>
          <Button variant="outline" size="sm" onClick={onDomains}>出网域名</Button>
        </div>
      )}
      {view.connector!.status === 'update_available' && (
        <div className="flex items-center justify-between rounded-lg border p-3">
          <p className="text-sm">对方改了工具说明</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => void look()}>看差异</Button>
            <Button variant="outline" size="sm" disabled={update.isPending} onClick={() => void update.mutateAsync(id).then(() => toast.success('已更新')).catch(fail)}>更新</Button>
          </div>
        </div>
      )}
      {writable && (
        <Button variant="outline" className="gap-1.5 text-destructive" onClick={onRemove}>
          <Trash /> 断开
        </Button>
      )}
      <Dialog open={diffOf !== null} onOpenChange={(open) => !open && setDiffOf(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>对方改了工具的说明</DialogTitle></DialogHeader>
          {diffOf && (
            <div className="space-y-2 text-sm">
              {diffOf.added.map((name) => <p key={name} className="text-xs text-muted-foreground">多了 {name}</p>)}
              {diffOf.removed.map((name) => <p key={name} className="text-xs text-muted-foreground">少了 {name}</p>)}
              {diffOf.added.length === 0 && diffOf.removed.length === 0 && <p className="text-xs text-muted-foreground">只是描述变了。</p>}
            </div>
          )}
          <DialogFooter><Button variant="outline" onClick={() => setDiffOf(null)}>知道了</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}

function SecretDialog({ open, onOpenChange, view }: { open: boolean; onOpenChange: (open: boolean) => void; view: ConnectDetailView }) {
  const save = useChangeSecret()
  const [values, setValues] = useState<Record<string, string>>({})
  const fields = (view.fields ?? []).filter((field) => field.secret)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>改令牌</DialogTitle>
          <DialogDescription>{view.connector?.hint ? `现在是 ${view.connector.hint}` : undefined}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {(fields.length > 0 ? fields : [{ key: 'token', label: '新令牌', secret: true }]).map((field) => (
            <FieldInput key={field.key} field={field} value={values[field.key] ?? ''} onChange={(value) => setValues((current) => ({ ...current, [field.key]: value }))} />
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button
            disabled={save.isPending}
            onClick={async () => {
              try {
                const result = await save.mutateAsync({ id: view.connector!.id, values })
                if (result.ok) toast.success('已换好')
                else fail(new ApiError('connector_error', 422, result.error?.message ?? '新令牌没通过', undefined, { category: result.error?.category }))
                onOpenChange(false)
              } catch (failure) {
                fail(failure)
              }
            }}
          >
            {save.isPending && <Spinner />} 保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DomainsDialog({ open, onOpenChange, view }: { open: boolean; onOpenChange: (open: boolean) => void; view: ConnectDetailView }) {
  const save = useSaveDomains()
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>出网域名</DialogTitle><DialogDescription>一行一个，只对这些域名放行。</DialogDescription></DialogHeader>
        <Textarea rows={6} value={draft ?? view.connector!.domains.join('\n')} onChange={(event) => setDraft(event.target.value)} />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button
            disabled={save.isPending}
            onClick={async () => {
              try {
                await save.mutateAsync({ id: view.connector!.id, domains: (draft ?? view.connector!.domains.join('\n')).split(/[\s,]+/).filter(Boolean) })
                toast.success('已保存')
                onOpenChange(false)
              } catch (failure) {
                fail(failure)
              }
            }}
          >
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function NotifyBlock({ platform, url }: { platform: 'feishu' | 'wecom' | 'dingtalk'; url: string }) {
  const save = useSaveWebhook()
  const [value, setValue] = useState(url)
  const kept = value.trim() === url.trim()
  return (
    <section className="space-y-2 rounded-xl border p-3">
      <p className="flex items-center gap-1.5 text-sm font-medium"><PlatformIcon id={platform} className="size-4" /> 通知机器人</p>
      <Input value={value} onChange={(event) => setValue(event.target.value)} placeholder="群机器人的 Webhook 地址" inputMode="url" />
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={save.isPending || value.trim() === '' || kept}
          onClick={() => save.mutateAsync({ platform, url: value.trim() }).then(() => toast.success('已保存')).catch(fail)}
        >
          {save.isPending && <Spinner />} 保存
        </Button>
        {url !== '' && (
          <Button size="sm" variant="outline" onClick={() => save.mutateAsync({ platform, url: '' }).then(() => { setValue(''); toast.success('已移除') }).catch(fail)}>
            移除
          </Button>
        )}
      </div>
    </section>
  )
}
function MarketProbe({ source, ref, fields: defs, onInstall }: { source: string; ref: string; fields: CatalogField[]; onInstall: (previewId: string) => void }) {
  const probe = useProbe(source, ref)
  const [fields, setFields] = useState<Record<string, string>>({})
  const [tools, setTools] = useState<ConnectTool[] | null>(null)

  const run = async (): Promise<void> => {
    try {
      const result = await probe.mutateAsync(fields)
      setTools(result.tools)
      sessionStorage.setItem('connect-preview', JSON.stringify({ previewId: result.previewId, tools: result.tools, writes: result.writes, domains: result.domains, oauth: result.oauth, source, ref }))
      onInstall(result.previewId)
    } catch (failure) {
      fail(failure)
    }
  }

  return (
    <section className="space-y-3">
      <p className="text-xs font-medium text-muted-foreground">安装前先连上看看</p>
      <div className="space-y-3">
        {defs.map((field) => (
          <FieldInput key={field.key} field={field} value={fields[field.key] ?? ''} onChange={(value) => setFields((current) => ({ ...current, [field.key]: value }))} />
        ))}
      </div>
      <Button disabled={probe.isPending} onClick={() => void run()}>
        {probe.isPending && <Spinner />} 连上试试
      </Button>
      {tools && <p className="text-xs text-muted-foreground">能连上，{tools.length} 个工具。</p>}
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> 安装时会先列出它要读的域名。</p>
    </section>
  )
}
