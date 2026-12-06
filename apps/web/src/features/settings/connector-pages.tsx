import { Check, Plug, RotateCw, Trash, Upload } from '@/components/icons'
import { useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ApiError } from '@/lib/api'
import { describeCategory, describeError } from '@/lib/errors'

import {
  type PreviewView,
  useChangeSecret,
  useConnectorTest,
  useConnectors,
  useDiff,
  useInstall,
  usePreview,
  usePreviewZip,
  useRemoveConnector,
  useSaveDomains,
  useToggleConnector,
  useUpdateConnector,
} from './connectors-data'
import { SettingsShell } from './settings-page'

function fail(failure: unknown): void {
  if (failure instanceof ApiError && typeof failure.extra.category === 'string') {
    const copy = describeCategory(failure.extra.category, failure.message)
    toast.error(copy.title, { description: copy.hint })
    return
  }
  const copy = describeError(failure)
  toast.error(copy.title, { description: copy.hint })
}

function statusLine(row: { status: string; enabled: boolean; tools: unknown[] }): string {
  if (!row.enabled) return '已关闭'
  if (row.status === 'ok') return `连通，${row.tools.length} 个工具`
  if (row.status === 'update_available') return '有新版本'
  return '连不上'
}

export function ConnectorDetailPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const list = useConnectors()
  const test = useConnectorTest()
  const remove = useRemoveConnector()
  const toggle = useToggleConnector()
  const changeSecret = useChangeSecret()
  const saveDomains = useSaveDomains()
  const diff = useDiff()
  const update = useUpdateConnector()
  const [secret, setSecret] = useState('')
  const [domains, setDomains] = useState<string | null>(null)
  const row = list.data?.connectors.find((one) => one.id === id)

  return (
    <SettingsShell title="连接器" active="/settings/connectors">
      {!row && !list.isPending && <p className="text-sm text-muted-foreground">没有这个连接器。</p>}
      {row && (
        <div className="space-y-5">
          <div className="flex items-start gap-3">
            <Plug className="mt-1 size-6 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-base font-medium">{row.name}</p>
              <p className={row.error ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>{statusLine(row)}</p>
              {row.hint && <p className="text-xs text-muted-foreground">{row.hint}</p>}
            </div>
            {row.source === 'builtin' ? (
              <Button variant="outline" size="sm" onClick={() => toggle.mutate({ id, enabled: !row.enabled }, { onError: fail })}>{row.enabled ? '关闭' : '打开'}</Button>
            ) : (
              <Button variant="outline" size="sm" className="gap-1.5" disabled={test.isPending} onClick={() => void test.mutateAsync(id).then((result) => result.ok ? toast.success(`连通了，${result.tools} 个工具`) : fail(new ApiError('connector_error', 422, result.error?.message ?? '连不上')))}>
                <RotateCw className={test.isPending ? 'animate-spin' : ''} /> 测试
              </Button>
            )}
          </div>

          {row.error?.message && <p className="rounded-lg border p-3 text-sm text-muted-foreground">{row.error.message}</p>}

          {row.status === 'update_available' && row.source !== 'builtin' && (
            <div className="flex items-center justify-between rounded-lg border p-3">
              <p className="text-sm">有新版本</p>
              <Button variant="outline" size="sm" onClick={() => void diff.mutateAsync(id).then((result) => toast.success(`新增 ${result.toolsAdded.length} 项，移除 ${result.toolsRemoved.length} 项`)).catch(fail)}>看差异</Button>
            </div>
          )}

          {row.source !== 'builtin' && (
            <>
              <div className="space-y-2">
                <Label htmlFor="connector-secret">新令牌</Label>
                <div className="flex gap-2">
                  <Input id="connector-secret" type="password" value={secret} onChange={(event) => setSecret(event.target.value)} placeholder={row.hint ?? '填新的令牌'} />
                  <Button variant="outline" disabled={secret.trim() === ''} onClick={() => void changeSecret.mutateAsync({ id, values: { token: secret } }).then(() => { setSecret(''); toast.success('已保存') }).catch(fail)}>保存</Button>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="connector-domains">出网域名</Label>
                <Textarea id="connector-domains" rows={4} value={domains ?? row.domains.join('\n')} onChange={(event) => setDomains(event.target.value)} />
                <Button variant="outline" size="sm" onClick={() => void saveDomains.mutateAsync({ id, domains: (domains ?? row.domains.join('\n')).split(/\s+/).filter(Boolean) }).then(() => toast.success('已保存')).catch(fail)}>保存域名</Button>
              </div>

              {row.status === 'update_available' && (
                <Button variant="outline" onClick={() => void update.mutateAsync(id).then(() => toast.success('已更新')).catch(fail)}>更新到新版本</Button>
              )}

              <Button variant="outline" className="gap-1.5 text-destructive" onClick={() => remove.mutate(id, { onError: fail, onSuccess: () => navigate('/settings/connectors') })}>
                <Trash /> 断开
              </Button>
            </>
          )}
        </div>
      )}
    </SettingsShell>
  )
}

