import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { isReservedName, RESERVED_NAME_HINT } from '@cellar/shared'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useAgent, useUpdateAgent } from '@/features/agents/data'
import { PERSONALITIES, presetOf, type AgentSettings } from '@/features/agents/model'
import { describeError } from '@/lib/errors'
import { cn } from '@/lib/utils'

import { LuluShell } from './lulu-shell'

function PersonaForm({ initial }: { initial: AgentSettings }) {
  const update = useUpdateAgent()
  const [name, setName] = useState(initial.name)
  const [persona, setPersona] = useState(initial.persona)
  const preset = presetOf(persona)
  const trimmed = name.trim()

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!trimmed || update.isPending) return
    if (trimmed !== initial.name && isReservedName(trimmed)) {
      toast.error(RESERVED_NAME_HINT)
      return
    }
    try {
      await update.mutateAsync({ name: trimmed, persona: persona.trim() })
      toast.success('已保存')
    } catch (failure) {
      const copy = describeError(failure)
      toast.error(copy.title, { description: copy.hint })
    }
  }

  return (
    <form className="space-y-6" onSubmit={(event) => void save(event)}>
      <section className="space-y-2">
        <label className="text-xs font-medium text-muted-foreground" htmlFor="agent-name">名字</label>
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
        <Textarea value={persona} rows={4} maxLength={1000} onChange={(event) => setPersona(event.target.value)} placeholder="自己写几句，只影响说话的样子" />
      </section>
      <div className="flex justify-end">
        <Button type="submit" disabled={!trimmed || update.isPending}>
          {update.isPending ? '正在保存…' : '保存'}
        </Button>
      </div>
    </form>
  )
}

/** Name and personality, loaded before the form so what is typed is never overwritten by a late answer. */
export function PersonaPane() {
  const agent = useAgent()
  if (agent.isError) return <ErrorState error={agent.error} onRetry={() => void agent.refetch()} compact />
  if (!agent.data) return <Skeleton className="h-64 w-full" />
  return <PersonaForm initial={{ name: agent.data.name ?? '', persona: agent.data.persona ?? '' }} />
}

export function LuluPersonaPage() {
  return <LuluShell title="名字和性格" active="/lulu/persona"><PersonaPane /></LuluShell>
}
