import { useState } from 'react'
import { useParams } from 'react-router'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useBack } from '@/lib/back'

import { useBuild, usePropose } from './data'
import { CARD_TYPE, ENDED } from './labels'
import { InlineError, Shell } from './parts'
import type { Card } from './types'

const TYPES = Object.keys(CARD_TYPE) as Card['type'][]

export function CobuildProposePage() {
  const { id = '' } = useParams()
  const detail = useBuild(id)
  const propose = usePropose(id)
  const back = useBack(`/cobuild/${id}`)
  const [type, setType] = useState<Card['type']>('feature')
  const [title, setTitle] = useState('')
  const [goal, setGoal] = useState('')
  const [acceptance, setAcceptance] = useState('')
  const [paths, setPaths] = useState('')
  const [size, setSize] = useState<Card['size']>('S')
  const [needsDep, setNeedsDep] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const ready = title.trim() !== '' && goal.trim() !== '' && acceptance.trim() !== '' && paths.split('\n').some((line) => line.trim() !== '')
  const submit = (): void => {
    setError(null)
    propose.mutate(
      { type, title: title.trim(), goal: goal.trim(), acceptance: acceptance.trim(), paths: paths.split('\n').map((line) => line.trim()).filter(Boolean), size, needsDep },
      {
        onSuccess: () => {
          toast.success('提上去了，等官方噜噜看')
          back()
        },
        onError: (failure) => setError(failure),
      },
    )
  }
  return (
    <Shell title="提一张卡" state={detail} onRetry={() => void detail.refetch()}>
      {() => (detail.data!.build.status !== 'live' ? <ErrorState copy={ENDED} /> : (
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); if (ready && !propose.isPending) submit() }}>
          <div className="space-y-1.5">
            <Label htmlFor="card-title">标题</Label>
            <Input id="card-title" value={title} maxLength={60} onChange={(event) => setTitle(event.target.value)} />
          </div>
          <div className="flex gap-2">
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="card-type">类型</Label>
              <Select value={type} onValueChange={(value) => setType(value as Card['type'])}>
                <SelectTrigger id="card-type" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{TYPES.map((one) => <SelectItem key={one} value={one}>{CARD_TYPE[one]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="card-size">大小</Label>
              <Select value={size} onValueChange={(value) => setSize(value as Card['size'])}>
                <SelectTrigger id="card-size" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="S">S 小</SelectItem>
                  <SelectItem value="M">M 中</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="card-goal">要做成什么</Label>
            <Textarea id="card-goal" value={goal} maxLength={500} onChange={(event) => setGoal(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="card-acceptance">怎么算做完</Label>
            <Textarea id="card-acceptance" value={acceptance} maxLength={500} onChange={(event) => setAcceptance(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="card-paths">能改的地方</Label>
            <Textarea id="card-paths" className="font-mono text-xs" placeholder={'src/board/**\npublic/sounds/*'} value={paths} onChange={(event) => setPaths(event.target.value)} />
          </div>
          <label className="flex items-center justify-between gap-2 text-sm">
            要加依赖
            <Switch checked={needsDep} onCheckedChange={setNeedsDep} />
          </label>
          {error !== null && <InlineError error={error} />}
          <Button type="submit" className="w-full" disabled={!ready || propose.isPending}>{propose.isPending && <Spinner />} 提交</Button>
        </form>
      ))}
    </Shell>
  )
}