export function ConnectorInstallPage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const list = useConnectors()
  const preview = usePreview()
  const previewZip = usePreviewZip()
  const install = useInstall()
  const [source, setSource] = useState<string>(params.get('source') ?? '')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [previewData, setPreviewData] = useState<PreviewView | null>(null)
  const [domains, setDomains] = useState('')
  const [busy, setBusy] = useState(false)
  const catalogId = params.get('catalog')
  const entry = list.data?.catalog.find((one) => one.id === catalogId)

  const run = async (): Promise<void> => {
    if (!source.trim()) return
    setBusy(true)
    try {
      const text = source.trim()
      const input = /^npm:/.test(text) ? { npm: text.slice(4).trim() } : /^git\+/.test(text) ? { git: text.slice(4).trim() } : text.startsWith('@') || /^[\w.-]+@[\w.-]+$/.test(text) ? { npm: text } : text.startsWith('https://') ? { url: text } : { git: text }
      const result = await preview.mutateAsync({ ...input, fields })
      setPreviewData(result)
      setDomains(result.domains.join('\n'))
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
      const result = await previewZip.mutateAsync(form)
      setPreviewData(result)
      setDomains(result.domains.join('\n'))
    } catch (failure) {
      fail(failure)
    }
  }

  const doInstall = async (): Promise<void> => {
    if (!previewData) return
    setBusy(true)
    try {
      const result = await install.mutateAsync({ previewId: previewData.previewId, domains: domains.split(/[\s,]+/).map((one) => one.trim()).filter(Boolean) })
      if (result.error) fail(new ApiError('connector_error', 422, result.error.message))
      else toast.success(`已装好，能用 ${result.tools} 个工具`)
      navigate('/settings/connectors')
    } catch (failure) {
      fail(failure)
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsShell title={entry ? `安装 ${entry.title}` : '安装连接器'}>
      <div className="space-y-5">
        {entry ? (
          <div className="space-y-3">
            {entry.fields.map((field) => (
              <div key={field.key} className="space-y-1.5">
                <Label htmlFor={`field-${field.key}`}>{field.label}</Label>
                <Input id={`field-${field.key}`} type={field.secret ? 'password' : 'text'} value={fields[field.key] ?? field.value ?? ''} placeholder={field.placeholder} onChange={(event) => setFields((current) => ({ ...current, [field.key]: event.target.value }))} />
                {field.hint && <p className="text-xs text-muted-foreground">{field.hint}</p>}
              </div>
            ))}
            <Button disabled={busy} onClick={() => void run()}>预览</Button>
          </div>
        ) : (
          <div className="space-y-2">
            <Label htmlFor="connector-source">MCP 地址、npm 包或 git 技能地址</Label>
            <div className="flex gap-2">
              <Input id="connector-source" value={source} onChange={(event) => setSource(event.target.value)} />
              <Button variant="outline" disabled={busy || !source.trim()} onClick={() => void run()}>预览</Button>
              <Button variant="outline" size="icon" aria-label="上传技能压缩包" onClick={() => document.getElementById('connector-zip')?.click()}>
                <Upload />
              </Button>
              <input id="connector-zip" type="file" accept=".zip" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file) }} />
            </div>
          </div>
        )}

        {previewData && (
          <div className="space-y-3 rounded-lg border p-3">
            <p className="text-sm font-medium">{previewData.name}</p>
            <p className="text-xs text-muted-foreground">{previewData.tools.length} 个工具 · {previewData.permission}</p>
            <div className="space-y-3 rounded-lg border p-3">
              <p className="text-sm">带 send / write 的工具会真的改数据。</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="install-domains">出网域名</Label>
              <Textarea id="install-domains" rows={4} value={domains} onChange={(event) => setDomains(event.target.value)} />
            </div>
            <Button disabled={busy} onClick={() => void doInstall()}>安装</Button>
          </div>
        )}
      </div>
    </SettingsShell>
  )
}
