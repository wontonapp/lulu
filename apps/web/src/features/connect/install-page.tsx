import { useEffect, useRef, useState } from 'react'
import type { CatalogField } from '@/lib/types'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { toast } from 'sonner'

import { TriangleAlert, Upload } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { ApiError } from '@/lib/api'
import { describeCategory, describeError } from '@/lib/errors'
import { safeNext } from '@/lib/safe-next'
import { LuluShell } from '@/features/lulu/lulu-shell'

import { emailPreset, type PreviewView } from '@cellar/shared'
import { useUpdateHold } from '@/lib/use-update-hold'
import { useConnectDetail, useInstall, useOauthResume, useOauthStart, usePreview, usePreviewZip } from './data'
import { FieldInput, Tools, Writes } from './fields'
import { resumeDraft } from './oauth-resume'

function fail(failure: unknown): void {
  if (failure instanceof ApiError && typeof failure.extra.category === 'string') {
    const copy = describeCategory(failure.extra.category, failure.message)
    toast.error(copy.title, { description: copy.hint })
    return
  }
  const copy = describeError(failure)
  toast.error(copy.title, { description: copy.hint })
}

export function CatalogInstallPage() {
  const { id = '' } = useParams()
  const path = `catalog/${encodeURIComponent(id)}`
  const view = useConnectDetail(path)
  return <InstallFlow path={path} fields={view.data?.fields ?? []} preview={{ catalogId: id }} docsUrl={view.data?.sourceUrl} title={view.data ? `安装 ${view.data.name}` : '安装'} />
}

export function MarketInstallPage() {
  const { source = '', '*': ref = '' } = useParams()
  const path = `market/${source}/${ref}`
  const view = useConnectDetail(path)
  return <InstallFlow path={path} fields={view.data?.fields ?? []} preview={{ source, ref }} docsUrl={view.data?.sourceUrl} title={view.data ? `安装 ${view.data.name}` : '安装'} />
}

const WRITE_RE = /send|write|create|update|delete|remove|add|upload|share|发送|写入|新建|删除|修改|更新|分享|上传/
export function AddConnectPage() {
  const [params] = useSearchParams()
  return <InstallFlow path="" fields={[]} add initial={params.get('source') ?? ''} title="加一个连接" />
}

type PreviewInput = { catalogId?: string; url?: string; npm?: string; git?: string; source?: string; ref?: string }

