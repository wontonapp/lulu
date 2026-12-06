import { Check, Plus } from '@/components/icons'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { isReservedName, RESERVED_NAME_HINT } from '@cellar/shared'

import { PetPlaceholder } from '@/components/step-eyes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { BackLink } from '@/components/back-link'
import { describeError } from '@/lib/errors'
import { cn } from '@/lib/utils'

import { useAgentCheck, useUpdateAgentCheck } from './data'
import {
  clampCheck,
  DEFAULT_CHECK_LIST,
  MAX_CHECK_PER_DAY,
  MIN_CHECK_PER_DAY,
  PERSONALITIES,
  presetOf,
  type AgentSettings,
} from './model'

interface PetFace {
  id: string
  name: string
  portrait?: string | null
  portraitSmall?: string | null
}

/** Name, personality and the face the agent wears. */
export function AgentSettingsPage({
  pets,
  activePetId,
  initial,
  onPickPet,
  onSave,
}: {
  pets: PetFace[]
  activePetId: string | null
  initial: AgentSettings
  onPickPet: (petId: string) => Promise<void>
  onSave: (next: AgentSettings) => Promise<void>
}) {
  const check = useAgentCheck()
  const saveCheck = useUpdateAgentCheck()
  const [name, setName] = useState(initial.name)
  const [persona, setPersona] = useState(initial.persona)
  const [checkEnabled, setCheckEnabled] = useState(false)
  const [checkPerDay, setCheckPerDay] = useState(2)
  const [checkList, setCheckList] = useState(DEFAULT_CHECK_LIST)
  const [saving, setSaving] = useState(false)
  const preset = presetOf(persona)

  useEffect(() => {
    const data = check.data
    if (!data) return
    setCheckEnabled(data.enabled)
    setCheckPerDay(data.perDay)
    setCheckList(data.list)
  }, [check.data])

  const save = async (): Promise<void> => {
    const nextName = name.trim()
    if (!nextName || saving) return
    if (nextName !== initial.name && isReservedName(nextName)) {
      toast.error(RESERVED_NAME_HINT)
      return
    }
    setSaving(true)
    try {
      await Promise.all([
        onSave({ name: name.trim(), persona: persona.trim() }),
        saveCheck.mutateAsync({ enabled: checkEnabled, perDay: clampCheck(checkPerDay), list: checkList.trim() }),
      ])
      toast.success('已保存')
    } catch (failure) {
      const copy = describeError(failure)
      toast.error(copy.title, { description: copy.hint })
    } finally {
      setSaving(false)
    }
  }

  const pick = async (petId: string): Promise<void> => {
    if (petId === activePetId) return
    try {
      await onPickPet(petId)
    } catch (failure) {
      const copy = describeError(failure)
      toast.error(copy.title, { description: copy.hint })
    }
  }

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        <BackLink />
        <h1 className="text-sm font-medium">设置</h1>
        <span className="flex-1" />
        <Button size="sm" className="h-8" onClick={() => void save()} disabled={saving || !name.trim()}>
          {saving ? '正在保存…' : '保存'}
        </Button>
      </header>
      <div className="scrollbar-thin min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-4">
        <section className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">形象</p>
          {pets.length === 0 ? (
            <div className="flex items-center gap-3 rounded-lg border bg-card p-2.5">
              <span className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-full bg-muted">
                <PetPlaceholder />
              </span>
              <span className="flex-1" />
              <Button variant="outline" size="sm" asChild>
                <Link to="/pets/starter">
                  <Plus /> 去领一只噜噜
                </Link>
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
              {pets.map((pet) => (
                <button
                  key={pet.id}
                  type="button"
                  onClick={() => void pick(pet.id)}
                  className={cn(
                    'pet-frame relative aspect-square overflow-hidden rounded-lg bg-muted outline-offset-2',
                    pet.id === activePetId ? 'outline-2 outline-foreground' : 'hover:outline-2 hover:outline-border',
                  )}
                  aria-label={pet.name}
                >
                  {(pet.portraitSmall ?? pet.portrait) && (
                    <img src={pet.portraitSmall ?? pet.portrait ?? ''} alt={pet.name} className="size-full object-cover" />
                  )}
                  {pet.id === activePetId && (
                    <span className="absolute top-1 right-1 z-[2] grid size-5 place-items-center rounded-full bg-primary text-primary-foreground">
                      <Check className="size-3" />
                    </span>
                  )}
                </button>
              ))}
              <Link
                to="/pets/starter"
                className="grid aspect-square place-items-center rounded-lg border border-dashed text-muted-foreground dark:border-muted-foreground/45 hover:text-foreground"
                aria-label="再领一只"
              >
                <Plus className="size-5" />
              </Link>
            </div>
          )}
        </section>

        <section className="space-y-2">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="agent-name">
            名字
          </label>
          <Input id="agent-name" value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
        </section>

        <section className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">性格</p>
          <div className="flex flex-wrap gap-1.5">
            {PERSONALITIES.map((option) => (
              <button
                key={option.key}
                type="button"
                onClick={() => setPersona(option.text)}
                className={cn(
                  'rounded-full border px-3 py-1 text-xs transition-colors',
                  preset === option.key ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
          <Textarea
            value={persona}
            rows={4}
            maxLength={1000}
            onChange={(event) => setPersona(event.target.value)}
            placeholder="自己写几句，只影响说话的样子"
          />
        </section>

        <section className="space-y-3 rounded-lg border p-3">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">主动来看看</p>
            </div>
            <Switch checked={checkEnabled} onCheckedChange={setCheckEnabled} aria-label="主动检查" />
          </div>
          {checkEnabled && (
            <>
              <div className="flex items-center gap-2">
                <label className="text-xs text-muted-foreground" htmlFor="check-per-day">
                  每天
                </label>
                <Input
                  id="check-per-day"
                  type="number"
                  min={MIN_CHECK_PER_DAY}
                  max={MAX_CHECK_PER_DAY}
                  value={checkPerDay}
                  onChange={(event) => setCheckPerDay(Number(event.target.value))}
                  onBlur={() => setCheckPerDay((value) => clampCheck(value || 1))}
                  className="h-8 w-20"
                />
                <span className="text-xs text-muted-foreground">次</span>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs text-muted-foreground" htmlFor="check-list">
                  看什么
                </label>
                <Textarea id="check-list" value={checkList} rows={3} maxLength={1000} onChange={(event) => setCheckList(event.target.value)} />
                {checkList !== DEFAULT_CHECK_LIST && (
                  <Button variant="ghost" size="sm" className="h-7 text-[11px]" onClick={() => setCheckList(DEFAULT_CHECK_LIST)}>
                    用默认清单
                  </Button>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
