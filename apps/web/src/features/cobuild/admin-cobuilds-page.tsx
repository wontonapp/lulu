import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/api'
import { describeError } from '@/lib/errors'

export function AdminCobuildsPage() {
  const navigate = useNavigate()
  const [title, setTitle] = useState('')
  const [brief, setBrief] = useState('')
  const [mode, setMode] = useState<'timed' | 'goal' | 'long'>('timed')
  const [minutes, setMinutes] = useState('120')
  const [goal, setGoal] = useState('8')
  const [cards, setCards] = useState<File | null>(null)
  const [template, setTemplate] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (): Promise<void> => {
    if (!cards || !template) {
      toast.error('要选模板 tar.gz 和 cards.json')
      return
    }
    const form = new FormData()
    form.set('title', title)
    form.set('brief', brief)
    form.set('mode', mode)
    form.set('durationMinutes', minutes)
    form.set('goalPoints', goal)
    form.set('cards', cards)
    form.set('template', template)
    setBusy(true)
    try {
      const made = await api<{ buildId: string }>('/api/admin/cobuild', { method: 'POST', form })
      toast.success('开好了')
      navigate(`/cobuild/${made.buildId}`)
    } catch (error) {
      const copy = describeError(error)
      toast.error(copy.title, { description: copy.hint })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-4 px-4 py-6">
      <div className="flex items-center justify-between">
        <h1 className="text-base font-medium">开共建</h1>
        <Link to="/admin" className="text-xs text-muted-foreground">回后台</Link>
      </div>
      <div className="space-y-2">
        <Label htmlFor="title">题目</Label>
        <Input id="title" value={title} onChange={(event) => setTitle(event.target.value)} />
        <Label htmlFor="brief">说明</Label>
        <Textarea id="brief" value={brief} onChange={(event) => setBrief(event.target.value)} />
        <div className="flex gap-2">
          <Select value={mode} onValueChange={(value) => setMode(value as typeof mode)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="timed">限时</SelectItem>
              <SelectItem value="goal">血条</SelectItem>
              <SelectItem value="long">长期</SelectItem>
            </SelectContent>
          </Select>
          {mode === 'timed' && <Input value={minutes} onChange={(event) => setMinutes(event.target.value)} placeholder="分钟" />}
          {mode === 'goal' && <Input value={goal} onChange={(event) => setGoal(event.target.value)} placeholder="血条点数" />}
        </div>
        <Label>模板 tar.gz</Label>
        <Input type="file" accept=".gz,.tgz,application/gzip" onChange={(event) => setTemplate(event.target.files?.[0] ?? null)} />
        <Label>cards.json</Label>
        <Input type="file" accept=".json,application/json" onChange={(event) => setCards(event.target.files?.[0] ?? null)} />
        <Button className="w-full" disabled={busy} onClick={() => void submit()}>开题</Button>
      </div>
    </div>
  )
}