function InstallFlow({ path, fields, preview: base, add = false, initial = '', title, docsUrl }: { path: string; fields: CatalogField[]; preview?: PreviewInput; add?: boolean; initial?: string; title: string; docsUrl?: string }) {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const preview = usePreview()
  const previewZip = usePreviewZip()
  const install = useInstall()
  const resume = useOauthResume()
  const start = useOauthStart()
  const zip = useRef<HTMLInputElement>(null)
  const [source, setSource] = useState(initial)
  const [values, setValues] = useState<Record<string, string>>({})
  const [data, setData] = useState<PreviewView | null>(null)
  const [domains, setDomains] = useState('')
  const [origin, setOrigin] = useState('')
  const [busy, setBusy] = useState(false)
  useUpdateHold(busy || previewZip.isPending)

  const destination = (params.get('next') ? safeNext(params.get('next')) : undefined) ?? (path ? `/settings/connect/${path}` : '/settings/connect')
  const preset = path === 'catalog/email' ? emailPreset(values.email ?? '') : undefined
  const exposed = preset ? [] : ['imapHost', 'smtpHost']
  const presetValue = (key: string): string | undefined => preset && key === 'imapHost' ? preset.imapHost : preset && key === 'imapPort' ? String(preset.imapPort) : preset && key === 'smtpHost' ? preset.smtpHost : preset && key === 'smtpPort' ? String(preset.smtpPort) : undefined
  const shown = (field: CatalogField): string => values[field.key] ?? presetValue(field.key) ?? field.value ?? ''
  const change = (key: string, value: string): void => setValues((current) => {
    const next = { ...current, [key]: value }
    if (key === 'email' && emailPreset(value)) {
      for (const clear of ['imapHost', 'imapPort', 'smtpHost', 'smtpPort', 'secure']) delete next[clear]
    }
    return next
  })
  const take = (result: PreviewView, from = ''): void => {
    setData(result)
    setOrigin(from)
    setDomains(result.domains.join('\n'))
  }

  useEffect(() => {
    const stored = sessionStorage.getItem('connect-preview')
    const previewId = params.get('preview')
    if (stored && previewId) {
      sessionStorage.removeItem('connect-preview')
      const parsed = JSON.parse(stored) as { previewId: string; tools: PreviewView['tools']; writes: number; domains: string[]; oauth?: boolean }
      if (parsed.previewId === previewId) {
        setData({ previewId, name: '', runtime: '', permission: '', domains: parsed.domains, tools: parsed.tools, version: null, license: '', docsUrl: '', oauth: parsed.oauth === true })
        setDomains(parsed.domains.join('\n'))
      }
    }
    if (!params.has('oauth')) return
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search.replace(/([?&])oauth=1(&|$)/, '$1').replace(/[?&]$/, ''))
    const draft = sessionStorage.getItem('connect-oauth')
    if (!draft) return
    sessionStorage.removeItem('connect-oauth')
    const saved = JSON.parse(draft) as { previewId: string }
    void resume.mutateAsync(saved.previewId).then((result) => take(result)).catch(fail)
  }, [])

  const startPreview = async (): Promise<void> => {
    const input: PreviewInput = add
      ? /^npm:/.test(source)
        ? { npm: source.slice(4).trim() }
        : /^git\+/.test(source)
          ? { git: source.slice(4).trim() }
          : source.startsWith('https://')
            ? { url: source }
            : /^@|^[\w.-]+@[\w.-]+$/.test(source)
              ? { npm: source }
              : { git: source }
      : (base ?? {})
    if (add && source.trim() === '') return
    setBusy(true)
    try {
      const defaults = Object.fromEntries(fields.map((field) => [field.key, shown(field)]))
      take(await preview.mutateAsync({ ...input, ...(add ? {} : base), fields: { ...defaults, ...values } }), add ? source.trim() : '')
    } catch (failure) {
      fail(failure)
    } finally {
      setBusy(false)
    }
  }

  const upload = async (file: File): Promise<void> => {
    const form = new FormData()
    form.set('file', file)
    try {
      take(await previewZip.mutateAsync(form), file.name)
    } catch (failure) {
      fail(failure)
    }
  }

  const authorize = async (): Promise<void> => {
    if (!data) return
    sessionStorage.setItem('connect-oauth', resumeDraft(base ?? {}, values, fields, data.previewId))
    sessionStorage.setItem('connect-oauth-return', window.location.pathname)
    try {
      const result = await start.mutateAsync(data.previewId)
      window.location.href = result.authUrl
    } catch (failure) {
      fail(failure)
    }
  }

  const doInstall = async (): Promise<void> => {
    if (!data) return
    setBusy(true)
    try {
      const result = await install.mutateAsync({ previewId: data.previewId, domains: domains.split(/[\s,]+/).map((entry) => entry.trim()).filter(Boolean) })
      if (result.error) {
        const copy = describeCategory(result.error.category, result.error.message)
        toast.error(`装好了，但测试没过：${copy.title}`, { description: copy.hint })
      } else {
        toast.success(`已装好，能用 ${result.tools} 个工具`)
      }
      navigate(destination, { replace: true })
    } catch (failure) {
      fail(failure)
    } finally {
      setBusy(false)
    }
  }

  const from = add ? origin || data?.docsUrl || '' : docsUrl || data?.docsUrl || ''

  return (
    <LuluShell title={title}>
      <div className="space-y-5">
        {add ? (
          <div className="space-y-2">
            <Label htmlFor="connect-source">MCP 地址、npm 包或 GitHub 技能地址</Label>
            <div className="flex gap-2">
              <Input id="connect-source" value={source} onChange={(event) => setSource(event.target.value)} placeholder="https://…、npm:…、git+…" />
              <Button variant="outline" disabled={busy || source.trim() === ''} onClick={() => void startPreview()}>下一步</Button>
              <Button variant="outline" size="icon" aria-label="上传技能压缩包" onClick={() => zip.current?.click()}>
                <Upload />
              </Button>
              <input ref={zip} type="file" accept=".zip" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = '' }} />
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {fields.filter((field) => !field.advanced || exposed.includes(field.key)).map((field) => (
              <FieldInput key={field.key} field={{ ...field, key: field.key }} value={shown(field)} onChange={(value) => change(field.key, value)} />
            ))}
            {fields.some((field) => field.advanced && !exposed.includes(field.key)) && (
              <details className="rounded-lg border px-3 py-2">
                <summary className="cursor-pointer text-sm">高级</summary>
                <div className="space-y-3 pt-3">
                  {fields.filter((field) => field.advanced && !exposed.includes(field.key)).map((field) => (
                    <FieldInput key={field.key} field={{ ...field, key: field.key }} value={shown(field)} onChange={(value) => change(field.key, value)} />
                  ))}
                </div>
              </details>
            )}
            {path === 'catalog/email' ? (
              preset
                ? <a className="block text-sm text-muted-foreground underline underline-offset-2" href={preset.helpUrl} target="_blank" rel="noreferrer">怎么开 IMAP、拿授权码？看 {preset.name} 的帮助</a>
                : <p className="text-sm text-muted-foreground">在邮箱设置里打开 IMAP，生成授权码填这里。</p>
            ) : fields.length > 0 && docsUrl && <a className="block text-sm text-muted-foreground underline underline-offset-2" href={docsUrl} target="_blank" rel="noreferrer">去哪拿这些？看官方说明</a>}
            {data === null && <Button disabled={busy} onClick={() => void startPreview()}>{busy && <Spinner />} 下一步</Button>}
          </div>
        )}

        {data && (
          <div className="space-y-4">
            {data.name && <p className="text-sm font-medium">{data.name}</p>}
            {data.runtime && <p className="text-sm"><span className="text-muted-foreground">在哪跑：</span>{data.runtime}</p>}
            {data.permission && <p className="text-sm"><span className="text-muted-foreground">能做什么：</span>{data.permission}</p>}
            {from && <p className="break-all text-sm"><span className="text-muted-foreground">来源：</span>{/^https:\/\//.test(from) ? <a className="underline underline-offset-2" href={from} target="_blank" rel="noreferrer">{from}</a> : from}</p>}
            {data.license && <p className="text-sm"><span className="text-muted-foreground">许可：</span>{data.license}</p>}
            {data.unsupported && data.unsupported.length > 0 && <p className="text-sm text-muted-foreground">本版不生效：{data.unsupported.join('、')}</p>}
            {data.tools.length > 0 && (
              <section className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">它会提供这些工具</p>
                <Tools tools={data.tools.map((tool) => ({ ...tool, descriptionZh: tool.description, write: WRITE_RE.test(`${tool.name} ${tool.description}`) }))} original />
                <Writes count={data.tools.filter((tool) => WRITE_RE.test(`${tool.name} ${tool.description}`)).length} />
              </section>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="connect-domains">会连这些域名</Label>
              <Textarea id="connect-domains" rows={4} value={domains} onChange={(event) => setDomains(event.target.value)} />
            </div>
            {data.oauth ? (
              <Button disabled={start.isPending} onClick={() => void authorize()}>{start.isPending && <Spinner />} 去授权</Button>
            ) : (
              <Button disabled={busy} onClick={() => void doInstall()}>{busy && <Spinner />} 安装</Button>
            )}
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> 点安装后，以后用的时候不再弹确认。</p>
          </div>
        )}
      </div>
    </LuluShell>
  )
}
