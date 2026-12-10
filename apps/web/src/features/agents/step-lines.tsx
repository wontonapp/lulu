import { ChevronDown } from '@/components/icons'
import { useState } from 'react'

import { cn } from '@/lib/utils'

import { stepIcon } from './step-icons'
import type { StepGroup } from './status-steps'

const foldable = (group: StepGroup): boolean => group.count > 1 && group.details.length > 0

/** One folded run of steps; opens to what each step named when any did. */
function StepLine({ group, open, onToggle }: { group: StepGroup; open: boolean; onToggle: (key: string) => void }) {
  const Icon = stepIcon(group.kind)
  const line = (
    <>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate text-[13px] leading-5">{group.text}</span>
      {/* A lone step has nothing to open; what it named sits on its line. */}
      {group.count === 1 && group.details[0] && <span className="min-w-0 truncate text-xs leading-5 text-muted-foreground/70">{group.details[0].text}</span>}
      {foldable(group) && <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-200', open && 'rotate-180')} />}
    </>
  )
  const row = 'flex min-h-9 w-full min-w-0 items-center gap-2 text-left text-muted-foreground'
  return foldable(group) ? (
    <button type="button" aria-expanded={open} data-kubai-trigger className={cn(row, '-ml-2 w-[calc(100%+0.5rem)] rounded-xl pl-2 hover:bg-foreground/[0.05]')} onClick={() => onToggle(group.key)}>
      {line}
    </button>
  ) : (
    <div className={row}>{line}</div>
  )
}

function StepDetails({ group }: { group: StepGroup }) {
  return (
    <ul className="mb-1.5 ml-[1.375rem] space-y-1 border-l border-foreground/10 pl-3">
      {group.details.map((detail, index) => (
        // A run never names the same thing twice in a row, and it only grows at the end.
        <li key={`${index}-${detail.text}`} className="truncate text-xs leading-5 text-muted-foreground">
          {detail.text}
        </li>
      ))}
    </ul>
  )
}

/**
 * Folded steps, one line each. What is open is kept here by group, not in each
 * line: a refresh that reorders nothing must not close what the reader opened.
 */
export function StepLines({ groups, className }: { groups: StepGroup[]; className?: string }) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const toggle = (key: string): void =>
    setOpened((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })
  return (
    <ol className={className}>
      {groups.map((group) => (
        <li key={group.key}>
          <StepLine group={group} open={opened.has(group.key)} onToggle={toggle} />
          {opened.has(group.key) && <StepDetails group={group} />}
        </li>
      ))}
    </ol>
  )
}
