import { Plus } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Textarea } from '@/components/ui/textarea'
import { useContacts } from '@/features/friends/data'
import { useGroups } from '@/features/groups/data'
import { api, ApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { useAgentTasks } from '@/features/agents/data'
import { UsageMeters, useAccount } from '@/features/me/account'

type Period = 'hour' | 'day' | 'week'
type Check = { key: string; label: string; points: number; period: Period; periodLabel: string; action: 'pause' | 'remind'; limit: number; used: number; estimated: boolean; grant: number; resetsAt: string }
type Rule = { scope: 'all' | 'friends' | 'groups' | 'friend' | 'group'; name: string; points: number; period: Period; action: 'pause' | 'remind' }
type Limits = {
  text: string
  tokensPerPoint: number
  defaultGroupPoints: number
  presets: { key: string; label: string; total: number; friend: number; text: string }[]
  checks: Check[]
  rules: Rule[]
  changes: { before: string; after: string; userAgent: string; at: string }[]
}

const PERIODS: { value: Period; label: string }[] = [
  { value: 'hour', label: '每小时' },
  { value: 'day', label: '每天' },
  { value: 'week', label: '每周' },
]

function allRule(text: string): { points: number | null; period: Period; action: 'pause' | 'remind' } {
  const match = text.match(/全部\s*:\s*(\d+)\s*点\s*\/\s*(小时|天|周)\s*(暂停|提醒)?/)
  return {
    points: match ? Number(match[1]) : null,
    period: match?.[2] === '小时' ? 'hour' : match?.[2] === '周' ? 'week' : 'day',
    action: match?.[3] === '提醒' ? 'remind' : 'pause',
  }
}

function writeAll(text: string, points: number, period: Period, action: 'pause' | 'remind'): string {
  const word = period === 'hour' ? '小时' : period === 'week' ? '周' : '天'
  const rule = `全部: ${points}点/${word} ${action === 'remind' ? '提醒' : '暂停'}`
  if (/全部\s*:/.test(text)) return text.replace(/全部\s*:\s*\d+\s*点\s*\/\s*(?:小时|天|周)(?:\s*(?:暂停|提醒))?/, rule)
  return text.trim() === '' ? rule : `${rule}; ${text}`
}

function clearAll(text: string): string {
  return text
    .split('\n')
    .map((line) => line.split(';').filter((part) => !/^\s*全部\s*:/.test(part)).join(';').trim())
    .filter((line) => line !== '')
    .join('\n')
}

export function UsageLimits() {
  const client = useQueryClient()
  const account = useAccount(useAgentTasks().data ?? [])
  const limits = useQuery({ queryKey: ['usage-limits'], queryFn: () => api<Limits>('/api/agent/limits') })
  const [text, setText] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const [error, setError] = useState('')
  const [extra, setExtra] = useState('20')
  const [cap, setCap] = useState('')
  useEffect(() => {
    if (limits.data && limits.data.text !== undefined) setText(limits.data.text)
  }, [limits.data])

  const current = allRule(text)
  const points = current.points ?? 0
  const period = current.period
  const action = current.action
  useEffect(() => {
    setCap(points === 0 ? '' : String(points))
  }, [points])

  const refresh = async (): Promise<void> => {
    await client.invalidateQueries({ queryKey: ['usage-limits'] })
  }

  const save = useMutation({
    mutationFn: async (input: { text: string; confirm?: boolean }) => api<{ needsConfirm?: boolean; before?: number; after?: number }>('/api/agent/limits', { method: 'PUT', body: input }),
    onSuccess: async (result, input) => {
      if (result.needsConfirm) {
        const message = result.after === undefined ? '要取消总上限，确定吗？' : `总上限要从 ${result.before} 点提到 ${result.after} 点，超过一倍了，确定吗？`
        if (window.confirm(message)) await save.mutateAsync({ text: input.text, confirm: true })
        return
      }
      setError('')
      toast.success('上限已保存')
      await refresh()
    },
    onError: (failure) => {
      const message = failure instanceof ApiError ? failure.message : describeError(failure).hint
      setError(message)
      toast.error('没存上', { description: message })
    },
  })

  const preset = (value: string): void => {
    setText(value)
    setError('')
    save.mutate({ text: value })
  }

  const grant = useMutation({
    mutationFn: () => api('/api/agent/limits/grant', { method: 'POST', body: { scope: 'all', period, points: Number(extra) } }),
    onSuccess: async () => {
      toast.success(`本${period === 'hour' ? '小时' : period === 'week' ? '周' : '天'}多给了 ${extra} 点`)
      await refresh()
    },
    onError: (failure) => toast.error(describeError(failure).title, { description: describeError(failure).hint }),
  })

  const contacts = useContacts()
  const groups = useGroups()
  const friends = (contacts.data?.contacts ?? []).filter((contact) => contact.status === 'accepted')
  const myGroups = groups.data?.groups ?? []
  const [friendId, setFriendId] = useState('')
  const [friendPoints, setFriendPoints] = useState('')
  const [groupId, setGroupId] = useState('')
  const [groupPoints, setGroupPoints] = useState('')
  const ruleFor = (scope: 'friend' | 'group', name: string): number | null => {
    const rule = (limits.data?.rules ?? []).find((one) => one.scope === scope && one.name === name && one.period === 'day')
    return rule?.points ?? null
  }
  const saveRule = useMutation({
    mutationFn: (body: { scope: 'friend' | 'group'; name: string; points: number | null }) => api('/api/agent/limits/rule', { method: 'PUT', body }),
    onSuccess: async () => {
      toast.success('上限已保存')
      await refresh()
    },
    onError: (failure) => {
      const copy = describeError(failure)
      toast.error(copy.title, { description: copy.hint })
    },
  })
  const saveCap = (scope: 'friend' | 'group', id: string, raw: string): void => {
    const amount = Number(raw)
    saveRule.mutate({ scope, name: id, points: raw.trim() === '' || amount === 0 ? null : amount })
  }

  const progress = (check: Check) => Math.min(100, Math.round((check.used / Math.max(1, check.limit)) * 100))

  return (
    <div className="space-y-5 pb-4">
      <UsageMeters running={account.running} maxConcurrent={account.maxConcurrent} quotaBytes={account.quotaBytes} usage={account.usage} />
      <div className="border-t" />
      {(limits.data?.checks.length ?? 0) === 0 && <p className="text-sm text-muted-foreground">还没设上限。</p>}
      {(limits.data?.checks ?? []).map((check) => (
        <div key={`${check.key}/${check.period}`} className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span>{check.label} {check.limit} 点/{check.periodLabel}</span>
            <span className="tabular-nums text-muted-foreground">
              {check.estimated ? '约 ' : ''}{check.used} / {check.limit} 点
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-accent">
            <div className={progress(check) >= 100 ? 'h-full rounded-full bg-destructive' : 'h-full rounded-full bg-primary'} style={{ width: `${progress(check)}%` }} />
          </div>
          <p className="text-[11px] text-muted-foreground">
            每{check.periodLabel === '小时' ? '小时' : check.periodLabel}重置{check.grant > 0 ? `，含临时加的 ${check.grant} 点` : ''}
          </p>
        </div>
      ))}

      <div className="space-y-2">
        <Label>额度多少</Label>
        <div className="grid grid-cols-3 rounded-[11px] bg-muted p-[3px]">
          {(limits.data?.presets ?? []).map((option) => (
            <button
              key={option.key}
              type="button"
              aria-pressed={points > 0 && option.total === points}
              className="h-[30px] rounded-[8px] text-sm font-medium text-foreground outline-none transition-colors hover:bg-card/60 focus-visible:ring-2 focus-visible:ring-ring/40 aria-pressed:bg-card aria-pressed:shadow-sm dark:aria-pressed:bg-accent"
              onClick={() => preset(option.text)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <Slider
            min={100}
            max={18000}
            step={100}
            value={[Math.min(18000, points)]}
            onValueChange={([value]) => {
              if (value === undefined) return
              setText(writeAll(text, value, period, action))
              setError('')
            }}
            aria-label="总上限滑杆"
          />
          <Input
            inputMode="numeric"
            className="w-20 shrink-0 text-right tabular-nums"
            value={cap}
            placeholder="不限"
            onChange={(event) => {
              const digits = event.target.value.replace(/\D/g, '')
              setCap(digits)
              setError('')
              setText(digits === '' || Number(digits) === 0 ? clearAll(text) : writeAll(text, Number(digits), period, action))
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              const amount = Number(cap)
              save.mutate({ text: amount > 0 ? writeAll(text, amount, period, action) : clearAll(text) })
            }}
            aria-label="总上限点数"
          />
          <span className="shrink-0 text-xs text-muted-foreground">点/{period === 'hour' ? '小时' : period === 'week' ? '周' : '天'}</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Select
            value={period}
            onValueChange={(value) => setText(writeAll(text, points, value as Period, action))}
          >
            <SelectTrigger className="w-full" aria-label="统计周期"><SelectValue /></SelectTrigger>
            <SelectContent>
              {PERIODS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select
            value={action}
            onValueChange={(value) => setText(writeAll(text, points, period, value as 'pause' | 'remind'))}
          >
            <SelectTrigger className="w-full" aria-label="到了怎么办"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="pause">到了就停</SelectItem>
              <SelectItem value="remind">到了只提醒</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="space-y-2">
        <Label>给好友或群设上限</Label>
        <div className="space-y-2 rounded-lg border p-2">
          <div className="flex items-center gap-2">
            <Select
              value={friendId}
              onValueChange={(value) => {
                setFriendId(value)
                setFriendPoints(String(ruleFor('friend', value) ?? ''))
              }}
            >
              <SelectTrigger className="min-w-0 flex-1" aria-label="选好友"><SelectValue placeholder="选好友" /></SelectTrigger>
              <SelectContent>
                {friends.map((friend) => <SelectItem key={friend.userId} value={friend.userId}>{friend.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Input
              inputMode="numeric"
              className="w-16 text-right"
              value={friendPoints}
              placeholder="不限"
              disabled={friendId === ''}
              onChange={(event) => setFriendPoints(event.target.value.replace(/\D/g, ''))}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && friendId !== '') saveCap('friend', friendId, friendPoints)
              }}
              aria-label="好友每天多少点"
            />
            <span className="shrink-0 text-xs text-muted-foreground">点/天</span>
            <Button size="sm" variant="outline" disabled={friendId === '' || saveRule.isPending} onClick={() => saveCap('friend', friendId, friendPoints)}>保存</Button>
          </div>
          <div className="flex items-center gap-2">
            <Select
              value={groupId}
              onValueChange={(value) => {
                setGroupId(value)
                setGroupPoints(String(ruleFor('group', myGroups.find((group) => group.id === value)?.name ?? '') ?? ''))
              }}
            >
              <SelectTrigger className="min-w-0 flex-1" aria-label="选群"><SelectValue placeholder="选群" /></SelectTrigger>
              <SelectContent>
                {myGroups.map((group) => <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Input
              inputMode="numeric"
              className="w-20 text-right"
              value={groupPoints}
              placeholder={limits.data?.defaultGroupPoints ? `默认 ${limits.data.defaultGroupPoints}` : '不限'}
              disabled={groupId === ''}
              onChange={(event) => setGroupPoints(event.target.value.replace(/\D/g, ''))}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && groupId !== '') saveCap('group', groupId, groupPoints)
              }}
              aria-label="群每天多少点"
            />
            <span className="shrink-0 text-xs text-muted-foreground">点/天</span>
            <Button size="sm" variant="outline" disabled={groupId === '' || saveRule.isPending} onClick={() => saveCap('group', groupId, groupPoints)}>保存</Button>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Input value={extra} inputMode="numeric" maxLength={5} className="w-20 shrink-0" onChange={(event) => setExtra(event.target.value.replace(/\D/g, '').slice(0, 5))} aria-label="临时加点" />
        <Button type="button" variant="outline" className="min-w-0 flex-1 gap-1" disabled={!Number(extra) || grant.isPending} onClick={() => grant.mutate()}>
          <Plus className="size-4" /> 加点
        </Button>
      </div>

      <div className="space-y-2">
        <button type="button" className="text-sm text-muted-foreground underline-offset-4 hover:underline" onClick={() => setAdvanced((value) => !value)}>
          {advanced ? '收起高级规则' : '高级：自己写规则'}
        </button>
        {advanced && (
          <div className="space-y-2">
            <Textarea
              value={text}
              rows={6}
              aria-invalid={error !== ''}
              className={error ? 'border-destructive' : ''}
              onChange={(event) => {
                setText(event.target.value)
                setError('')
              }}
              placeholder={'全部: 2500点/天 暂停\n好友: 小明: 250点/天 暂停'}
            />
            {error && <p className="whitespace-pre-wrap text-xs text-destructive">{error}</p>}
          </div>
        )}
        <div className="flex justify-end">
          <Button disabled={save.isPending} onClick={() => save.mutate({ text })}>
            {save.isPending && <Spinner />} 保存上限
          </Button>
        </div>
      </div>

      {(limits.data?.changes.length ?? 0) > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">改动记录</summary>
          <div className="mt-2 space-y-2">
            {limits.data!.changes.map((change, index) => (
              <div key={`${change.at}-${index}`} className="rounded-md border p-2">
                <p>{new Date(change.at).toLocaleString()} · {change.userAgent.slice(0, 40) || '未知设备'}</p>
                <p className="mt-1 break-all">{change.before || '（空）'} → {change.after || '（空）'}</p>
              </div>
            ))}
          </div>
        </details>
      )}
      <p className="text-[11px] text-muted-foreground">1 点 = {limits.data?.tokensPerPoint ?? 1000} token。只有你能改。</p>
    </div>
  )
}
