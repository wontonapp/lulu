import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Plus, Trash } from '@/components/icons'
import { api } from '@/lib/api'
import { describeError } from '@/lib/errors'

import { LuluShell } from '@/features/lulu/lulu-shell'

interface Rule { id: string; triggerKind: 'tool' | 'skill'; triggerKey: string; transformId: string; enabled: boolean; unavailableReason: string | null }
interface Option { id: string; name: string; needDrink?: boolean }
interface Options { tools: string[]; skills: { id: string; line: string }[]; transforms: Option[] }
interface Body { rules: Rule[]; options: Options }
interface Choice { triggerKind: Rule['triggerKind']; triggerKey: string; transformId: string }

const KEY = ['display-rules'] as const
const TOOL_LABEL: Record<string, string> = {
  'file_list': '查看文件',
  'file_read': '读文件',
  'file_write': '写文件',
  'file_edit': '改文件',
  'shell_run': '跑命令',
  'python_run': '跑代码',
  'browser_open': '开网页',
  'browser_text': '读网页',
  'browser_query': '查网页',
  'browser_screenshot': '截网页',
  'browser_viewport': '调窗口',
  'web_search': '搜网上',
  'web_fetch': '抓网页',
  'image_generate': '做图',
  'preview_new': '发网页',
  'preview_update': '改网页',
  deliver: '交文件',
  'task_dispatch': '派任务',
  'schedule_create': '定提醒',
  remember: '记事情',
}

const fail = (error: unknown) => { const copy = describeError(error); toast.error(copy.title, { description: copy.hint }) }

export function DisplayRules() {
  const client = useQueryClient()
  const guide = useQuery({ queryKey: KEY, queryFn: () => api<Body>('/api/display-rules') })
  const [form, setForm] = useState<Choice>({ triggerKind: 'skill', triggerKey: '', transformId: '' })
  const save = useMutation({
    mutationFn: (body: Choice) => api('/api/display-rules', { method: 'POST', body }),
    onSuccess: () => { setForm({ triggerKind: 'skill', triggerKey: '', transformId: '' }); void client.invalidateQueries({ queryKey: KEY }) },
    onError: fail,
  })
  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api(`/api/display-rules/${id}`, { method: 'PATCH', body: { enabled } }),
    onSuccess: () => client.invalidateQueries({ queryKey: KEY }),
    onError: fail,
  })
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/display-rules/${id}`, { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: KEY }),
    onError: fail,
  })
  const data = guide.data
  const keys = form.triggerKind === 'tool'
    ? data?.options.tools.map((id) => ({ id, line: TOOL_LABEL[id] ?? id })) ?? []
    : data?.options.skills ?? []
  const playable = data?.options.transforms.some((one) => !one.needDrink) ?? false
  const ready = keys.length > 0 && playable
  const valid = form.triggerKey !== '' && form.transformId !== ''
  const triggerName = (rule: Rule) => rule.triggerKind === 'tool'
    ? TOOL_LABEL[rule.triggerKey] ?? rule.triggerKey
    : data?.options.skills.find((one) => one.id === rule.triggerKey)?.line ?? rule.triggerKey

  return (
    <LuluShell title="变身规则" active="/settings/display-rules">
      <div className="space-y-5">
        {guide.isError ? <ErrorState error={guide.error} onRetry={() => guide.refetch()} compact /> : (
        <section className="space-y-2">
          {data?.rules.map((rule) => (
            <div key={rule.id} className="flex min-h-12 items-center gap-3 rounded-lg border bg-card px-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate">{triggerName(rule)}</span>
                <span className="block truncate text-xs text-muted-foreground">{rule.unavailableReason ?? data.options.transforms.find((one) => one.id === rule.transformId)?.name}</span>
              </span>
              <Button variant="ghost" size="sm" className="text-foreground" onClick={() => toggle.mutate({ id: rule.id, enabled: !rule.enabled })}>{rule.enabled ? '关' : '开'}</Button>
              <Button variant="ghost" size="icon" className="size-8" aria-label="删除" onClick={() => remove.mutate(rule.id)}><Trash className="size-4" /></Button>
            </div>
          ))}
          {guide.isPending && <p className="py-6 text-center text-sm text-muted-foreground">加载中</p>}
        </section>
        )}

        <section className="space-y-3 rounded-xl border bg-card p-3">
          <div className="grid grid-cols-2 gap-2">
            <select aria-label="类型" value={form.triggerKind} onChange={(event) => setForm({ triggerKind: event.target.value as Choice['triggerKind'], triggerKey: '', transformId: '' })} className="h-9 rounded-md border bg-background px-2 text-sm">
              <option value="skill">用技能时</option>
              <option value="tool">用工具时</option>
            </select>
            <select aria-label="触发" value={form.triggerKey} onChange={(event) => setForm({ ...form, triggerKey: event.target.value })} className="h-9 min-w-0 rounded-md border bg-background px-2 text-sm">
              <option value="">{keys.length === 0 ? (form.triggerKind === 'skill' ? '还没有装技能' : '没有可绑的工具') : '选触发'}</option>
              {keys.map((one) => <option key={one.id} value={one.id}>{one.line}</option>)}
            </select>
          </div>
          <select aria-label="变身" value={form.transformId} onChange={(event) => setForm({ ...form, transformId: event.target.value })} className="h-9 w-full rounded-md border bg-background px-2 text-sm">
            <option value="">{playable ? '选当前噜噜的变身' : '当前噜噜还没有可播变身'}</option>
            {data?.options.transforms.map((one) => <option key={one.id} value={one.id} disabled={one.needDrink}>{one.name}{one.needDrink ? '（要先喝）' : ''}</option>)}
          </select>
          <Button className="w-full" disabled={!valid || !ready || save.isPending} onClick={() => save.mutate(form)}><Plus className="size-4" /> 添加</Button>
        </section>
      </div>
    </LuluShell>
  )
}
