import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { TriangleAlert, Check, Plug, RotateCw, Trash, Upload } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ApiError } from '@/lib/api'
import { describeCategory, describeError } from '@/lib/errors'
import type { CatalogField, ConnectorView } from '@/lib/types'

import { ConnectorMarket } from './connectors-market'
import { resumeDraft } from './connectors-oauth-resume'
import {
  type CatalogView,
  type MarketItem,
  type PreviewView,
  useChangeSecret,
  useConnectorTest,
  useConnectors,
  useDiff,
  useInstall,
  useMarketDetail,
  useOauthStart,
  usePreview,
  usePreviewZip,
  useRemoveConnector,
  useSaveDomains,
  useToggleConnector,
  useUpdateConnector,
} from './connectors-data'

type Source = { catalogId?: string; url?: string; npm?: string; git?: string; source?: string; ref?: string }

function errorToast(failure: unknown): void {
  if (failure instanceof ApiError && typeof failure.extra.category === 'string') {
    const copy = describeCategory(failure.extra.category, failure.message)
    toast.error(copy.title, { description: copy.hint })
    return
  }
  const copy = describeError(failure)
  toast.error(copy.title, { description: copy.hint })
}

function statusLine(row: ConnectorView): string {
  if (row.source === 'builtin') return '你问怎么用噜噜时查站内帮助'
  if (row.error) return describeCategory(row.error.category, row.error.message).title
  if (row.status === 'update_available') return '对方改了工具，点开看差异'
  return row.kind === 'skill' ? `${row.tools.length} 个技能` : `${row.tools.length} 个工具`
}

function FieldInput({ field, value, onChange }: { field: CatalogField; value: string; onChange: (value: string) => void }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={`field-${field.key}`}>{field.label}</Label>
      <Input
        id={`field-${field.key}`}
        value={value}
        type={field.secret ? 'password' : 'text'}
        onChange={(event) => onChange(event.target.value)}
        placeholder={field.placeholder}
        autoComplete="off"
      />
      {field.hint && <p className="text-xs text-muted-foreground">{field.hint}</p>}
    </div>
  )
}

function fieldsFor(row: ConnectorView, catalog: CatalogView[]): CatalogField[] {
  const found = catalog.find((entry) => entry.id === row.catalogId)
  if (found) return found.fields.filter((field) => field.secret)
  return [{ key: 'token', label: '新令牌', secret: true }]
}

