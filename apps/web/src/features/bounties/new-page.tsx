import { useState } from 'react'
import { useNavigate } from 'react-router'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useCredits } from '@/features/pets/data'

import { ConfirmDialog } from './confirm'
import { useCreateBounty } from './data'
import { BountyFrame } from './frame'

const DAYS = [1, 3, 7, 14]

export function BountyNewPage() {
  const navigate = useNavigate()
  const create = useCreateBounty()
  const credits = useCredits()
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState('')
  const [days, setDays] = useState(7)
  const [form, setForm] = useState('')
  const [confirm, setConfirm] = useState(false)
  const reward = Number(amount)
  const balance = credits.data?.tradable
  const short = typeof balance === 'number' && reward > balance
  const ready = title.trim() !== '' && description.trim() !== '' && Number.isInteger(reward) && reward >= 1 && !short

  const publish = (): void => {
    create.mutate(
      { title: title.trim(), description: description.trim(), reward, days, ...(form.trim() ? { desiredForm: form.trim() } : {}) },
      { onSuccess: ({ bounty }) => void navigate(`/bounties/${bounty.id}`, { replace: true }) },
    )
  }

  return (
    <BountyFrame title="发布悬赏">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (ready) {
            create.reset()
            setConfirm(true)
          }
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="bounty-title">标题</Label>
          <Input id="bounty-title" maxLength={100} value={title} onChange={(event) => setTitle(event.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="bounty-description">描述</Label>
          <Textarea id="bounty-description" maxLength={2000} rows={5} value={description} onChange={(event) => setDescription(event.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="bounty-reward">赏金（点）</Label>
          <Input id="bounty-reward" inputMode="numeric" value={amount} onChange={(event) => setAmount(event.target.value.replace(/\D/g, ''))} />
          {typeof balance === 'number' && (
            <p className={short ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
              可交易点数 {balance}{short ? '，不够' : ''}
            </p>
          )}
        </div>
        <fieldset className="space-y-1.5">
          <legend className="mb-1.5 text-sm font-medium">截止</legend>
          <div className="flex gap-2">
            {DAYS.map((one) => (
              <label
                key={one}
                className="flex h-9 flex-1 cursor-pointer items-center justify-center rounded-md border text-sm has-[:checked]:border-foreground has-[:checked]:font-medium"
              >
                <input type="radio" name="days" className="sr-only" checked={days === one} onChange={() => setDays(one)} />
                {one} 天
              </label>
            ))}
          </div>
        </fieldset>
        <div className="space-y-1.5">
          <Label htmlFor="bounty-form">想要的成品形式（可空）</Label>
          <Input id="bounty-form" maxLength={200} value={form} onChange={(event) => setForm(event.target.value)} />
        </div>
        <Button type="submit" disabled={!ready}>发布</Button>
      </form>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="确认发布"
        confirm="发布"
        onConfirm={publish}
        busy={create.isPending}
        error={create.error}
      >
        <p>{reward} 点赏金会先托管，直到结算或退回。</p>
      </ConfirmDialog>
    </BountyFrame>
  )
}
