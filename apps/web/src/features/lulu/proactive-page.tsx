import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useAgentHeartbeat, useUpdateAgentHeartbeat, type WireHeartbeat } from '@/features/agents/data'
import { DEFAULT_HEARTBEAT_LIST } from '@/features/agents/model'
import { describeError } from '@/lib/errors'

import { LuluShell } from './lulu-shell'

function ProactiveForm({ initial }: { initial: WireHeartbeat }) {
  const update = useUpdateAgentHeartbeat()
  const [start, end] = initial.quietHours.split('-')
  const [quietStart, setQuietStart] = useState(start || '22:00')
  const [quietEnd, setQuietEnd] = useState(end || '08:00')
  const [list, setList] = useState(initial.list)

  // Only these two fields: the switch on the lulu page is not this page's to change.
  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (update.isPending) return
    try {
      await update.mutateAsync({ quietHours: `${quietStart || '22:00'}-${quietEnd || '08:00'}`, list: list.trim() })
      toast.success('已保存')
    } catch (failure) {
      const copy = describeError(failure)
      toast.error(copy.title, { description: copy.hint })
    }
  }

  return (
    <form className="space-y-6" onSubmit={(event) => void save(event)}>
      <section className="space-y-2">
        <label className="text-xs font-medium text-muted-foreground" htmlFor="quiet-start">安静时段</label>
        <div className="flex items-center gap-2">
          <Input id="quiet-start" type="time" value={quietStart} onChange={(event) => setQuietStart(event.target.value)} className="h-9 w-36" />
          <span className="text-xs text-muted-foreground">到</span>
          <Input type="time" value={quietEnd} aria-label="安静结束" onChange={(event) => setQuietEnd(event.target.value)} className="h-9 w-36" />
        </div>
      </section>
      <section className="space-y-2">
        <label className="text-xs font-medium text-muted-foreground" htmlFor="check-list">看什么</label>
        <Textarea id="check-list" value={list} rows={4} maxLength={600} placeholder="例如：看看邮件和定时" onChange={(event) => setList(event.target.value)} />
        {list !== DEFAULT_HEARTBEAT_LIST && (
          <Button type="button" variant="ghost" size="sm" className="h-7 text-[11px]" onClick={() => setList(DEFAULT_HEARTBEAT_LIST)}>
            清空
          </Button>
        )}
      </section>
      <div className="flex justify-end">
        <Button type="submit" disabled={update.isPending}>
          {update.isPending ? '正在保存…' : '保存'}
        </Button>
      </div>
    </form>
  )
}

export function ProactivePane() {
  const heartbeat = useAgentHeartbeat()
  if (heartbeat.isError) return <ErrorState error={heartbeat.error} onRetry={() => void heartbeat.refetch()} compact />
  if (!heartbeat.data) return <Skeleton className="h-64 w-full" />
  return <ProactiveForm initial={{ ...heartbeat.data, quietHours: heartbeat.data.quietHours ?? '22:00-08:00', list: heartbeat.data.list ?? '' }} />
}

export function LuluProactivePage() {
  return <LuluShell title="安静时段和看什么" active="/lulu/proactive"><ProactivePane /></LuluShell>
}