export function Connectors() {
  const list = useConnectors()
  const preview = usePreview()
  const previewZip = usePreviewZip()
  const install = useInstall()
  const test = useConnectorTest()
  const remove = useRemoveConnector()
  const changeSecret = useChangeSecret()
  const saveDomains = useSaveDomains()
  const diff = useDiff()
  const update = useUpdateConnector()
  const navigate = useNavigate()
  const toggle = useToggleConnector()
  const oauthStart = useOauthStart()
  const marketDetail = useMarketDetail()

  const [source, setSource] = useState<Source | null>(null)
  const [previewData, setPreviewData] = useState<PreviewView | null>(null)
  const [market, setMarket] = useState<{ title: string; kind: string; fields: CatalogField[] } | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})
  const [domains, setDomains] = useState('')
  const [busy, setBusy] = useState(false)
  const [secretOf, setSecretOf] = useState<ConnectorView | null>(null)
  const [secretValues, setSecretValues] = useState<Record<string, string>>({})
  const [domainsOf, setDomainsOf] = useState<ConnectorView | null>(null)
  const [domainDraft, setDomainDraft] = useState('')
  const [lastSource, setLastSource] = useState<Source | null>(null)
  const [diffOf, setDiffOf] = useState<{ row: ConnectorView; added: string[]; removed: string[] } | null>(null)
  const [paste, setPaste] = useState('')
  const zipRef = useRef<HTMLInputElement>(null)

  const catalog = list.data?.catalog ?? []
  const installed = list.data?.connectors ?? []

  const startCatalog = (entry: CatalogView) => {
    setFields(Object.fromEntries(entry.fields.map((field) => [field.key, field.value ?? ''])))
    setSource({ catalogId: entry.id })
  }

  const startMarket = async (item: MarketItem) => {
    setBusy(true)
    try {
      const detail = await marketDetail.mutateAsync({ source: item.source, ref: item.ref })
      setMarket({ title: item.title, kind: detail.spec.kind, fields: detail.spec.fields ?? [] })
      setFields(Object.fromEntries((detail.spec.fields ?? []).map((field) => [field.key, field.value ?? ''])))
      setSource({ source: item.source, ref: item.ref })
    } catch (failure) {
      errorToast(failure)
    } finally {
      setBusy(false)
    }
  }

  const startPaste = () => {
    const text = paste.trim()
    if (text === '') return
    if (/^npm:/.test(text)) setSource({ npm: text.slice(4).trim() })
    else if (/^git\+/.test(text)) setSource({ git: text.slice(4).trim() })
    else if (/^https:\/\//.test(text)) setSource({ url: text })
    else if (text.startsWith('@') || /^[\w.-]+@[\w.-]+$/.test(text)) setSource({ npm: text })
    else setSource({ git: text })
    setFields({})
  }

  const runPreview = async () => {
    if (!source) return
    setBusy(true)
    try {
      const result = await preview.mutateAsync({ ...source, fields })
      setPreviewData(result)
      setLastSource(source)
      setSource(null)
      setMarket(null)
      setFields((current) => ({ ...current, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== '')) }))
      setDomains(result.domains.join('\n'))
    } catch (failure) {
      errorToast(failure)
      setSource(null)
    } finally {
      setBusy(false)
    }
  }

  const authorize = async () => {
    if (!previewData || !lastSource) return
    sessionStorage.setItem('r29-oauth', resumeDraft(lastSource, fields, market?.fields ?? sourceEntry?.fields ?? [], previewData.previewId))
    const result = await oauthStart.mutateAsync(previewData.previewId)
    window.location.href = result.authUrl
  }

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('oauth') !== 'ok') return
    const raw = sessionStorage.getItem('r29-oauth')
    if (!raw) return
    sessionStorage.removeItem('r29-oauth')
    const saved = JSON.parse(raw) as { source: Source; fields: Record<string, string>; previewId: string }
    void preview
      .mutateAsync({ ...saved.source, fields: saved.fields, oauthId: saved.previewId })
      .then((result) => {
        setPreviewData(result)
        setLastSource(saved.source)
        setDomains(result.domains.join('\n'))
      })
      .catch(errorToast)
  }, [])

  const uploadZip = async (file: File) => {
    const form = new FormData()
    form.set('file', file)
    try {
      const result = await previewZip.mutateAsync(form)
      setPreviewData(result)
      setDomains(result.domains.join('\n'))
      setSource(null)
    } catch (failure) {
      errorToast(failure)
    }
  }

  const doInstall = async () => {
    if (!previewData) return
    setBusy(true)
    try {
      const result = await install.mutateAsync({
        previewId: previewData.previewId,
        domains: domains.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean),
      })
      if (result.error) {
        const copy = describeCategory(result.error.category, result.error.message)
        toast.error(`装好了，但测试没过：${copy.title}`, { description: copy.hint })
      } else {
        toast.success(`已装好，能用 ${result.tools} 个工具`)
      }
      setPreviewData(null)
      setSource(null)
    } catch (failure) {
      errorToast(failure)
    } finally {
      setBusy(false)
    }
  }

  const retest = async (row: ConnectorView) => {
    try {
      const result = await test.mutateAsync(row.id)
      if (result.ok) toast.success(`连通了，${result.tools} 个工具`)
      else errorToast(new ApiError('connector_error', 422, result.error?.message ?? '连不上', undefined, { category: result.error?.category }))
    } catch (failure) {
      errorToast(failure)
    }
  }

  const openDiff = async (row: ConnectorView) => {
    try {
      const result = await diff.mutateAsync(row.id)
      setDiffOf({ row, added: result.toolsAdded, removed: result.toolsRemoved })
    } catch (failure) {
      errorToast(failure)
    }
  }

  const sourceTitle = source?.catalogId
    ? catalog.find((entry) => entry.id === source.catalogId)?.title ?? ''
    : source?.source
      ? market?.title ?? ''
      : source?.url ?? source?.npm ?? source?.git ?? ''
  const sourceEntry = source?.catalogId ? catalog.find((entry) => entry.id === source.catalogId) : undefined

  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <p className="text-xs font-medium text-muted-foreground">已安装</p>
        {installed.length === 0 && !list.isPending && (
          <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">还没有连接器。</p>
        )}
        {installed.map((row) => (
          <div key={row.id} className={`space-y-2 rounded-lg border p-3 ${row.enabled ? '' : 'opacity-60'}`}>
            <div className="flex items-start gap-3">
              <Plug className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <Link to={`/settings/connectors/${row.id}`} className="block truncate text-sm font-medium">
                  {row.name}
                  {row.source === 'builtin' && <span className="ml-1.5 text-xs font-normal text-muted-foreground">内置</span>}
                </Link>
                <p className={`text-xs ${row.error ? 'text-destructive' : 'text-muted-foreground'}`}>
                  {row.enabled ? statusLine(row) : '已关闭'}
                  {row.hint ? ` · ${row.hint}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {row.source === 'builtin' ? (
                  <Switch
                    checked={row.enabled}
                    aria-label={row.enabled ? '关闭' : '打开'}
                    onCheckedChange={(enabled) => toggle.mutate({ id: row.id, enabled }, { onError: errorToast })}
                  />
                ) : (
                  <>
                    {row.status === 'update_available' && (
                      <Button size="sm" variant="outline" onClick={() => void openDiff(row)}>
                        看差异
                      </Button>
                    )}
                    <Button size="icon" variant="ghost" className="size-8" aria-label="测试连接" onClick={() => void retest(row)} disabled={test.isPending}>
                      <RotateCw className={test.isPending ? 'animate-spin' : ''} />
                    </Button>
                    <Button size="icon" variant="ghost" className="size-8" aria-label="断开" onClick={() => remove.mutate(row.id, { onError: errorToast, onSuccess: () => toast.success('已断开，令牌已删') })}>
                      <Trash />
                    </Button>
                  </>
                )}
              </div>
            </div>
            {row.source !== 'builtin' && (
              <div className="flex flex-wrap gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() => {
                    setSecretOf(row)
                    setSecretValues({})
                  }}
                >
                  改令牌
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() => {
                    setDomainsOf(row)
                    setDomainDraft(row.domains.join('\n'))
                  }}
                >
                  域名
                </Button>
              </div>
            )}
            {row.error?.message && <p className="text-xs text-muted-foreground">详情：{row.error.message}</p>}
          </div>
        ))}
      </section>

      <section className="space-y-2">
        <p className="text-xs font-medium text-muted-foreground">精选目录</p>
        <div className="space-y-1.5">
          {catalog.map((entry) => (
            <Link key={entry.id} to={`/settings/connectors/install?catalog=${entry.id}`} className="block w-full rounded-lg border p-3 text-left hover:bg-accent">
              <p className="text-sm font-medium">
                {entry.title} <span className="text-xs font-normal text-muted-foreground">{entry.subtitle}</span>
              </p>
              <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{entry.description}</p>
            </Link>
          ))}
        </div>
      </section>

      <section className="space-y-2">
        <p className="text-xs font-medium text-muted-foreground">市场</p>
        <ConnectorMarket onPick={(item) => void startMarket(item)} />
      </section>

      <section className="space-y-2">
        <p className="text-xs font-medium text-muted-foreground">粘贴地址安装</p>
        <div className="flex gap-1.5">
          <Input value={paste} onChange={(event) => setPaste(event.target.value)} placeholder="MCP 地址、npm 包或 git 技能地址" onKeyDown={(event) => event.key === 'Enter' && startPaste()} />
          <Button variant="outline" onClick={() => paste.trim() && navigate(`/settings/connectors/install?source=${encodeURIComponent(paste.trim())}`)} disabled={paste.trim() === ''}>
            预览
          </Button>
          <Button variant="outline" size="icon" aria-label="上传技能压缩包" onClick={() => zipRef.current?.click()}>
            {previewZip.isPending ? <Spinner /> : <Upload />}
          </Button>
          <input
            ref={zipRef}
            type="file"
            accept=".zip"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) void uploadZip(file)
              event.target.value = ''
            }}
          />
        </div>
      </section>

      <Dialog open={source !== null} onOpenChange={(open) => !open && setSource(null)}>
        <DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{sourceTitle || '安装连接器'}</DialogTitle>
            <DialogDescription>
              {sourceEntry?.description ??
                (source?.npm ? `npm 包 ${source.npm}` : source?.git ? '技能仓库' : market?.kind === 'skill' ? '技能仓库' : market?.kind === 'plugin' ? '插件' : '远程 MCP 地址')}
            </DialogDescription>
          </DialogHeader>
          {sourceEntry && (
            <div className="space-y-3">
              {sourceEntry.fields.map((field) => (
                <FieldInput key={field.key} field={field} value={fields[field.key] ?? ''} onChange={(value) => setFields((current) => ({ ...current, [field.key]: value }))} />
              ))}
            </div>
          )}
          {!sourceEntry && market && (
            <div className="space-y-3">
              {market.fields.map((field) => (
                <FieldInput key={field.key} field={field} value={fields[field.key] ?? ''} onChange={(value) => setFields((current) => ({ ...current, [field.key]: value }))} />
              ))}
            </div>
          )}
          {!sourceEntry && !market && source?.url && (
            <FieldInput field={{ key: 'token', label: '令牌（可选）', secret: true }} value={fields.token ?? ''} onChange={(value) => setFields((current) => ({ ...current, token: value }))} />
          )}
          {!sourceEntry && source?.npm && (
            <FieldInput field={{ key: 'version', label: '版本（可选）', placeholder: '留空用当前最新，装时就锁死' }} value={fields.version ?? ''} onChange={(value) => setFields((current) => ({ ...current, version: value }))} />
          )}
          {!sourceEntry && source?.git && (
            <FieldInput field={{ key: 'commit', label: '提交号（可选）', placeholder: '留空锁当前最新提交' }} value={fields.commit ?? ''} onChange={(value) => setFields((current) => ({ ...current, commit: value }))} />
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setSource(null)}>取消</Button>
            <Button onClick={() => void runPreview()} disabled={busy}>
              {busy && <Spinner />} 下一步
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={previewData !== null} onOpenChange={(open) => !open && setPreviewData(null)}>
        <DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{previewData?.name}</DialogTitle>
            <DialogDescription>点安装后，以后用的时候不再弹确认。</DialogDescription>
          </DialogHeader>
          {previewData && (
            <div className="space-y-3 text-sm">
              <div className="space-y-1 rounded-lg border p-3">
                <p><span className="text-muted-foreground">在哪跑：</span>{previewData.runtime}</p>
                <p><span className="text-muted-foreground">要什么：</span>{previewData.permission}</p>
                <p className="text-xs text-muted-foreground">版本 {previewData.version ?? '随安装锁死'} · 许可 {previewData.license}</p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="preview-domains">会连这些域名</Label>
                <Textarea id="preview-domains" rows={3} value={domains} onChange={(event) => setDomains(event.target.value)} />
                      </div>
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">提供 {previewData.tools.length} 个工具</p>
                <div className="max-h-44 space-y-1 overflow-y-auto">
                  {previewData.tools.map((tool) => (
                    <div key={tool.name} className="rounded-md border p-2">
                      <p className="text-xs font-medium">{tool.title ?? tool.name}</p>
                      <p className="line-clamp-2 text-xs text-muted-foreground">{tool.description}</p>
                    </div>
                  ))}
                </div>
              </div>
              {previewData.tools.some((tool) => tool.name.includes('send') || tool.name.includes('write')) && (
                <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> 带 send / write 的工具会真的改数据。
                </p>
              )}
              {(previewData.unsupported ?? []).length > 0 && (
                <p className="text-xs text-muted-foreground">本版不生效：{previewData.unsupported?.join('、')}</p>
              )}
              <Button asChild variant="link" className="h-auto p-0 text-xs">
                <a href={previewData.docsUrl} target="_blank" rel="noreferrer">平台怎么建应用、拿令牌</a>
              </Button>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPreviewData(null)}>取消</Button>
            {previewData?.oauth ? (
              <Button onClick={() => void authorize()} disabled={oauthStart.isPending}>
                {oauthStart.isPending && <Spinner />} 去授权
              </Button>
            ) : (
              <Button onClick={() => void doInstall()} disabled={busy}>
                {busy && <Spinner />} 安装
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={secretOf !== null} onOpenChange={(open) => !open && setSecretOf(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>改令牌</DialogTitle>
            <DialogDescription>{secretOf?.hint ? `现在是 ${secretOf.hint}` : undefined}</DialogDescription>
          </DialogHeader>
          {secretOf && (
            <div className="space-y-3">
              {fieldsFor(secretOf, catalog).map((field) => (
                <FieldInput key={field.key} field={field} value={secretValues[field.key] ?? ''} onChange={(value) => setSecretValues((current) => ({ ...current, [field.key]: value }))} />
              ))}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setSecretOf(null)}>取消</Button>
            <Button
              disabled={changeSecret.isPending}
              onClick={async () => {
                if (!secretOf) return
                try {
                  const result = await changeSecret.mutateAsync({ id: secretOf.id, values: secretValues })
                  if (result.ok) toast.success('已换好')
                  else errorToast(new ApiError('connector_error', 422, result.error?.message ?? '新令牌没通过', undefined, { category: result.error?.category }))
                  setSecretOf(null)
                } catch (failure) {
                  errorToast(failure)
                }
              }}
            >
              {changeSecret.isPending && <Spinner />} 保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={domainsOf !== null} onOpenChange={(open) => !open && setDomainsOf(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>出网域名</DialogTitle>
            <DialogDescription>一行一个；只对这些域名放行。</DialogDescription>
          </DialogHeader>
          <Textarea rows={6} value={domainDraft} onChange={(event) => setDomainDraft(event.target.value)} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setDomainsOf(null)}>取消</Button>
            <Button
              disabled={saveDomains.isPending}
              onClick={async () => {
                if (!domainsOf) return
                try {
                  await saveDomains.mutateAsync({ id: domainsOf.id, domains: domainDraft.split(/[\s,]+/).filter(Boolean) })
                  toast.success('已保存')
                  setDomainsOf(null)
                } catch (failure) {
                  errorToast(failure)
                }
              }}
            >
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={diffOf !== null} onOpenChange={(open) => !open && setDiffOf(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>对方改了工具的说明</DialogTitle>
            
          </DialogHeader>
          {diffOf && (
            <div className="space-y-2 text-sm">
              {diffOf.added.length > 0 && (
                <div>
                  <p className="text-xs font-medium">新增</p>
                  {diffOf.added.map((name) => <p key={name} className="text-xs text-muted-foreground">{name}</p>)}
                </div>
              )}
              {diffOf.removed.length > 0 && (
                <div>
                  <p className="text-xs font-medium">去掉</p>
                  {diffOf.removed.map((name) => <p key={name} className="text-xs text-muted-foreground">{name}</p>)}
                </div>
              )}
              {diffOf.added.length === 0 && diffOf.removed.length === 0 && <p className="text-xs text-muted-foreground">只有描述变了。</p>}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDiffOf(null)}>稍后</Button>
            <Button
              disabled={update.isPending}
              onClick={async () => {
                if (!diffOf) return
                try {
                  await update.mutateAsync(diffOf.row.id)
                  toast.success(<span className="flex items-center gap-1"><Check className="size-4" /> 已更新</span>)
                  setDiffOf(null)
                } catch (failure) {
                  errorToast(failure)
                }
              }}
            >
              更新
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
